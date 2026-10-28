#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

: "${BACKUP_ENV_FILE:=/etc/whatsapp-ip-agent/backup.env}"
if [[ ! -r "$BACKUP_ENV_FILE" ]]; then
  echo "Backup environment file is not readable: $BACKUP_ENV_FILE" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
source "$BACKUP_ENV_FILE"
set +a

case "${BACKUP_N8N_ENABLED:-}" in
  true|false) ;;
  *)
    echo "BACKUP_N8N_ENABLED must be set exactly to true or false." >&2
    exit 1
    ;;
esac

: "${PRODUCTION_ENV_FILE:=/etc/whatsapp-ip-agent/production.env}"
: "${COMPOSE_FILE:=docker-compose.prod.yml}"
: "${COMPOSE_PROJECT_DIR:=/opt/whatsapp-ip-agent}"
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE is required}"

cd "$COMPOSE_PROJECT_DIR"
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE

provider_lines="$(awk -F= '$1 == "WHATSAPP_PROVIDER" { print substr($0, index($0, "=") + 1) }' "$PRODUCTION_ENV_FILE")"
provider_count="$(printf '%s\n' "$provider_lines" | sed '/^$/d' | wc -l | tr -d ' ')"
if [[ "$provider_count" == "0" ]]; then
  if grep -Fq 'WHATSAPP_PROVIDER=${WHATSAPP_PROVIDER:-meta}' "$COMPOSE_FILE"; then
    whatsapp_provider=meta
  else
    echo "WHATSAPP_PROVIDER cannot be determined from $PRODUCTION_ENV_FILE or $COMPOSE_FILE" >&2
    exit 1
  fi
elif [[ "$provider_count" != "1" ]]; then
  echo "WHATSAPP_PROVIDER must be set exactly once in $PRODUCTION_ENV_FILE" >&2
  exit 1
else
  whatsapp_provider="$(printf '%s\n' "$provider_lines" | tr -d '\r')"
fi
case "$whatsapp_provider" in
  meta) include_evolution=false ;;
  evolution) include_evolution=true ;;
  *)
    echo "Unsupported or missing WHATSAPP_PROVIDER: $whatsapp_provider" >&2
    exit 1
    ;;
esac

if ! command -v docker >/dev/null 2>&1 || ! docker image inspect alpine:3.20 >/dev/null 2>&1; then
  echo "Required Docker image alpine:3.20 is not available locally" >&2
  exit 1
fi
if ! command -v restic >/dev/null 2>&1; then
  echo "restic is required" >&2
  exit 1
fi

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-backup.XXXXXX")"
quiesced=false
stopped_n8n=false
stopped_caddy=false
stopped_evolution=false
stopped_evolution_redis=false
restart_quiesced_services() {
  local failed=0

  if [[ "$stopped_n8n" == true ]]; then
    if "${compose[@]}" --profile n8n start n8n; then
      stopped_n8n=false
    else
      echo "Failed to restart backup-paused service: n8n" >&2
      failed=1
    fi
  fi
  if [[ "$stopped_caddy" == true ]]; then
    if "${compose[@]}" start caddy; then
      stopped_caddy=false
    else
      echo "Failed to restart backup-paused service: caddy" >&2
      failed=1
    fi
  fi
  if [[ "$stopped_evolution_redis" == true ]]; then
    if "${compose[@]}" --profile evolution start evolution-redis; then
      stopped_evolution_redis=false
    else
      echo "Failed to restart backup-paused service: evolution-redis" >&2
      failed=1
    fi
  fi
  if [[ "$stopped_evolution" == true ]]; then
    if "${compose[@]}" --profile evolution start evolution; then
      stopped_evolution=false
    else
      echo "Failed to restart backup-paused service: evolution" >&2
      failed=1
    fi
  fi

  return "$failed"
}
cleanup() {
  local original_status="$?"
  local cleanup_failed=0
  trap - EXIT
  set +e

  if [[ "$quiesced" == true ]]; then
    restart_quiesced_services || cleanup_failed=1
  fi
  if ! rm -rf -- "$work_dir"; then
    echo "Failed to remove temporary backup files." >&2
    cleanup_failed=1
  fi

  if [[ "$cleanup_failed" == 1 ]]; then
    if [[ "$original_status" == 0 ]]; then
      echo "Backup completed, but service restart or temporary-file cleanup failed." >&2
      original_status=1
    else
      echo "Backup failed; cleanup also failed. Preserving the original backup failure status." >&2
    fi
  fi

  exit "$original_status"
}
trap cleanup EXIT

compose=(docker compose --env-file "$PRODUCTION_ENV_FILE" -f "$COMPOSE_FILE")
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
manifest="$work_dir/manifest.txt"

{
  printf 'created_at_utc=%s\n' "$timestamp"
  printf 'compose_file=%s\n' "$COMPOSE_FILE"
  printf 'whatsapp_provider=%s\n' "$whatsapp_provider"
  git_revision="$(git rev-parse --verify HEAD 2>/dev/null || printf 'unknown')"
  printf 'git_revision=%s\n' "$git_revision"
} > "$manifest"

dump_database() {
  local database="$1"
  local output="$2"
  "${compose[@]}" exec -T postgres sh -c \
    'pg_dump --format=custom --no-owner --no-acl -U "$POSTGRES_USER" -d "$1"' \
    sh "$database" > "$output"
}

dump_globals() {
  "${compose[@]}" exec -T postgres sh -c \
    'pg_dumpall --globals-only -U "$POSTGRES_USER"' > "$work_dir/globals.sql"
}

service_running() {
  local service="$1"
  local services
  services="$("${compose[@]}" ps --status running --services)"
  [[ $'\n'"$services"$'\n' == *$'\n'"$service"$'\n'* ]]
}

n8n_service_running() {
  local services
  services="$("${compose[@]}" --profile n8n ps --status running --services)"
  [[ $'\n'"$services"$'\n' == *$'\nn8n\n'* ]]
}

evolution_service_running() {
  local service="$1"
  local services
  services="$("${compose[@]}" --profile evolution ps --status running --services)"
  [[ $'\n'"$services"$'\n' == *$'\n'"$service"$'\n'* ]]
}

archive_volume() {
  local volume="$1"
  local output="$2"
  docker run --rm \
    -v "${volume}:/source:ro" \
    -v "$work_dir:/backup" \
    alpine:3.20 \
    tar -czf "/backup/$output" -C /source .
}

app_database="${BACKUP_APP_DATABASE:-whatsapp_agent}"
evolution_database="${BACKUP_EVOLUTION_DATABASE:-evolution}"
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  n8n_database="${BACKUP_N8N_DATABASE:-n8n}"
  n8n_volume="${BACKUP_N8N_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_n8n_data}"
fi

if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  n8n_configured_services="$("${compose[@]}" --profile n8n config --services)" || {
    echo "Could not inspect the Compose n8n profile while BACKUP_N8N_ENABLED=true." >&2
    exit 1
  }
  if ! grep -Fxq 'n8n' <<< "$n8n_configured_services"; then
    echo "BACKUP_N8N_ENABLED=true, but the n8n service is not configured in Compose." >&2
    exit 1
  fi
  if ! n8n_service_running; then
    echo "BACKUP_N8N_ENABLED=true, but the n8n service/container is not running." >&2
    exit 1
  fi
  if ! "${compose[@]}" exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$1" -tA -c "SELECT 1"' sh "$n8n_database" >/dev/null 2>&1; then
    echo "BACKUP_N8N_ENABLED=true, but the n8n database is missing or unavailable." >&2
    exit 1
  fi
  if ! docker volume inspect "$n8n_volume" >/dev/null 2>&1; then
    echo "BACKUP_N8N_ENABLED=true, but the configured n8n volume is missing or unavailable." >&2
    exit 1
  fi
fi

dump_globals

quiesced=true
if [[ "$BACKUP_N8N_ENABLED" == true ]] && n8n_service_running; then
  stopped_n8n=true
  "${compose[@]}" --profile n8n stop n8n >/dev/null
fi
if service_running caddy; then
  stopped_caddy=true
  "${compose[@]}" stop caddy >/dev/null
fi
if [[ "$include_evolution" == true ]]; then
  if evolution_service_running evolution; then
    stopped_evolution=true
    "${compose[@]}" --profile evolution stop evolution >/dev/null
  fi
  if evolution_service_running evolution-redis; then
    stopped_evolution_redis=true
    "${compose[@]}" --profile evolution stop evolution-redis >/dev/null
  fi
fi

dump_database "$app_database" "$work_dir/application.dump"
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  dump_database "$n8n_database" "$work_dir/n8n.dump"
fi
if [[ "$include_evolution" == true ]]; then
  dump_database "$evolution_database" "$work_dir/evolution.dump"
fi

{
  printf 'app_database=%s\n' "$app_database"
  printf 'evolution_database=%s\n' "$evolution_database"
  if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
    printf 'n8n_backup=enabled\n'
    printf 'n8n_database=%s\n' "$n8n_database"
  else
    printf 'n8n_backup=excluded\n'
    printf 'n8n_exclusion=explicitly_disabled_by_configuration\n'
  fi
} >> "$manifest"

if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  archive_volume "$n8n_volume" "n8n_data.tar.gz"
fi
archive_volume "${BACKUP_CADDY_DATA_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_caddy_data}" "caddy_data.tar.gz"
archive_volume "${BACKUP_CADDY_CONFIG_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_caddy_config}" "caddy_config.tar.gz"

if [[ "$include_evolution" == true ]]; then
  archive_volume "${BACKUP_EVOLUTION_REDIS_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_evolution_redis_data}" "evolution_redis_data.tar.gz"
fi

if ! restart_quiesced_services; then
  echo "Backup cannot continue because one or more paused services failed to restart." >&2
  exit 1
fi
quiesced=false

restic backup "$work_dir" --tag whatsapp-ip-agent --tag "$timestamp"
restic check
echo "Encrypted backup completed: $timestamp"
