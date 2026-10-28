#!/usr/bin/env bash
set -Eeuo pipefail

umask 077
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$script_dir/backup-manifest.sh"

: "${BACKUP_ENV_FILE:=/etc/whatsapp-ip-agent/backup.env}"
if [[ ! -r "$BACKUP_ENV_FILE" ]]; then
  echo "Backup environment file is not readable: $BACKUP_ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
source "$BACKUP_ENV_FILE"
set +a

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE is required}"
: "${VERIFY_SNAPSHOT:=latest}"

export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE
if ! command -v docker >/dev/null 2>&1 || ! docker image inspect postgres:16-alpine >/dev/null 2>&1; then
  echo "Required Docker image postgres:16-alpine is not available locally" >&2
  exit 1
fi
if ! command -v restic >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1; then
  echo "restic and openssl are required" >&2
  exit 1
fi
if ! command -v tar >/dev/null 2>&1; then
  echo "tar is required" >&2
  exit 1
fi
if ! command -v find >/dev/null 2>&1; then
  echo "find is required" >&2
  exit 1
fi
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-restore-check.XXXXXX")"
container_name="whatsapp-ip-restore-check-$$"
verify_password="$(openssl rand -hex 32)"
cleanup() {
  docker rm -f "$container_name" >/dev/null 2>&1 || true
  rm -rf "$work_dir"
}
trap cleanup EXIT

restic restore "$VERIFY_SNAPSHOT" --tag whatsapp-ip-agent --target "$work_dir"
manifest_count=0
manifest_path=""
while IFS= read -r candidate; do
  manifest_count=$((manifest_count + 1))
  manifest_path="$candidate"
done < <(find "$work_dir" -type f -name manifest.txt -print)

if [[ "$manifest_count" -ne 1 ]]; then
  echo "Expected exactly one backup manifest in the restored snapshot." >&2
  exit 1
fi
root="$(dirname "$manifest_path")"
load_backup_manifest "$root/manifest.txt"
provider="$backup_manifest_provider"
app_database="$backup_manifest_app_database"
evolution_database="$backup_manifest_evolution_database"
n8n_backup_mode="$backup_manifest_n8n_mode"
n8n_database="$backup_manifest_n8n_database"
require_backup_artifacts "$root" verification "$n8n_backup_mode" "$provider"

docker run -d --network none --name "$container_name" \
  -e POSTGRES_USER=restore_admin \
  -e POSTGRES_PASSWORD="$verify_password" \
  -e POSTGRES_DB=postgres \
  postgres:16-alpine >/dev/null

ready_timeout=60
ready_elapsed=0
until docker exec "$container_name" pg_isready -U restore_admin >/dev/null 2>&1; do
  if (( ready_elapsed >= ready_timeout )); then
    echo "Timed out waiting for disposable PostgreSQL readiness." >&2
    exit 1
  fi
  sleep 1
  ready_elapsed=$((ready_elapsed + 1))
done

docker cp "$root/globals.sql" "$container_name:/tmp/globals.sql"
docker exec "$container_name" psql -U restore_admin -d postgres -v ON_ERROR_STOP=1 -f /tmp/globals.sql >/dev/null
docker exec "$container_name" createdb -U restore_admin "$app_database"
docker cp "$root/application.dump" "$container_name:/tmp/application.dump"
docker exec "$container_name" pg_restore -U restore_admin --no-owner --no-acl -d "$app_database" /tmp/application.dump
if [[ "$n8n_backup_mode" == enabled ]]; then
  docker exec "$container_name" createdb -U restore_admin "$n8n_database"
  docker cp "$root/n8n.dump" "$container_name:/tmp/n8n.dump"
  docker exec "$container_name" pg_restore -U restore_admin --no-owner --no-acl -d "$n8n_database" /tmp/n8n.dump
fi

docker exec "$container_name" psql -U restore_admin -d "$app_database" -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM "conversations";' >/dev/null
docker exec "$container_name" psql -U restore_admin -d "$app_database" -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM "leads";' >/dev/null

for archive in "$root"/*.tar.gz; do
  [[ -e "$archive" ]] || continue
  tar -tzf "$archive" >/dev/null
  volume_dir="$work_dir/volume-$(basename "$archive" .tar.gz)"
  mkdir "$volume_dir"
  tar -xzf "$archive" --no-same-owner -C "$volume_dir"
  if [[ -z "$(find "$volume_dir" -mindepth 1 -print -quit)" ]]; then
    echo "Persistent volume archive is empty: $archive" >&2
    exit 1
  fi
done

if [[ "$provider" == "evolution" ]]; then
  docker cp "$root/evolution.dump" "$container_name:/tmp/evolution.dump"
  docker exec "$container_name" createdb -U restore_admin "$evolution_database"
  docker exec "$container_name" pg_restore -U restore_admin --no-owner --no-acl -d "$evolution_database" /tmp/evolution.dump
  docker exec "$container_name" psql -U restore_admin -d "$evolution_database" -v ON_ERROR_STOP=1 \
    -c 'SELECT count(*) FROM pg_catalog.pg_tables;' >/dev/null
fi

restic snapshots --tag whatsapp-ip-agent --latest 1 >/dev/null
echo "Disposable PostgreSQL restore, representative queries, and persistent-volume archive verification passed: $VERIFY_SNAPSHOT"
