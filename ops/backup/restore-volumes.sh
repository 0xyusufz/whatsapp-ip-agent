#!/usr/bin/env bash
set -Eeuo pipefail

umask 077
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$script_dir/backup-manifest.sh"

if [[ "$#" != 1 ]]; then
  echo "Usage: restore-volumes.sh <directory-containing-manifest.txt>" >&2
  exit 2
fi
: "${CONFIRM_VOLUME_RESTORE:?Set CONFIRM_VOLUME_RESTORE=yes after reviewing the isolated recovery project.}"
[[ "$CONFIRM_VOLUME_RESTORE" == yes ]] || {
  echo "Explicit confirmation is required." >&2
  exit 1
}
: "${RECOVERY_COMPOSE_FILE:?Set RECOVERY_COMPOSE_FILE to a dedicated recovery-only Compose file.}"
: "${RECOVERY_ENV_FILE:?Set RECOVERY_ENV_FILE to a recovery-only, credential-free env file.}"
: "${RECOVERY_PROJECT_NAME:?Set RECOVERY_PROJECT_NAME to a unique whatsapp-ip-recovery-<24 hex> name.}"

snapshot_root="$1"
if [[ ! -d "$snapshot_root" || -L "$snapshot_root" ]]; then
  echo "Snapshot artifact directory must be an existing real directory." >&2
  exit 1
fi
snapshot_root="$(cd -P -- "$snapshot_root" && pwd -P)"
[[ -f "$snapshot_root/manifest.txt" && ! -L "$snapshot_root/manifest.txt" ]] || {
  echo "Snapshot artifact directory must contain a regular manifest.txt." >&2
  exit 1
}
[[ -f "$RECOVERY_COMPOSE_FILE" && ! -L "$RECOVERY_COMPOSE_FILE" ]] || {
  echo "Recovery Compose file must be a regular, non-symlink file." >&2
  exit 1
}
[[ -f "$RECOVERY_ENV_FILE" && ! -L "$RECOVERY_ENV_FILE" ]] || {
  echo "Recovery env file must be a regular, non-symlink file." >&2
  exit 1
}
command -v python3 >/dev/null 2>&1 && command -v docker >/dev/null 2>&1 &&
  command -v openssl >/dev/null 2>&1 || {
  echo "Python 3, Docker Compose, Docker, and OpenSSL are required." >&2
  exit 1
}

load_backup_manifest "$snapshot_root/manifest.txt"
provider="$backup_manifest_provider"
n8n_mode="$backup_manifest_n8n_mode"
if [[ "$backup_manifest_version" != 2 ]]; then
  echo "Named-volume recovery requires a version 2 manifest with the app Redis RDB." >&2
  exit 1
fi
require_backup_artifacts "$snapshot_root" verification "$n8n_mode" "$provider"
app_redis_rdb="$snapshot_root/$backup_manifest_redis_artifact"
[[ -f "$app_redis_rdb" && ! -L "$app_redis_rdb" ]] || {
  echo "Redis RDB must be a regular, non-symlink snapshot artifact." >&2
  exit 1
}
actual_size="$(wc -c < "$app_redis_rdb" | tr -d '[:space:]')"
actual_sha="$(openssl dgst -sha256 "$app_redis_rdb" 2>/dev/null)"
actual_sha="${actual_sha##*= }"
actual_sha="$(printf '%s' "$actual_sha" | tr '[:upper:]' '[:lower:]')"
expected_sha="$(printf '%s' "$backup_manifest_redis_sha256" | tr '[:upper:]' '[:lower:]')"
if [[ "$actual_size" != "$backup_manifest_redis_size_bytes" ||
  "$actual_sha" != "$expected_sha" ]]; then
  echo "Redis RDB size or checksum does not match the manifest." >&2
  exit 1
fi

operation_id="${RECOVERY_PROJECT_NAME##*-}"
if [[ "$RECOVERY_PROJECT_NAME" == whatsapp-ip-agent-prod ||
  ! "$RECOVERY_PROJECT_NAME" =~ ^whatsapp-ip-recovery-[0-9a-f]{24}$ ]]; then
  echo "Refusing production or non-unique recovery Compose project name." >&2
  exit 1
fi
RESTORE_HELPER_IMAGE="${RESTORE_HELPER_IMAGE:-python:3.12-alpine}"
APP_REDIS_IMAGE="${APP_REDIS_IMAGE:-$backup_manifest_redis_image}"
[[ "$RESTORE_HELPER_IMAGE" == python:3.12-alpine &&
  "$APP_REDIS_IMAGE" == "$backup_manifest_redis_image" ]] || {
  echo "Restore helper or Redis image does not match the supported recovery images." >&2
  exit 1
}

temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-volume-restore.XXXXXX")"
temp_dir="$(cd -P -- "$temp_dir" && pwd -P)"
lock_dir="${TMPDIR:-/tmp}/whatsapp-ip-volume-restore-${operation_id}.lock"
lock_created=false
redis_container_id=""
redis_container_name=""
redis_container_role=""
redis_container_created=false
cleanup() {
  local status="$?"
  local cleanup_failed=0
  local candidate=""
  trap - EXIT
  if [[ "$redis_container_created" == true ]]; then
    candidate="$redis_container_id"
    if [[ ! "$candidate" =~ ^[[:xdigit:]]{12,64}$ ]]; then
      candidate="$(docker ps -aq --filter "label=io.whatsapp-ip.restore.operation=$operation_id" \
        --filter "name=$redis_container_name" 2>/dev/null | tr -d '[:space:]')" || cleanup_failed=1
    fi
    if [[ "$candidate" =~ ^[[:xdigit:]]{12,64}$ ]]; then
      local identity
      identity="$(docker inspect --format \
        '{{.Name}}|{{ index .Config.Labels "io.whatsapp-ip.restore.operation" }}|{{ index .Config.Labels "io.whatsapp-ip.restore.project" }}|{{ index .Config.Labels "io.whatsapp-ip.restore.role" }}' \
        "$candidate" 2>/dev/null)" || cleanup_failed=1
      if [[ "$identity" == "/$redis_container_name|$operation_id|$RECOVERY_PROJECT_NAME|$redis_container_role" ]]; then
        docker stop --time 30 "$candidate" >/dev/null 2>&1 || cleanup_failed=1
        docker rm "$candidate" >/dev/null 2>&1 || cleanup_failed=1
      else
        echo "Refusing cleanup: Redis helper container ownership could not be verified." >&2
        cleanup_failed=1
      fi
    elif [[ -n "$candidate" ]]; then
      echo "Refusing cleanup: multiple or invalid operation-owned containers were found." >&2
      cleanup_failed=1
    fi
  fi
  if [[ -d "$temp_dir" && ! -L "$temp_dir" ]]; then
    rm -rf -- "$temp_dir" || cleanup_failed=1
  fi
  if [[ "$lock_created" == true && -d "$lock_dir" && ! -L "$lock_dir" &&
    -f "$lock_dir/operation" && ! -L "$lock_dir/operation" &&
    "$(cat "$lock_dir/operation")" == "$operation_id" ]]; then
    rm -f -- "$lock_dir/operation" || cleanup_failed=1
    rmdir -- "$lock_dir" 2>/dev/null || cleanup_failed=1
  fi
  if [[ "$cleanup_failed" == 1 ]]; then
    echo "Recovery cleanup was incomplete; inspect only resources carrying this operation ID." >&2
    [[ "$status" != 0 ]] || status=1
  fi
  exit "$status"
}
trap cleanup EXIT

if ! mkdir -- "$lock_dir" 2>/dev/null; then
  echo "This recovery operation is already active or has a stale lock; inspect it manually." >&2
  exit 1
fi
lock_created=true
printf '%s\n' "$operation_id" > "$lock_dir/operation"

compose=(docker compose --env-file "$RECOVERY_ENV_FILE" -f "$RECOVERY_COMPOSE_FILE" \
  -p "$RECOVERY_PROJECT_NAME")
config_json="$temp_dir/recovery-compose.json"
if ! "${compose[@]}" config --format json > "$config_json" 2>/dev/null; then
  echo "Could not render the dedicated recovery Compose configuration." >&2
  exit 1
fi
python3 "$script_dir/restore-volume-archive.py" validate-compose "$config_json" \
  "$RECOVERY_PROJECT_NAME" "$operation_id" "$provider" "$n8n_mode" \
  "$backup_manifest_redis_image" >/dev/null

if ! docker image inspect alpine:3.20 >/dev/null 2>&1 ||
  ! docker image inspect "$RESTORE_HELPER_IMAGE" >/dev/null 2>&1 ||
  ! docker image inspect "$backup_manifest_redis_image_id" >/dev/null 2>&1; then
  echo "A required recovery image is not available locally; network pulls are disabled." >&2
  exit 1
fi
recorded_image_id="$(docker image inspect --format '{{.Id}}' "$backup_manifest_redis_image")"
[[ "$recorded_image_id" == "$backup_manifest_redis_image_id" ]] || {
  echo "Recovery Redis image ID does not match the selected backup manifest." >&2
  exit 1
}
redis_version_output="$(docker run --pull=never --rm --network none \
  --label "io.whatsapp-ip.restore.operation=$operation_id" \
  --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
  --label io.whatsapp-ip.restore.role=image-check \
  "$backup_manifest_redis_image_id" redis-server --version)"
[[ "$redis_version_output" == *"v=$backup_manifest_redis_version "* ]] || {
  echo "Redis image version does not match the backup manifest." >&2
  exit 1
}
redis_uid_gid="$(docker run --pull=never --rm --network none \
  --label "io.whatsapp-ip.restore.operation=$operation_id" \
  --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
  --label io.whatsapp-ip.restore.role=image-check \
  --entrypoint sh "$backup_manifest_redis_image_id" \
  -ec 'printf "%s:%s\n" "$(id -u redis)" "$(id -g redis)"')"
[[ "$redis_uid_gid" =~ ^[0-9]+:[0-9]+$ ]] || {
  echo "Could not identify the Redis user in the recorded image." >&2
  exit 1
}

declare -a artifact_names=()
declare -a volume_keys=()
declare -a volume_services=()
declare -a mount_targets=()
add_mapping() {
  artifact_names+=("$1")
  volume_keys+=("$2")
  volume_services+=("$3")
  mount_targets+=("$4")
}
add_mapping caddy_data.tar.gz caddy_data caddy /data
add_mapping caddy_config.tar.gz caddy_config caddy /config
if [[ "$provider" == evolution ]]; then
  add_mapping evolution_redis_data.tar.gz evolution_redis_data evolution-redis /data
fi
if [[ "$n8n_mode" == enabled ]]; then
  add_mapping n8n_data.tar.gz n8n_data n8n /home/node/.n8n
fi

declare -a all_volume_keys=(app_redis_data)
for index in "${!artifact_names[@]}"; do
  archive_path="$snapshot_root/${artifact_names[$index]}"
  [[ -f "$archive_path" && ! -L "$archive_path" ]] || {
    echo "Required volume archive is missing or not a regular file: ${artifact_names[$index]}" >&2
    exit 1
  }
  python3 "$script_dir/restore-volume-archive.py" validate "$archive_path" >/dev/null
  all_volume_keys+=("${volume_keys[$index]}")
done

assert_volume_labels() {
  local volume_name="$1" key="$2" labels
  labels="$(docker volume inspect --format \
    '{{ index .Labels "com.docker.compose.project" }}|{{ index .Labels "com.docker.compose.volume" }}|{{ index .Labels "io.whatsapp-ip.restore.operation" }}' \
    "$volume_name")"
  [[ "$labels" == "$RECOVERY_PROJECT_NAME|$key|$operation_id" ]] || {
    echo "Target volume ownership labels do not match this recovery operation: $volume_name" >&2
    return 1
  }
}
assert_empty_volume() {
  local volume_name="$1"
  local attached
  attached="$(docker ps -aq --filter "volume=$volume_name")"
  [[ -z "$attached" ]] || {
    echo "Target volume is attached to a container: $volume_name" >&2
    return 1
  }
  docker run --pull=never --rm --network none \
    --label "io.whatsapp-ip.restore.operation=$operation_id" \
    --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
    --label io.whatsapp-ip.restore.role=volume-check \
    --mount "type=volume,source=$volume_name,target=/target" \
    --entrypoint sh alpine:3.20 -ec \
    'test -z "$(find /target -mindepth 1 -print -quit)"' >/dev/null
}
declare -a target_volume_names=()
for key in "${all_volume_keys[@]}"; do
  case "$key" in
    app_redis_data) service=app-redis; target=/data ;;
    caddy_data) service=caddy; target=/data ;;
    caddy_config) service=caddy; target=/config ;;
    evolution_redis_data) service=evolution-redis; target=/data ;;
    n8n_data) service=n8n; target=/home/node/.n8n ;;
    *) echo "Refusing an unknown recovery volume mapping." >&2; exit 1 ;;
  esac
  volume_name="$(python3 "$script_dir/restore-volume-archive.py" compose-volume \
    "$config_json" "$RECOVERY_PROJECT_NAME" "$key" "$service" "$target")"
  existing="$(docker volume ls -q)"
  if grep -Fxq "$volume_name" <<< "$existing"; then
    echo "Refusing pre-existing recovery volume: $volume_name" >&2
    exit 1
  fi
  target_volume_names+=("$volume_name")
done

declare -a network_names=()
while IFS= read -r network_name; do
  [[ -n "$network_name" ]] && network_names+=("$network_name")
done < <(python3 - "$config_json" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as file:
    config = json.load(file)
for network in config["networks"].values():
    print(network["name"])
PY
)
for network_name in "${network_names[@]}"; do
  existing="$(docker network ls --format '{{.Name}}')"
  existing="$(grep -Fx "$network_name" <<< "$existing" || true)"
  [[ -z "$existing" ]] || {
    echo "Refusing pre-existing recovery network: $network_name" >&2
    exit 1
  }
done

for index in "${!all_volume_keys[@]}"; do
  key="${all_volume_keys[$index]}"
  volume_name="${target_volume_names[$index]}"
  docker volume create \
    --label "com.docker.compose.project=$RECOVERY_PROJECT_NAME" \
    --label "com.docker.compose.volume=$key" \
    --label "io.whatsapp-ip.restore.operation=$operation_id" \
    "$volume_name" >/dev/null
  assert_volume_labels "$volume_name" "$key"
  assert_empty_volume "$volume_name"
done

# Restore the archives first. Extraction creates no service containers.
for index in "${!artifact_names[@]}"; do
  volume_key="${volume_keys[$index]}"
  service="${volume_services[$index]}"
  target="${mount_targets[$index]}"
  volume_name="$(python3 "$script_dir/restore-volume-archive.py" compose-volume \
    "$config_json" "$RECOVERY_PROJECT_NAME" "$volume_key" "$service" "$target")"
  assert_volume_labels "$volume_name" "$volume_key"
  assert_empty_volume "$volume_name"
  docker run --pull=never --rm --network none --user 0:0 \
    --label "io.whatsapp-ip.restore.operation=$operation_id" \
    --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
    --label "io.whatsapp-ip.restore.role=archive-extract-$volume_key" \
    --mount "type=volume,source=$volume_name,target=/target" \
    --mount "type=bind,source=$snapshot_root/${artifact_names[$index]},target=/restore/${artifact_names[$index]},readonly" \
    --mount "type=bind,source=$script_dir/restore-volume-archive.py,target=/restore/restore.py,readonly" \
    --entrypoint python3 "$RESTORE_HELPER_IMAGE" /restore/restore.py extract \
    --artifact "${artifact_names[$index]}" --volume-key "$volume_key" \
    --service "$service" --mount-target "$target" --provider "$provider" \
    --n8n-mode "$n8n_mode" "/restore/${artifact_names[$index]}" /target >/dev/null
done

redis_volume="$(python3 "$script_dir/restore-volume-archive.py" compose-volume \
  "$config_json" "$RECOVERY_PROJECT_NAME" app_redis_data app-redis /data)"
assert_volume_labels "$redis_volume" app_redis_data
assert_empty_volume "$redis_volume"
seed_name="${RECOVERY_PROJECT_NAME}-seed"
docker run --pull=never --rm --network none --user 0:0 \
  --name "$seed_name" \
  --label "io.whatsapp-ip.restore.operation=$operation_id" \
  --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
  --label io.whatsapp-ip.restore.role=redis-seed \
  --mount "type=volume,source=$redis_volume,target=/data" \
  --mount "type=bind,source=$app_redis_rdb,target=/restore/app_redis.rdb,readonly" \
  --entrypoint sh "$backup_manifest_redis_image_id" -ec \
  'test -z "$(find /data -mindepth 1 -print -quit)"
   chown "$1:$2" /data
   chmod 0750 /data
   cp /restore/app_redis.rdb /data/dump.rdb
   chown "$1:$2" /data/dump.rdb
   chmod 0640 /data/dump.rdb' sh "${redis_uid_gid%:*}" "${redis_uid_gid#*:}" >/dev/null

redis_container_name="${RECOVERY_PROJECT_NAME}-redis-convert"
redis_container_role=redis-convert
redis_container_created=true
redis_container_id="$(docker run --pull=never -d --network none \
  --name "$redis_container_name" \
  --label "io.whatsapp-ip.restore.operation=$operation_id" \
  --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
  --label "io.whatsapp-ip.restore.role=$redis_container_role" \
  --user "$redis_uid_gid" \
  --mount "type=volume,source=$redis_volume,target=/data" \
  "$backup_manifest_redis_image_id" redis-server --dir /data --dbfilename dump.rdb \
  --appendonly no --save "" --port 6379)"
[[ "$redis_container_id" =~ ^[[:xdigit:]]{12,64}$ ]] || {
  redis_container_id=""
  echo "Docker did not return a valid Redis conversion container ID." >&2
  exit 1
}

wait_redis_ready() {
  local elapsed=0
  while (( elapsed < 60 )); do
    if docker exec "$redis_container_id" redis-cli -t 1 ping 2>/dev/null | grep -qx PONG; then
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  return 1
}
wait_redis_ready || { echo "Redis failed to load the restored RDB." >&2; exit 1; }
redis_keyspace() {
  local info
  if ! info="$(docker exec "$redis_container_id" redis-cli --raw INFO keyspace | tr -d '\r')"; then
    echo "Could not query recovered Redis keyspace counts." >&2
    return 1
  fi
  grep -qx '# Keyspace' <<< "$info" || {
    echo "Redis returned malformed keyspace verification output." >&2
    return 1
  }
  if grep -Eq '^db[0-9]+:keys=[0-9]+' <<< "$info"; then printf '%s\n' "$info"; else printf 'empty\n'; fi
}
redis_keyspace_before="$(redis_keyspace)"
docker exec "$redis_container_id" redis-cli CONFIG SET appendonly yes >/dev/null
appendonly_ready=false
for ((elapsed = 0; elapsed < 120; elapsed++)); do
  persistence_info="$(docker exec "$redis_container_id" redis-cli --raw INFO persistence | tr -d '\r')"
  if grep -qx 'aof_enabled:1' <<< "$persistence_info" &&
    grep -qx 'aof_rewrite_in_progress:0' <<< "$persistence_info" &&
    grep -qx 'aof_last_bgrewrite_status:ok' <<< "$persistence_info" &&
    grep -qx 'aof_last_write_status:ok' <<< "$persistence_info" &&
    grep -Eq '^aof_current_size:[1-9][0-9]*$' <<< "$persistence_info" &&
    docker exec "$redis_container_id" sh -ec \
      'test -s /data/appendonlydir/appendonly.aof.manifest &&
       find /data/appendonlydir -maxdepth 1 -type f -name "appendonly.aof.*.base.rdb" -size +0c | grep -q . &&
       find /data/appendonlydir -maxdepth 1 -type f -name "appendonly.aof.*.incr.aof" | grep -q .' \
      >/dev/null 2>&1; then
    appendonly_ready=true
    break
  fi
  sleep 1
done
[[ "$appendonly_ready" == true ]] || {
  echo "Redis did not generate a complete multipart AOF." >&2
  exit 1
}
redis_keyspace_after="$(redis_keyspace)"
[[ "$redis_keyspace_before" == "$redis_keyspace_after" ]] || {
  echo "Redis keyspace changed during the RDB-to-AOF conversion." >&2
  exit 1
}
ownership="$(docker exec "$redis_container_id" sh -ec \
  'test -d /data/appendonlydir &&
   stat -c "%u:%g" /data /data/dump.rdb /data/appendonlydir &&
   find /data/appendonlydir -maxdepth 1 -type f -exec stat -c "%u:%g" {} \;')"
if grep -vFx "$redis_uid_gid" <<< "$ownership"; then
  echo "Redis persistence files have unexpected ownership." >&2
  exit 1
fi
docker stop --time 30 "$redis_container_id" >/dev/null
[[ "$(docker inspect --format '{{.State.Running}}' "$redis_container_id")" == false &&
  "$(docker inspect --format '{{.State.ExitCode}}' "$redis_container_id")" == 0 ]] || {
  echo "Redis conversion did not stop cleanly." >&2
  exit 1
}
docker rm "$redis_container_id" >/dev/null
redis_container_created=false
redis_container_id=""

# Only the explicitly validated app-redis recovery service is started here.
redis_container_name="${RECOVERY_PROJECT_NAME}-app-redis-1"
redis_container_role=compose-app-redis
redis_container_created=true
if ! "${compose[@]}" up -d --no-deps --pull never app-redis >/dev/null; then
  echo "The isolated recovery app-redis service failed to start." >&2
  exit 1
fi
for network_name in "${network_names[@]}"; do
  network_identity="$(docker network inspect --format \
    '{{.Name}}|{{.Internal}}|{{ index .Labels "com.docker.compose.project" }}|{{ index .Labels "io.whatsapp-ip.restore.operation" }}' \
    "$network_name")"
  [[ "$network_identity" == "$network_name|true|$RECOVERY_PROJECT_NAME|$operation_id" ]] || {
    echo "Recovery network identity or internal isolation check failed." >&2
    exit 1
  }
done
redis_container_id="$("${compose[@]}" ps -q app-redis)"
[[ "$redis_container_id" =~ ^[[:xdigit:]]{12,64}$ ]] || {
  redis_container_id=""
  echo "Could not identify the recovery Compose Redis container." >&2
  exit 1
}
assert_volume_labels "$redis_volume" app_redis_data
identity="$(docker inspect --format \
  '{{.Name}}|{{ index .Config.Labels "io.whatsapp-ip.restore.operation" }}|{{ index .Config.Labels "io.whatsapp-ip.restore.project" }}|{{ index .Config.Labels "io.whatsapp-ip.restore.role" }}|{{ index .Config.Labels "com.docker.compose.project" }}|{{ index .Config.Labels "com.docker.compose.service" }}' \
  "$redis_container_id")"
[[ "$identity" == "/$redis_container_name|$operation_id|$RECOVERY_PROJECT_NAME|compose-app-redis|$RECOVERY_PROJECT_NAME|app-redis" ]] || {
  echo "Recovery Compose Redis container identity does not match this operation." >&2
  exit 1
}
redis_mounts="$(docker inspect --format \
  '{{range .Mounts}}{{.Name}}|{{.Destination}}{{"\n"}}{{end}}' "$redis_container_id")"
[[ "$redis_mounts" == "$redis_volume|/data" ]] || {
  echo "Recovery Compose Redis is not mounted on the verified app Redis volume." >&2
  exit 1
}
redis_image_id="$(docker inspect --format '{{.Image}}' "$redis_container_id")"
[[ "$redis_image_id" == "$backup_manifest_redis_image_id" ]] || {
  echo "Recovery Compose Redis container is not using the verified image ID." >&2
  exit 1
}
wait_redis_ready || { echo "AOF-enabled Compose Redis failed to load recovered data." >&2; exit 1; }
compose_keyspace="$(docker exec "$redis_container_id" redis-cli --raw INFO keyspace | tr -d '\r')"
compose_persistence="$(docker exec "$redis_container_id" redis-cli --raw INFO persistence | tr -d '\r')"
[[ "$compose_keyspace" == "$redis_keyspace_after" ]] &&
  grep -qx 'aof_enabled:1' <<< "$compose_persistence" || {
  echo "AOF-enabled recovery Compose Redis did not preserve the recovered keyspace." >&2
  exit 1
}
docker stop --time 30 "$redis_container_id" >/dev/null
[[ "$(docker inspect --format '{{.State.Running}}' "$redis_container_id")" == false &&
  "$(docker inspect --format '{{.State.ExitCode}}' "$redis_container_id")" == 0 ]] || {
  echo "Recovery Compose Redis did not stop cleanly." >&2
  exit 1
}
docker rm "$redis_container_id" >/dev/null
redis_container_created=false
redis_container_id=""

echo "Manifest-selected archives and app Redis were restored and verified in the isolated recovery project. No application consumers were started."
