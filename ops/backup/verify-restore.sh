#!/usr/bin/env bash
set -Eeuo pipefail

umask 077
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$script_dir/backup-manifest.sh"

: "${BACKUP_ENV_FILE:=/etc/whatsapp-ip-agent/backup.env}"
staging_config="${VERIFY_CONFIG_FILE:-}"
if [[ -z "$staging_config" && "${BACKUP_ENV_FILE##*/}" == "backup-staging.env" ]]; then
  staging_config="$BACKUP_ENV_FILE"
fi
if [[ -z "$staging_config" && -n "${HOME:-}" &&
  -r "$HOME/.config/whatsapp-ip-agent/backup-staging.env" ]]; then
  staging_config="$HOME/.config/whatsapp-ip-agent/backup-staging.env"
fi

if [[ -n "$staging_config" ]]; then
  if [[ ! -r "$staging_config" ]]; then
    echo "Verification configuration is not readable." >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$staging_config" >/dev/null 2>&1
  set +a
  shared_config="${BACKUP_ENV_FILE:-}"
  if [[ -z "$shared_config" || ! -r "$shared_config" ]]; then
    echo "Shared backup configuration is not readable." >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$shared_config" >/dev/null 2>&1
  # shellcheck disable=SC1090
  source "$staging_config" >/dev/null 2>&1
  set +a
else
  if [[ ! -r "$BACKUP_ENV_FILE" ]]; then
    echo "Backup environment file is not readable." >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$BACKUP_ENV_FILE" >/dev/null 2>&1
  set +a
fi

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE is required}"
: "${VERIFY_SNAPSHOT:?VERIFY_SNAPSHOT must explicitly identify a snapshot ID}"
if [[ ! "$VERIFY_SNAPSHOT" =~ ^[[:xdigit:]]{8,64}$ ]]; then
  echo "VERIFY_SNAPSHOT must be an 8- to 64-character hexadecimal snapshot ID." >&2
  exit 1
fi

export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE
restic_bin="${BACKUP_RESTIC_BIN:-}"
if [[ -n "$restic_bin" ]]; then
  if [[ "$restic_bin" != /* || ! -x "$restic_bin" ]]; then
    echo "Configured Restic executable is invalid." >&2
    exit 1
  fi
else
  restic_bin="$(command -v restic || true)"
  if [[ "$restic_bin" != /* || ! -x "$restic_bin" ]]; then
    echo "Restic is not available on PATH." >&2
    exit 1
  fi
fi

if ! command -v docker >/dev/null 2>&1 || ! docker image inspect postgres:16-alpine >/dev/null 2>&1; then
  echo "Required Docker image postgres:16-alpine is not available locally" >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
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
if ! command -v grep >/dev/null 2>&1; then
  echo "grep is required" >&2
  exit 1
fi
if ! command -v stat >/dev/null 2>&1 || ! command -v uname >/dev/null 2>&1; then
  echo "stat and uname are required to validate the temporary restore directory" >&2
  exit 1
fi
temp_base="${TMPDIR:-/tmp}"
if [[ "$temp_base" != /* || ! -d "$temp_base" ]]; then
  echo "Temporary directory base must be an existing absolute directory." >&2
  exit 1
fi
temp_base="$(cd -P -- "$temp_base" && pwd -P)"
work_dir=""
work_dir_identity=""
container_name="whatsapp-ip-restore-check-$$"
container_id=""
container_created=false
redis_container_name="whatsapp-ip-redis-restore-check-$$"
redis_container_id=""
redis_container_created=false
verify_password="$(openssl rand -hex 32)"
directory_identity() {
  case "$(uname -s)" in
    Darwin) stat -f '%d:%i' "$1" 2>/dev/null ;;
    *) stat -c '%d:%i' "$1" 2>/dev/null ;;
  esac
}
valid_work_dir() {
  local canonical identity
  [[ -n "$work_dir" && -d "$work_dir" && ! -L "$work_dir" ]] || return 1
  if [[ "$temp_base" == "/" ]]; then
    [[ "$work_dir" == /whatsapp-ip-restore-check.* ]] || return 1
  else
    [[ "$work_dir" == "$temp_base"/whatsapp-ip-restore-check.* ]] || return 1
  fi
  canonical="$(cd -P -- "$work_dir" 2>/dev/null && pwd -P)" || return 1
  [[ "$canonical" == "$work_dir" && -n "$work_dir_identity" ]] || return 1
  identity="$(directory_identity "$work_dir")" || return 1
  [[ "$identity" == "$work_dir_identity" ]]
}
cleanup() {
  local status="$?"
  local cleanup_failed=0
  trap - EXIT
  if [[ "$container_created" == true && "$container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    if docker rm -f "$container_id" >/dev/null 2>&1; then
      container_created=false
    else
      echo "Failed to remove verifier-owned PostgreSQL container." >&2
      cleanup_failed=1
    fi
  fi
  if [[ "$redis_container_created" == true &&
    "$redis_container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    if docker rm -f "$redis_container_id" >/dev/null 2>&1; then
      redis_container_created=false
    else
      echo "Failed to remove verifier-owned Redis container." >&2
      cleanup_failed=1
    fi
  fi
  if valid_work_dir; then
    if ! rm -rf -- "$work_dir"; then
      echo "Failed to remove verifier temporary workspace." >&2
      cleanup_failed=1
    fi
  elif [[ -n "$work_dir" ]]; then
    echo "Refusing to remove an unvalidated temporary restore directory." >&2
    cleanup_failed=1
  fi
  if [[ "$cleanup_failed" == 1 ]]; then
    if [[ "$status" == 0 ]]; then
      status=1
    else
      echo "Verifier cleanup failed; preserving the original verification failure status." >&2
    fi
  fi
  exit "$status"
}
trap cleanup EXIT

work_dir="$(mktemp -d "$temp_base/whatsapp-ip-restore-check.XXXXXX")"
work_dir="$(cd -P -- "$work_dir" && pwd -P)" || {
  echo "Could not validate the temporary restore directory." >&2
  exit 1
}
work_dir_identity="$(directory_identity "$work_dir")" || {
  echo "Could not validate the temporary restore directory." >&2
  exit 1
}
if ! valid_work_dir; then
  echo "Temporary restore directory failed validation." >&2
  exit 1
fi

"$restic_bin" restore "$VERIFY_SNAPSHOT" --tag whatsapp-ip-agent --target "$work_dir"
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

if ! existing_container_names="$(docker ps -a --format '{{.Names}}')"; then
  echo "Could not safely check for a disposable container-name collision." >&2
  exit 1
fi

redis_status="skipped (manifest v1; Redis RDB metadata unavailable)"
case "$backup_manifest_version" in
  2|3)
  redis_status="pending"
  redis_rdb="$root/$backup_manifest_redis_artifact"
  actual_size="$(wc -c < "$redis_rdb" | tr -d '[:space:]')"
  if [[ ! "$actual_size" =~ ^[0-9]{1,18}$ ||
    "$actual_size" != "$backup_manifest_redis_size_bytes" ]]; then
    echo "Redis RDB size does not match the backup manifest." >&2
    exit 1
  fi
  actual_sha256="$(openssl dgst -sha256 "$redis_rdb" 2>/dev/null)"
  actual_sha256="${actual_sha256##*= }"
  actual_sha256="$(printf '%s' "$actual_sha256" | tr '[:upper:]' '[:lower:]')"
  expected_sha256="$(printf '%s' "$backup_manifest_redis_sha256" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$actual_sha256" =~ ^[[:xdigit:]]{64}$ ||
    "$actual_sha256" != "$expected_sha256" ]]; then
    echo "Redis RDB checksum does not match the backup manifest." >&2
    exit 1
  fi
  if ! docker image inspect "$backup_manifest_redis_image_id" >/dev/null 2>&1; then
    echo "Required Redis verification image is not available locally." >&2
    exit 1
  fi
  if grep -Fxq "$redis_container_name" <<< "$existing_container_names"; then
    echo "Disposable Redis container name already exists; refusing to use it." >&2
    exit 1
  fi
  redis_container_id="$(docker create --network none --name "$redis_container_name" \
    "$backup_manifest_redis_image_id" redis-server --dir /tmp --dbfilename app_redis.rdb \
    --appendonly no --save "" --port 6379)" || {
      echo "Could not create disposable Redis verification container." >&2
      exit 1
    }
  if [[ ! "$redis_container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    redis_container_id=""
    echo "Docker returned an invalid disposable Redis container ID." >&2
    exit 1
  fi
  redis_container_created=true
  chmod 0644 "$redis_rdb"
  docker cp "$redis_rdb" "$redis_container_id:/tmp/app_redis.rdb" >/dev/null 2>&1
  docker start "$redis_container_id" >/dev/null 2>&1

  ready_timeout=60
  ready_elapsed=0
  until docker exec "$redis_container_id" redis-cli -t 1 ping 2>/dev/null | grep -qx PONG; do
    if (( ready_elapsed >= ready_timeout )); then
      echo "Timed out waiting for disposable Redis readiness." >&2
      exit 1
    fi
    sleep 1
    ready_elapsed=$((ready_elapsed + 1))
  done
  printf 'PING\nSELECT 1\nINFO keyspace\nDBSIZE\n' |
    docker exec -i "$redis_container_id" redis-cli -e >/dev/null 2>&1
  if ! docker rm -f "$redis_container_id" >/dev/null 2>&1; then
    echo "Could not remove disposable Redis verification container." >&2
    exit 1
  fi
  redis_container_created=false
  redis_status="passed"
  ;;
  1) ;;
  *)
    echo "Unsupported backup manifest version for verification." >&2
    exit 1
    ;;
esac

if grep -Fxq "$container_name" <<< "$existing_container_names"; then
  echo "Disposable container name already exists; refusing to use it." >&2
  exit 1
fi

container_id="$(docker create --network none --name "$container_name" \
  -e POSTGRES_USER=restore_admin \
  -e POSTGRES_PASSWORD="$verify_password" \
  -e POSTGRES_DB=postgres \
  postgres:16-alpine)" || {
    echo "Could not create disposable PostgreSQL container." >&2
    exit 1
  }
if [[ ! "$container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
  container_id=""
  echo "Docker returned an invalid disposable container ID." >&2
  exit 1
fi
container_created=true
if ! docker start "$container_id" >/dev/null; then
  echo "Could not start disposable PostgreSQL container." >&2
  exit 1
fi

ready_timeout=60
ready_elapsed=0
until docker exec "$container_id" pg_isready -h 127.0.0.1 -U restore_admin -d postgres >/dev/null 2>&1; do
  if (( ready_elapsed >= ready_timeout )); then
    echo "Timed out waiting for disposable PostgreSQL readiness." >&2
    exit 1
  fi
  sleep 1
  ready_elapsed=$((ready_elapsed + 1))
done

docker cp "$root/globals.sql" "$container_id:/tmp/globals.sql"
docker exec "$container_id" psql -U restore_admin -d postgres -v ON_ERROR_STOP=1 -f /tmp/globals.sql >/dev/null
docker exec "$container_id" createdb -U restore_admin "$app_database"
docker cp "$root/application.dump" "$container_id:/tmp/application.dump"
docker exec "$container_id" pg_restore -U restore_admin --no-owner --no-acl -d "$app_database" /tmp/application.dump
if [[ "$n8n_backup_mode" == enabled ]]; then
  docker exec "$container_id" createdb -U restore_admin "$n8n_database"
  docker cp "$root/n8n.dump" "$container_id:/tmp/n8n.dump"
  docker exec "$container_id" pg_restore -U restore_admin --no-owner --no-acl -d "$n8n_database" /tmp/n8n.dump
fi

docker exec "$container_id" psql -U restore_admin -d "$app_database" -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM "conversations";' >/dev/null
docker exec "$container_id" psql -U restore_admin -d "$app_database" -v ON_ERROR_STOP=1 \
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
  docker cp "$root/evolution.dump" "$container_id:/tmp/evolution.dump"
  docker exec "$container_id" createdb -U restore_admin "$evolution_database"
  docker exec "$container_id" pg_restore -U restore_admin --no-owner --no-acl -d "$evolution_database" /tmp/evolution.dump
  docker exec "$container_id" psql -U restore_admin -d "$evolution_database" -v ON_ERROR_STOP=1 \
    -c 'SELECT count(*) FROM pg_catalog.pg_tables;' >/dev/null
fi

"$restic_bin" snapshots --tag whatsapp-ip-agent --latest 1 >/dev/null
echo "Disposable PostgreSQL restore, representative queries, and persistent-volume archive verification passed: $VERIFY_SNAPSHOT (Redis RDB verification: $redis_status)"
