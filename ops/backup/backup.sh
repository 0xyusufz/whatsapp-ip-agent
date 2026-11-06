#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

current_stage=configuration_loading
early_failure_diagnostic() {
  local status="$?"
  trap - EXIT
  if (( status != 0 )); then
    printf 'Backup failed stage=%s exit_status=%s\n' "$current_stage" "$status" >&2
  fi
  exit "$status"
}
trap early_failure_diagnostic EXIT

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

current_stage=provider_detection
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

current_stage=runtime_preflight
if ! command -v docker >/dev/null 2>&1 || ! docker image inspect alpine:3.20 >/dev/null 2>&1; then
  echo "Required Docker image alpine:3.20 is not available locally" >&2
  exit 1
fi
if ! command -v restic >/dev/null 2>&1; then
  echo "restic is required" >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to validate the Redis snapshot" >&2
  exit 1
fi

current_stage=workspace_setup
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-backup.XXXXXX")"
quiesced=false
stopped_n8n=false
stopped_caddy=false
stopped_evolution=false
stopped_evolution_redis=false
cleanup_started=false
recovery_pass_completed=false
restart_attempted_n8n=false
restart_attempted_caddy=false
restart_attempted_evolution_redis=false
restart_attempted_evolution=false
app_redis_validation_container_id=""
app_redis_validation_container_created=false
app_redis_validation_container_name="whatsapp-ip-redis-rdb-check-$$"

restart_quiesced_services() {
  local failed=0
  local evolution_redis_failed=0
  local running_state

  if [[ "$stopped_n8n" == true ]]; then
    if [[ "$restart_attempted_n8n" == true ]]; then
      echo "Not retrying recovery for n8n after its restart attempt." >&2
      failed=1
    else
      restart_attempted_n8n=true
      if "${compose[@]}" --profile n8n start n8n; then
        stopped_n8n=false
      else
        echo "Failed to restart backup-paused service: n8n" >&2
        failed=1
      fi
    fi
  fi
  if [[ "$stopped_caddy" == true ]]; then
    if [[ "$restart_attempted_caddy" == true ]]; then
      echo "Not retrying recovery for caddy after its restart attempt." >&2
      failed=1
    else
      restart_attempted_caddy=true
      if docker start "$caddy_container_id" >/dev/null; then
        if running_state="$(docker inspect --format '{{.State.Running}}' "$caddy_container_id")" &&
          [[ "$running_state" == true ]]; then
          stopped_caddy=false
        else
          echo "Failed to verify backup-paused service is running: caddy" >&2
          failed=1
        fi
      else
        echo "Failed to restart backup-paused service: caddy" >&2
        failed=1
      fi
    fi
  fi
  if [[ "$stopped_evolution_redis" == true ]]; then
    if [[ "$restart_attempted_evolution_redis" == true ]]; then
      echo "Not retrying recovery for evolution-redis after its restart attempt." >&2
      failed=1
      evolution_redis_failed=1
    else
      restart_attempted_evolution_redis=true
      if "${compose[@]}" --profile evolution start evolution-redis; then
        stopped_evolution_redis=false
      else
        echo "Failed to restart backup-paused service: evolution-redis" >&2
        failed=1
        evolution_redis_failed=1
      fi
    fi
  fi
  if [[ "$stopped_evolution" == true ]]; then
    if [[ "$evolution_redis_failed" == 1 ]]; then
      echo "Skipping Evolution restart because its Redis dependency did not restart." >&2
      failed=1
    elif [[ "$restart_attempted_evolution" == true ]]; then
      echo "Not retrying recovery for evolution after its restart attempt." >&2
      failed=1
    else
      restart_attempted_evolution=true
      if "${compose[@]}" --profile evolution start evolution; then
        stopped_evolution=false
      else
        echo "Failed to restart backup-paused service: evolution" >&2
        failed=1
      fi
    fi
  fi

  return "$failed"
}
cleanup() {
  local original_status="$?"
  local cleanup_failed=0
  local failure_stage="$current_stage"

  if [[ "$cleanup_started" == true ]]; then
    return
  fi
  cleanup_started=true
  trap - EXIT
  trap '' INT TERM
  set +e

  if [[ "$app_redis_validation_container_created" == true &&
    "$app_redis_validation_container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    if ! docker rm -f "$app_redis_validation_container_id" >/dev/null 2>&1; then
      echo "Failed to remove disposable Redis validation container." >&2
      cleanup_failed=1
      current_stage=redis_validation_cleanup
    else
      app_redis_validation_container_created=false
    fi
  fi

  if [[ "$quiesced" == true ]]; then
    if [[ "$recovery_pass_completed" == false ]]; then
      current_stage=service_recovery
      restart_quiesced_services || cleanup_failed=1
      recovery_pass_completed=true
    fi
  fi
  if ! rm -rf -- "$work_dir"; then
    echo "Failed to remove temporary backup files." >&2
    cleanup_failed=1
    current_stage=temporary_file_cleanup
  fi

  if [[ "$cleanup_failed" == 1 ]]; then
    if [[ "$original_status" == 0 ]]; then
      original_status=1
      failure_stage="$current_stage"
      echo "Service recovery or temporary-file cleanup failed." >&2
    else
      echo "Backup failed; cleanup also failed. Preserving the original backup failure status." >&2
    fi
  fi
  if [[ "$original_status" != 0 ]]; then
    printf 'Backup failed stage=%s exit_status=%s\n' "$failure_stage" "$original_status" >&2
  fi

  exit "$original_status"
}
trap - EXIT
trap cleanup EXIT
trap 'echo "Backup interrupted by SIGINT; attempting service recovery." >&2; exit 130' INT
trap 'echo "Backup interrupted by SIGTERM; attempting service recovery." >&2; exit 143' TERM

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
  if ! services="$("${compose[@]}" ps --status running --services)"; then
    return 2
  fi
  [[ $'\n'"$services"$'\n' == *$'\n'"$service"$'\n'* ]]
}

n8n_service_running() {
  local services
  if ! services="$("${compose[@]}" --profile n8n ps --status running --services)"; then
    return 2
  fi
  [[ $'\n'"$services"$'\n' == *$'\nn8n\n'* ]]
}

evolution_service_running() {
  local service="$1"
  local services
  if ! services="$("${compose[@]}" --profile evolution ps --status running --services)"; then
    return 2
  fi
  [[ $'\n'"$services"$'\n' == *$'\n'"$service"$'\n'* ]]
}

require_service_query() {
  local service="$1"
  local query_status
  if "$2" "$service"; then
    return 0
  else
    query_status="$?"
  fi
  if [[ "$query_status" == 2 ]]; then
    printf 'Could not determine whether service is running: %s\n' "$service" >&2
    return 2
  fi
  return 1
}

archive_volume() {
  local volume="$1"
  local output="$2"
  docker run --rm \
    --mount "type=volume,source=${volume},target=/source,readonly" \
    -v "$work_dir:/backup" \
    alpine:3.20 \
    tar -czf "/backup/$output" -C /source .
}

readonly MAX_DISK_SPACE_BYTES=4000000000000000000
readonly DEFAULT_DISK_SPACE_RESERVE_BYTES=5368709120
readonly DEFAULT_APP_REDIS_RDB_RESERVE_BYTES=5368709120
readonly APP_REDIS_IMAGE=redis:7-alpine

is_supported_byte_count() {
  [[ "$1" =~ ^[0-9]{1,18}$ ]]
}

database_size_bytes() {
  local database="$1"
  local size
  size="$("${compose[@]}" exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$1" -At -c "SELECT pg_database_size(current_database())"' \
    sh "$database" 2>/dev/null)" || return 1
  size="$(printf '%s' "$size" | tr -d '[:space:]')"
  is_supported_byte_count "$size" || return 1
  printf '%s\n' "$size"
}

globals_dump_size_bytes() {
  local size
  size="$("${compose[@]}" exec -T postgres sh -c \
    'pg_dumpall --globals-only -U "$POSTGRES_USER"' 2>/dev/null | wc -c)" || return 1
  size="$(printf '%s' "$size" | tr -d '[:space:]')"
  is_supported_byte_count "$size" || return 1
  printf '%s\n' "$size"
}

volume_tar_size_bytes() {
  local volume="$1"
  local size
  size="$(docker run --rm \
    --mount "type=volume,source=${volume},target=/source,readonly" \
    alpine:3.20 \
    tar -cf - -C /source . 2>/dev/null | wc -c)" || return 1
  size="$(printf '%s' "$size" | tr -d '[:space:]')"
  is_supported_byte_count "$size" || return 1
  printf '%s\n' "$size"
}

add_doubled_disk_space_estimate() {
  local measured="$1"
  local bytes
  is_supported_byte_count "$measured" || return 1
  bytes=$((10#$measured))
  (( bytes <= MAX_DISK_SPACE_BYTES / 2 )) || return 1
  bytes=$((bytes * 2))
  (( required_disk_space_bytes <= MAX_DISK_SPACE_BYTES - bytes )) || return 1
  required_disk_space_bytes=$((required_disk_space_bytes + bytes))
}

disk_space_preflight() {
  local reserve_bytes="${BACKUP_DISK_SPACE_RESERVE_BYTES-$DEFAULT_DISK_SPACE_RESERVE_BYTES}"
  local redis_reserve_bytes="${BACKUP_APP_REDIS_RDB_RESERVE_BYTES-$DEFAULT_APP_REDIS_RDB_RESERVE_BYTES}"
  local free_kib free_bytes measured volume database
  local -a included_volumes databases
  required_disk_space_bytes=0

  if ! is_supported_byte_count "$reserve_bytes"; then
    echo "BACKUP_DISK_SPACE_RESERVE_BYTES must be a non-negative integer within the supported range." >&2
    return 1
  fi
  reserve_bytes=$((10#$reserve_bytes))
  if ! is_supported_byte_count "$redis_reserve_bytes"; then
    echo "BACKUP_APP_REDIS_RDB_RESERVE_BYTES must be a non-negative integer within the supported range." >&2
    return 1
  fi
  redis_reserve_bytes=$((10#$redis_reserve_bytes))

  free_kib="$(df -Pk "$work_dir" 2>/dev/null |
    awk 'NR > 1 { available = $4 } END { if (available ~ /^[0-9]+$/) print available; else exit 1 }')" || {
    echo "Could not determine free space for the backup temporary filesystem." >&2
    return 1
  }
  if ! is_supported_byte_count "$free_kib" ||
    (( 10#$free_kib > MAX_DISK_SPACE_BYTES / 1024 )); then
    echo "Could not determine free space for the backup temporary filesystem." >&2
    return 1
  fi
  free_bytes=$((10#$free_kib * 1024))

  databases=("$app_database")
  [[ "$BACKUP_N8N_ENABLED" != true ]] || databases+=("$n8n_database")
  [[ "$include_evolution" != true ]] || databases+=("$evolution_database")
  for database in "${databases[@]}"; do
    measured="$(database_size_bytes "$database")" || {
      echo "Could not estimate an included PostgreSQL dump size." >&2
      return 1
    }
    add_doubled_disk_space_estimate "$measured" || {
      echo "The estimated backup temporary-space requirement exceeds the supported range." >&2
      return 1
    }
  done

  measured="$(globals_dump_size_bytes)" || {
    echo "Could not estimate the PostgreSQL globals dump size." >&2
    return 1
  }
  add_doubled_disk_space_estimate "$measured" || {
    echo "The estimated backup temporary-space requirement exceeds the supported range." >&2
    return 1
  }

  included_volumes=("$caddy_data_volume" "$caddy_config_volume")
  [[ "$BACKUP_N8N_ENABLED" != true ]] || included_volumes+=("$n8n_volume")
  [[ "$include_evolution" != true ]] || included_volumes+=("$evolution_redis_volume")
  for volume in "${included_volumes[@]}"; do
    measured="$(volume_tar_size_bytes "$volume")" || {
      echo "Could not estimate an included Docker volume archive size." >&2
      return 1
    }
    add_doubled_disk_space_estimate "$measured" || {
      echo "The estimated backup temporary-space requirement exceeds the supported range." >&2
      return 1
    }
  done
  (( required_disk_space_bytes <= MAX_DISK_SPACE_BYTES - redis_reserve_bytes )) || {
    echo "The estimated backup temporary-space requirement exceeds the supported range." >&2
    return 1
  }
  required_disk_space_bytes=$((required_disk_space_bytes + redis_reserve_bytes))

  (( required_disk_space_bytes <= MAX_DISK_SPACE_BYTES - reserve_bytes )) || {
    echo "The estimated backup temporary-space requirement exceeds the supported range." >&2
    return 1
  }
  required_disk_space_bytes=$((required_disk_space_bytes + reserve_bytes))
  if (( free_bytes < required_disk_space_bytes )); then
    printf 'Insufficient free space on the backup temporary filesystem: required %s bytes, available %s bytes.\n' \
      "$required_disk_space_bytes" "$free_bytes" >&2
    return 1
  fi
}

app_database="${BACKUP_APP_DATABASE:-whatsapp_agent}"
evolution_database="${BACKUP_EVOLUTION_DATABASE:-evolution}"
app_redis_volume="${BACKUP_APP_REDIS_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_app_redis_data}"
caddy_data_volume="${BACKUP_CADDY_DATA_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_caddy_data}"
caddy_config_volume="${BACKUP_CADDY_CONFIG_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_caddy_config}"
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  n8n_database="${BACKUP_N8N_DATABASE:-n8n}"
  n8n_volume="${BACKUP_N8N_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_n8n_data}"
fi
if [[ "$include_evolution" == true ]]; then
  evolution_redis_volume="${BACKUP_EVOLUTION_REDIS_VOLUME:-${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}_evolution_redis_data}"
fi

preflight_volume() {
  local volume="$1"
  if ! docker volume inspect "$volume" >/dev/null 2>&1; then
    echo "Required backup volume is missing or unavailable: $volume" >&2
    return 1
  fi
}

verify_app_redis_identity() {
  local project="${COMPOSE_PROJECT_NAME:-whatsapp-ip-agent-prod}"
  local running_services container_id mounts labels
  if ! running_services="$("${compose[@]}" ps --status running --services)"; then
    echo "Could not determine whether app-redis is running." >&2
    return 1
  fi
  if [[ $'\n'"$running_services"$'\n' != *$'\n'app-redis$'\n'* ]]; then
    echo "Required backup service is not running: app-redis" >&2
    return 1
  fi
  if ! container_id="$("${compose[@]}" ps -q app-redis)" ||
    [[ ! "$container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    echo "Could not identify exactly one app-redis container." >&2
    return 1
  fi
  if ! mounts="$(docker inspect --format \
    '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$container_id")" ||
    [[ "$mounts" != "$app_redis_volume" ]]; then
    echo "app-redis /data volume does not match the configured app Redis volume." >&2
    return 1
  fi
  if ! labels="$(docker volume inspect --format \
    '{{ index .Labels "com.docker.compose.volume" }}|{{ index .Labels "com.docker.compose.project" }}' \
    "$app_redis_volume")" ||
    [[ "$labels" != "app_redis_data|$project" ]]; then
    echo "Configured app Redis volume is not the expected Compose volume." >&2
    return 1
  fi
  app_redis_container_id="$container_id"
}

app_redis_ready() {
  local response
  response="$("${compose[@]}" exec -T app-redis redis-cli -t 2 ping 2>/dev/null)" || return 1
  [[ "$response" == PONG ]]
}

app_redis_metadata() {
  local identity server_info
  identity="$(docker inspect --format '{{.Image}}|{{.Config.Image}}' "$app_redis_container_id")" || return 1
  IFS='|' read -r app_redis_image_id app_redis_image <<< "$identity"
  [[ "$app_redis_image" == "$APP_REDIS_IMAGE" &&
    "$app_redis_image_id" =~ ^sha256:[[:xdigit:]]{64}$ ]] || return 1
  server_info="$("${compose[@]}" exec -T app-redis redis-cli INFO server 2>/dev/null)" || return 1
  app_redis_version="$(printf '%s\n' "$server_info" |
    awk -F: '$1 == "redis_version" { gsub(/\r/, "", $2); print $2; exit }')"
  [[ "$app_redis_version" =~ ^7\.[0-9]+\.[0-9]+$ ]]
}

validate_app_redis_rdb() {
  local artifact="$1"
  local names
  if ! names="$(docker ps -a --format '{{.Names}}')"; then
    echo "Could not safely check for a disposable Redis container-name collision." >&2
    return 1
  fi
  if grep -Fxq "$app_redis_validation_container_name" <<< "$names"; then
    echo "Disposable Redis validation container name already exists." >&2
    return 1
  fi
  app_redis_validation_container_id="$(docker create --network none \
    --name "$app_redis_validation_container_name" "$app_redis_image_id" \
    redis-server --dir /tmp --dbfilename app_redis.rdb --appendonly no --save "" --port 6379)" || {
      echo "Could not create disposable Redis validation container." >&2
      return 1
    }
  if [[ ! "$app_redis_validation_container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    app_redis_validation_container_id=""
    echo "Docker returned an invalid disposable Redis container ID." >&2
    return 1
  fi
  app_redis_validation_container_created=true
  chmod 0644 "$artifact" || return 1
  docker cp "$artifact" "$app_redis_validation_container_id:/tmp/app_redis.rdb" \
    >/dev/null 2>&1 || return 1
  docker start "$app_redis_validation_container_id" >/dev/null 2>&1 || return 1

  local elapsed=0
  until docker exec "$app_redis_validation_container_id" redis-cli -t 1 ping 2>/dev/null |
    grep -qx PONG; do
    if (( elapsed >= 60 )); then
      echo "Timed out waiting for disposable Redis readiness." >&2
      return 1
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  printf 'PING\nSELECT 1\nINFO keyspace\nDBSIZE\n' |
    docker exec -i "$app_redis_validation_container_id" redis-cli -e \
      >/dev/null 2>&1 || return 1
}

file_size_bytes() {
  local size
  size="$(wc -c < "$1" | tr -d '[:space:]')" || return 1
  is_supported_byte_count "$size" && (( 10#$size > 0 )) || return 1
  printf '%s\n' "$size"
}

file_sha256() {
  local output digest
  output="$(openssl dgst -sha256 "$1" 2>/dev/null)" || return 1
  digest="${output##*= }"
  [[ "$digest" =~ ^[[:xdigit:]]{64}$ ]] || return 1
  printf '%s\n' "$digest"
}

if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  current_stage=n8n_preflight
  n8n_configured_services="$("${compose[@]}" --profile n8n config --services)" || {
    echo "Could not inspect the Compose n8n profile while BACKUP_N8N_ENABLED=true." >&2
    exit 1
  }
  if ! grep -Fxq 'n8n' <<< "$n8n_configured_services"; then
    echo "BACKUP_N8N_ENABLED=true, but the n8n service is not configured in Compose." >&2
    exit 1
  fi
  if require_service_query n8n n8n_service_running; then
    :
  else
    query_status="$?"
    if [[ "$query_status" == 2 ]]; then
      exit 1
    fi
    echo "BACKUP_N8N_ENABLED=true, but the n8n service/container is not running." >&2
    exit 1
  fi
  if ! "${compose[@]}" exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$1" -tA -c "SELECT 1"' sh "$n8n_database" >/dev/null 2>&1; then
    echo "BACKUP_N8N_ENABLED=true, but the n8n database is missing or unavailable." >&2
    exit 1
  fi
fi

current_stage=volume_preflight
preflight_volume "$app_redis_volume"
preflight_volume "$caddy_data_volume"
preflight_volume "$caddy_config_volume"
if [[ "$include_evolution" == true ]]; then
  preflight_volume "$evolution_redis_volume"
fi
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  preflight_volume "$n8n_volume"
fi

current_stage=disk_space_preflight
disk_space_preflight || exit 1

current_stage=app_redis_preflight
if ! verify_app_redis_identity || ! app_redis_ready; then
  echo "Required app Redis service or volume is unavailable or mismatched." >&2
  exit 1
fi
if ! app_redis_metadata; then
  echo "Could not safely identify the app Redis image and version." >&2
  exit 1
fi
if ! docker image inspect "$app_redis_image_id" >/dev/null 2>&1; then
  echo "The running app Redis image is not available locally for isolated validation." >&2
  exit 1
fi

current_stage=app_redis_rdb_capture
redis_partial="$(mktemp "$work_dir/app_redis.rdb.partial.XXXXXX")"
if ! "${compose[@]}" exec -T app-redis redis-cli --rdb - \
  > "$redis_partial" 2>"$work_dir/app_redis_capture.stderr"; then
  echo "Could not capture the app Redis RDB snapshot." >&2
  exit 1
fi
rm -f -- "$work_dir/app_redis_capture.stderr"
redis_size_bytes="$(file_size_bytes "$redis_partial")" || {
  echo "The app Redis RDB snapshot is missing or empty." >&2
  exit 1
}
current_stage=app_redis_rdb_validation
validate_app_redis_rdb "$redis_partial" || {
  echo "The app Redis RDB snapshot failed isolated validation." >&2
  exit 1
}
if ! docker rm -f "$app_redis_validation_container_id" >/dev/null 2>&1; then
  echo "Failed to remove disposable Redis validation container." >&2
  exit 1
fi
app_redis_validation_container_created=false
redis_sha256="$(file_sha256 "$redis_partial")" || {
  echo "Could not calculate the app Redis RDB checksum." >&2
  exit 1
}
mv -- "$redis_partial" "$work_dir/app_redis.rdb"

current_stage=postgres_globals_dump
dump_globals

quiesced=true
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  current_stage=service_state_query
  if require_service_query n8n n8n_service_running; then
    current_stage=service_stop_n8n
    stopped_n8n=true
    "${compose[@]}" --profile n8n stop n8n >/dev/null
  else
    query_status="$?"
    [[ "$query_status" == 1 ]] || exit 1
  fi
fi
current_stage=service_state_query
if require_service_query caddy service_running; then
  caddy_container_id="$("${compose[@]}" ps -q caddy)" || {
    echo "Could not identify the running Caddy container." >&2
    exit 1
  }
  if [[ ! "$caddy_container_id" =~ ^[[:xdigit:]]{12,64}$ ]]; then
    echo "Could not identify exactly one running Caddy container." >&2
    exit 1
  fi
  current_stage=service_stop_caddy
  stopped_caddy=true
  "${compose[@]}" stop caddy >/dev/null
else
  query_status="$?"
  [[ "$query_status" == 1 ]] || exit 1
fi
if [[ "$include_evolution" == true ]]; then
  current_stage=service_state_query
  if require_service_query evolution evolution_service_running; then
    current_stage=service_stop_evolution
    stopped_evolution=true
    "${compose[@]}" --profile evolution stop evolution >/dev/null
  else
    query_status="$?"
    [[ "$query_status" == 1 ]] || exit 1
  fi
  current_stage=service_state_query
  if require_service_query evolution-redis evolution_service_running; then
    current_stage=service_stop_evolution_redis
    stopped_evolution_redis=true
    "${compose[@]}" --profile evolution stop evolution-redis >/dev/null
  else
    query_status="$?"
    [[ "$query_status" == 1 ]] || exit 1
  fi
fi

current_stage=application_database_dump
dump_database "$app_database" "$work_dir/application.dump"
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  current_stage=n8n_database_dump
  dump_database "$n8n_database" "$work_dir/n8n.dump"
fi
if [[ "$include_evolution" == true ]]; then
  current_stage=evolution_database_dump
  dump_database "$evolution_database" "$work_dir/evolution.dump"
fi

{
  printf 'manifest_version=3\n'
  printf 'app_database=%s\n' "$app_database"
  printf 'evolution_database=%s\n' "$evolution_database"
  printf 'redis_artifact=app_redis.rdb\n'
  printf 'redis_artifact_format=rdb\n'
  printf 'redis_version=%s\n' "$app_redis_version"
  printf 'redis_image=%s\n' "$app_redis_image"
  printf 'redis_image_id=%s\n' "$app_redis_image_id"
  printf 'redis_artifact_size_bytes=%s\n' "$redis_size_bytes"
  printf 'redis_artifact_sha256=%s\n' "$redis_sha256"
  if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
    printf 'n8n_backup=enabled\n'
    printf 'n8n_database=%s\n' "$n8n_database"
  else
    printf 'n8n_backup=excluded\n'
    printf 'n8n_exclusion=explicitly_disabled_by_configuration\n'
  fi
} >> "$manifest"

if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  current_stage=n8n_volume_archive
  archive_volume "$n8n_volume" "n8n_data.tar.gz"
fi
current_stage=caddy_data_archive
archive_volume "$caddy_data_volume" "caddy_data.tar.gz"
current_stage=caddy_config_archive
archive_volume "$caddy_config_volume" "caddy_config.tar.gz"

if [[ "$include_evolution" == true ]]; then
  current_stage=evolution_redis_archive
  archive_volume "$evolution_redis_volume" "evolution_redis_data.tar.gz"
fi

record_archive_metadata() {
  local key="$1"
  local filename="$2"
  local size digest
  size="$(file_size_bytes "$work_dir/$filename")" || {
    echo "Volume archive is missing or empty: $filename" >&2
    return 1
  }
  digest="$(file_sha256 "$work_dir/$filename")" || {
    echo "Could not calculate the volume archive checksum: $filename" >&2
    return 1
  }
  {
    printf 'archive_%s_size_bytes=%s\n' "$key" "$size"
    printf 'archive_%s_sha256=%s\n' "$key" "$digest"
  } >> "$manifest"
}

current_stage=volume_archive_metadata
record_archive_metadata caddy_data caddy_data.tar.gz
record_archive_metadata caddy_config caddy_config.tar.gz
if [[ "$include_evolution" == true ]]; then
  record_archive_metadata evolution_redis_data evolution_redis_data.tar.gz
fi
if [[ "$BACKUP_N8N_ENABLED" == true ]]; then
  record_archive_metadata n8n_data n8n_data.tar.gz
fi

current_stage=service_recovery
recovery_status=0
restart_quiesced_services || recovery_status="$?"
recovery_pass_completed=true
if [[ "$recovery_status" != 0 ]]; then
  echo "Backup cannot continue because one or more paused services failed to restart." >&2
  exit 1
fi
quiesced=false

current_stage=restic_backup
restic backup "$work_dir" --tag whatsapp-ip-agent --tag "$timestamp"
current_stage=restic_check
restic check
current_stage=completion
echo "Encrypted backup completed: $timestamp"
