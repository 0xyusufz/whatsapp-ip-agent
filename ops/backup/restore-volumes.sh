#!/usr/bin/env bash
set -Eeuo pipefail

umask 077
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$script_dir/backup-manifest.sh"

if [[ "$#" != 1 ]]; then
  echo "Usage: restore-volumes.sh <restic-snapshot-id-or-prefix>" >&2
  exit 2
fi
: "${BACKUP_ENV_FILE:=/etc/whatsapp-ip-agent/backup.env}"
[[ -r "$BACKUP_ENV_FILE" ]] || {
  echo "Backup environment file is not readable." >&2
  exit 1
}
set -a
# shellcheck disable=SC1090
source "$BACKUP_ENV_FILE"
set +a
: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is required}"
: "${RESTIC_PASSWORD_FILE:?RESTIC_PASSWORD_FILE is required}"
: "${CONFIRM_VOLUME_RESTORE:?Set CONFIRM_VOLUME_RESTORE=yes after reviewing the isolated recovery project.}"
[[ "$CONFIRM_VOLUME_RESTORE" == yes ]] || {
  echo "Explicit confirmation is required." >&2
  exit 1
}
: "${CONFIRM_DOCKER_VOLUME_CAPACITY:?Set CONFIRM_DOCKER_VOLUME_CAPACITY=yes after independently verifying Docker storage capacity.}"
[[ "$CONFIRM_DOCKER_VOLUME_CAPACITY" == yes ]] || {
  echo "Docker volume capacity attestation must be exactly yes." >&2
  exit 1
}
echo "Docker volume storage capacity must be independently verified by the operator; this confirmation is an attestation, not an automated capacity measurement."
: "${RECOVERY_COMPOSE_FILE:?Set RECOVERY_COMPOSE_FILE to a dedicated recovery-only Compose file.}"
: "${RECOVERY_ENV_FILE:?Set RECOVERY_ENV_FILE to a recovery-only, credential-free env file.}"
: "${RECOVERY_PROJECT_NAME:?Set RECOVERY_PROJECT_NAME to a unique whatsapp-ip-recovery-<24 hex> name.}"

[[ -f "$RECOVERY_COMPOSE_FILE" && ! -L "$RECOVERY_COMPOSE_FILE" ]] || {
  echo "Recovery Compose file must be a regular, non-symlink file." >&2
  exit 1
}
[[ -f "$RECOVERY_ENV_FILE" && ! -L "$RECOVERY_ENV_FILE" ]] || {
  echo "Recovery env file must be a regular, non-symlink file." >&2
  exit 1
}
snapshot_selection="$1"
if [[ ! "$snapshot_selection" =~ ^[[:xdigit:]]{8,64}$ ]]; then
  echo "Snapshot selection must be an 8- to 64-character hexadecimal ID or prefix." >&2
  exit 1
fi
command -v python3 >/dev/null 2>&1 && command -v docker >/dev/null 2>&1 &&
  command -v openssl >/dev/null 2>&1 || {
  echo "Python 3, Docker Compose, Docker, and OpenSSL are required." >&2
  exit 1
}
restic_bin="${BACKUP_RESTIC_BIN:-restic}"
command -v "$restic_bin" >/dev/null 2>&1 || {
  echo "Restic is required." >&2
  exit 1
}
export RESTIC_REPOSITORY RESTIC_PASSWORD_FILE

if [[ "$RECOVERY_PROJECT_NAME" == whatsapp-ip-agent-prod ||
  ! "$RECOVERY_PROJECT_NAME" =~ ^whatsapp-ip-recovery-[0-9a-f]{24}$ ]]; then
  echo "Refusing production or non-unique recovery Compose project name." >&2
  exit 1
fi
RESTORE_HELPER_IMAGE="${RESTORE_HELPER_IMAGE:-}"
RESTORE_ALPINE_IMAGE="${RESTORE_ALPINE_IMAGE:-}"
RESTORE_HELPER_PLATFORM="${RESTORE_HELPER_PLATFORM:-}"
[[ "$RESTORE_HELPER_IMAGE" =~ ^python:3\.12-alpine@sha256:[0-9a-f]{64}$ &&
  "$RESTORE_ALPINE_IMAGE" =~ ^alpine:3\.24@sha256:[0-9a-f]{64}$ &&
  "$RESTORE_HELPER_PLATFORM" =~ ^[a-z0-9]+/[a-z0-9_]+$ ]] || {
  echo "Approved digest-qualified Python and Alpine images and recovery platform are required." >&2
  exit 1
}

operation_id="${RECOVERY_PROJECT_NAME##*-}"

temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-volume-restore.XXXXXX")"
temp_dir="$(cd -P -- "$temp_dir" && pwd -P)"
lock_dir="${TMPDIR:-/tmp}/whatsapp-ip-volume-restore-${operation_id}.lock"
lock_created=false
redis_container_id=""
redis_container_name=""
redis_container_role=""
redis_container_created=false
helper_invocation_count=0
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

run_verified_helper() {
  local image_id="$1" role="$2" name="$3"
  shift 3
  local -a docker_options=() container_command=()
  local parsing_command=false argument cidfile container_id run_status identity
  local actual_image actual_name actual_operation actual_project actual_role
  while (($#)); do
    argument="$1"
    shift
    if [[ "$argument" == -- ]]; then
      parsing_command=true
      break
    fi
    docker_options+=("$argument")
  done
  [[ "$parsing_command" == true ]] || {
    echo "Recovery helper command was not specified." >&2
    return 1
  }
  container_command=("$@")
  [[ "$name" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || {
    echo "Recovery helper container name is invalid." >&2
    return 1
  }
  helper_invocation_count=$((helper_invocation_count + 1))
  cidfile="$temp_dir/$name-$helper_invocation_count.cid"
  if docker run --pull=never --cidfile "$cidfile" --name "$name" \
    --network none "${docker_options[@]}" "$image_id" "${container_command[@]}" >/dev/null; then
    run_status=0
  else
    run_status=$?
  fi
  [[ -f "$cidfile" && ! -L "$cidfile" ]] || {
    echo "Docker did not record the recovery helper container identity." >&2
    return 1
  }
  container_id="$(cat "$cidfile")"
  [[ "$container_id" =~ ^[[:xdigit:]]{12,64}$ ]] || {
    echo "Docker returned an invalid recovery helper container ID." >&2
    return 1
  }
  identity="$(docker inspect --format \
    '{{.Image}}|{{.Name}}|{{ index .Config.Labels "io.whatsapp-ip.restore.operation" }}|{{ index .Config.Labels "io.whatsapp-ip.restore.project" }}|{{ index .Config.Labels "io.whatsapp-ip.restore.role" }}' \
    "$container_id")" || {
    echo "Could not verify the recovery helper container image identity." >&2
    return 1
  }
  IFS='|' read -r actual_image actual_name actual_operation actual_project actual_role \
    <<< "$identity"
  if [[ "$actual_name" != "/$name" || "$actual_operation" != "$operation_id" ||
    "$actual_project" != "$RECOVERY_PROJECT_NAME" || "$actual_role" != "$role" ]]; then
    echo "Recovery helper container ownership does not match this operation." >&2
    return 1
  fi
  if [[ "$actual_image" != "$image_id" ]]; then
    echo "Recovery helper container image does not match the verified image ID." >&2
    docker rm "$container_id" >/dev/null || {
      echo "Could not remove the mismatched recovery helper container." >&2
      return 1
    }
    return 1
  fi
  docker rm "$container_id" >/dev/null || {
    echo "Could not remove the verified recovery helper container." >&2
    return 1
  }
  [[ "$run_status" == 0 ]] || {
    echo "Recovery helper container execution failed." >&2
    return "$run_status"
  }
}

if ! mkdir -- "$lock_dir" 2>/dev/null; then
  echo "This recovery operation is already active or has a stale lock; inspect it manually." >&2
  exit 1
fi
lock_created=true
printf '%s\n' "$operation_id" > "$lock_dir/operation"

restic_snapshots_json="$temp_dir/restic-snapshots.json"
if ! "$restic_bin" snapshots --json --tag whatsapp-ip-agent > "$restic_snapshots_json"; then
  echo "Could not list Restic snapshots for the backup repository." >&2
  exit 1
fi
full_snapshot_id="$(python3 - "$snapshot_selection" "$restic_snapshots_json" <<'PY'
import json
import re
import sys

selection, path = sys.argv[1:]
selection = selection.lower()
try:
    with open(path, encoding="utf-8") as file:
        snapshots = json.load(file)
except (OSError, json.JSONDecodeError):
    raise SystemExit("Restic returned invalid snapshot metadata.")
if not isinstance(snapshots, list):
    raise SystemExit("Restic returned an invalid snapshot list.")
matches = {
    item["id"].lower()
    for item in snapshots
    if isinstance(item, dict)
    and isinstance(item.get("id"), str)
    and re.fullmatch(r"[0-9a-fA-F]{64}", item["id"])
    and item["id"].lower().startswith(selection)
}
if len(matches) != 1:
    if matches:
        raise SystemExit("Snapshot selection is ambiguous; use a longer ID prefix.")
    raise SystemExit("Snapshot selection did not match a tagged Restic snapshot.")
print(matches.pop())
PY
)" || exit 1

snapshot_restore_dir="$temp_dir/restored-snapshot"
mkdir -- "$snapshot_restore_dir"
if ! "$restic_bin" restore "$full_snapshot_id" --target "$snapshot_restore_dir"; then
  echo "Could not restore the explicitly selected Restic snapshot." >&2
  exit 1
fi
manifest_count=0
snapshot_manifest=""
while IFS= read -r candidate; do
  manifest_count=$((manifest_count + 1))
  snapshot_manifest="$candidate"
done < <(find "$snapshot_restore_dir" -type f -name manifest.txt -print)
if [[ "$manifest_count" != 1 || -L "$snapshot_manifest" ]]; then
  echo "Selected snapshot must contain exactly one regular manifest.txt." >&2
  exit 1
fi
snapshot_root="$(dirname -- "$snapshot_manifest")"

artifact_staging_dir="$temp_dir/verified-artifacts"
mkdir -- "$artifact_staging_dir"
chmod 700 "$artifact_staging_dir"
[[ -f "$snapshot_manifest" && ! -L "$snapshot_manifest" ]] || {
  echo "Snapshot manifest must be a regular, non-symlink file." >&2
  exit 1
}
load_backup_manifest "$snapshot_manifest"
provider="$backup_manifest_provider"
n8n_mode="$backup_manifest_n8n_mode"
if [[ "$backup_manifest_version" != 3 ]]; then
  echo "Named-volume recovery requires a version 3 manifest with archive integrity metadata." >&2
  exit 1
fi
require_backup_artifacts "$snapshot_root" verification "$n8n_mode" "$provider"
APP_REDIS_IMAGE="${APP_REDIS_IMAGE:-$backup_manifest_redis_image}"
[[ "$APP_REDIS_IMAGE" == "$backup_manifest_redis_image" ]] || {
  echo "Restore helper or Redis image does not match the supported recovery images." >&2
  exit 1
}

source_file_size=""
source_file_sha256=""
inspect_copy_source() {
  local source="$1" actual_sha
  [[ -f "$source" && ! -L "$source" ]] || {
    echo "Staging source is missing or not a regular file." >&2
    return 1
  }
  source_file_size="$(wc -c < "$source" | tr -d '[:space:]')"
  [[ "$source_file_size" =~ ^(0|[1-9][0-9]*)$ ]] || {
    echo "Could not read a valid staging source size." >&2
    return 1
  }
  actual_sha="$(openssl dgst -sha256 "$source" 2>/dev/null)"
  source_file_sha256="${actual_sha##*= }"
  source_file_sha256="$(printf '%s' "$source_file_sha256" | tr '[:upper:]' '[:lower:]')"
  [[ "$source_file_sha256" =~ ^[0-9a-f]{64}$ ]] || {
    echo "Could not read a valid staging source SHA-256." >&2
    return 1
  }
}

verify_source_artifact() {
  local filename="$1" expected_size="$2" expected_sha="$3"
  inspect_copy_source "$snapshot_root/$filename" || return 1
  expected_sha="$(printf '%s' "$expected_sha" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$expected_size" =~ ^(0|[1-9][0-9]*)$ ||
    "$source_file_size" != "$expected_size" ||
    "$source_file_sha256" != "$expected_sha" ]]; then
    echo "Snapshot artifact size or checksum does not match the manifest: $filename" >&2
    return 1
  fi
}

stage_verified_artifact() {
  local filename="$1" expected_size="$2" expected_sha="$3"
  local source="$snapshot_root/$filename" destination="$artifact_staging_dir/$filename"
  local actual_size actual_sha
  verify_source_artifact "$filename" "$expected_size" "$expected_sha" || return 1
  cp -P "$source" "$destination"
  [[ -f "$destination" && ! -L "$destination" ]] || {
    echo "Staged artifact is not a regular file: $filename" >&2
    return 1
  }
  chmod 600 "$destination"
  actual_size="$(wc -c < "$destination" | tr -d '[:space:]')"
  actual_sha="$(openssl dgst -sha256 "$destination" 2>/dev/null)"
  actual_sha="${actual_sha##*= }"
  actual_sha="$(printf '%s' "$actual_sha" | tr '[:upper:]' '[:lower:]')"
  expected_sha="$(printf '%s' "$expected_sha" | tr '[:upper:]' '[:lower:]')"
  if [[ "$actual_size" != "$expected_size" || "$actual_sha" != "$expected_sha" ]]; then
    echo "Snapshot artifact size or checksum does not match the manifest: $filename" >&2
    return 1
  fi
}

app_redis_rdb="$artifact_staging_dir/$backup_manifest_redis_artifact"
staging_dir="$artifact_staging_dir"
staged_compose_file="$staging_dir/recovery-compose.yml"
staged_env_file="$staging_dir/recovery.env"

verify_recovery_images() {
daemon_platform="$(docker info --format '{{.OSType}}/{{.Architecture}}')" || {
  echo "Could not identify the Docker daemon platform." >&2
  exit 1
}
normalize_platform_architecture() {
  case "$1" in
    amd64) printf 'amd64\n' ;;
    aarch64) printf 'arm64\n' ;;
    x86_64) printf 'amd64\n' ;;
    arm64) printf 'arm64\n' ;;
    *) return 1 ;;
  esac
}
normalize_platform() {
  local platform="$1" os architecture normalized_architecture
  [[ "$platform" == */* && "$platform" != */*/* ]] || return 1
  os="${platform%%/*}"
  architecture="${platform#*/}"
  [[ "$os" == linux ]] || return 1
  normalized_architecture="$(normalize_platform_architecture "$architecture")" || return 1
  printf '%s/%s\n' "$os" "$normalized_architecture"
}
daemon_platform_normalized="$(normalize_platform "$daemon_platform")" || {
  echo "Docker daemon platform is unsupported or could not be normalized." >&2
  exit 1
}
configured_platform_normalized="$(normalize_platform "$RESTORE_HELPER_PLATFORM")" || {
  echo "Configured recovery platform is unsupported or could not be normalized." >&2
  exit 1
}
[[ "$daemon_platform_normalized" == "$configured_platform_normalized" ]] || {
  echo "Docker daemon platform does not match the approved recovery platform." >&2
  exit 1
}

inspect_approved_helper_image() {
  local reference="$1" kind="$2" inspection image_id
  inspection="$(docker image inspect --format '{{json .}}' "$reference")" || {
    echo "Approved recovery helper image is not available locally." >&2
    return 1
  }
  image_id="$(python3 - "$reference" "$kind" "$RESTORE_HELPER_PLATFORM" "$inspection" <<'PY'
import json
import re
import sys

reference, kind, expected_platform, metadata = sys.argv[1:]
match = {
    "python": re.fullmatch(r"python:3\.12-alpine@sha256:([0-9a-f]{64})", reference),
    "alpine": re.fullmatch(r"alpine:3\.24@sha256:([0-9a-f]{64})", reference),
}[kind]
if match is None:
    raise SystemExit("Recovery helper reference is not an approved digest-qualified image.")
try:
    image = json.loads(metadata)
except (json.JSONDecodeError, TypeError):
    raise SystemExit("Could not read local recovery helper image metadata.")
image_id = image.get("Id")
repo_digests = image.get("RepoDigests")
expected_repo = "python" if kind == "python" else "alpine"
expected_digest = "sha256:" + match.group(1)
if not isinstance(image_id, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", image_id):
    raise SystemExit("Local recovery helper image ID is invalid.")
if not isinstance(repo_digests, list) or not any(
    isinstance(item, str)
    and len(item.rsplit("@", 1)) == 2
    and item.rsplit("@", 1)[0].rsplit("/", 1)[-1] == expected_repo
    and item.rsplit("@", 1)[1] == expected_digest
    for item in repo_digests
):
    raise SystemExit("Local recovery helper RepoDigest does not match the approved reference.")
image_os = image.get("Os")
image_architecture = image.get("Architecture")
if image_os != "linux" or not isinstance(image_architecture, str):
    raise SystemExit("Local recovery helper image OS or architecture is unsupported.")
aliases = {
    "aarch64": "arm64",
    "x86_64": "amd64",
}
if not re.fullmatch(r"[a-z0-9_]+", image_architecture):
    raise SystemExit("Local recovery helper image architecture is invalid.")
image_architecture = aliases.get(image_architecture, image_architecture)
expected_os, expected_architecture = expected_platform.split("/", 1)
expected_architecture = aliases.get(expected_architecture, expected_architecture)
if (
    image_os != expected_os
    or image_architecture != expected_architecture
):
    raise SystemExit("Local recovery helper image platform does not match the approved platform.")
print(image_id)
PY
)" || return 1
  printf '%s\n' "$image_id"
}

RESTORE_HELPER_IMAGE_ID="$(inspect_approved_helper_image "$RESTORE_HELPER_IMAGE" python)" || exit 1
RESTORE_ALPINE_IMAGE_ID="$(inspect_approved_helper_image "$RESTORE_ALPINE_IMAGE" alpine)" || exit 1
run_verified_helper "$RESTORE_HELPER_IMAGE_ID" helper-preflight-python \
  "${operation_id}-helper-preflight-python" \
  --label "io.whatsapp-ip.restore.operation=$operation_id" \
  --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
  --label io.whatsapp-ip.restore.role=helper-preflight-python \
  --entrypoint python3 -- -c pass || exit 1
run_verified_helper "$RESTORE_ALPINE_IMAGE_ID" helper-preflight-alpine \
  "${operation_id}-helper-preflight-alpine" \
  --label "io.whatsapp-ip.restore.operation=$operation_id" \
  --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
  --label io.whatsapp-ip.restore.role=helper-preflight-alpine \
  --entrypoint sh -- -ec : || exit 1
if ! docker image inspect "$backup_manifest_redis_image_id" >/dev/null 2>&1; then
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
declare -a preflight_copy_sources=()
declare -a preflight_copy_sizes=()
verify_source_artifact "$backup_manifest_redis_artifact" \
  "$backup_manifest_redis_size_bytes" "$backup_manifest_redis_sha256"
preflight_copy_sources+=("$snapshot_root/$backup_manifest_redis_artifact")
preflight_copy_sizes+=("$source_file_size")
inspect_copy_source "$RECOVERY_COMPOSE_FILE"
recovery_compose_size="$source_file_size"
recovery_compose_sha256="$source_file_sha256"
preflight_copy_sources+=("$RECOVERY_COMPOSE_FILE")
preflight_copy_sizes+=("$recovery_compose_size")
inspect_copy_source "$RECOVERY_ENV_FILE"
recovery_env_size="$source_file_size"
recovery_env_sha256="$source_file_sha256"
preflight_copy_sources+=("$RECOVERY_ENV_FILE")
preflight_copy_sizes+=("$recovery_env_size")
for index in "${!artifact_names[@]}"; do
  case "${artifact_names[$index]}" in
    caddy_data.tar.gz)
      expected_size="$backup_manifest_caddy_data_size_bytes"
      expected_sha="$backup_manifest_caddy_data_sha256"
      ;;
    caddy_config.tar.gz)
      expected_size="$backup_manifest_caddy_config_size_bytes"
      expected_sha="$backup_manifest_caddy_config_sha256"
      ;;
    evolution_redis_data.tar.gz)
      expected_size="$backup_manifest_evolution_redis_data_size_bytes"
      expected_sha="$backup_manifest_evolution_redis_data_sha256"
      ;;
    n8n_data.tar.gz)
      expected_size="$backup_manifest_n8n_data_size_bytes"
      expected_sha="$backup_manifest_n8n_data_sha256"
      ;;
    *) echo "Refusing an unknown volume archive mapping." >&2; exit 1 ;;
  esac
  verify_source_artifact "${artifact_names[$index]}" "$expected_size" "$expected_sha"
  preflight_copy_sources+=("$snapshot_root/${artifact_names[$index]}")
  preflight_copy_sizes+=("$source_file_size")
  logical_size="$(python3 "$script_dir/restore-volume-archive.py" logical-size \
    "$snapshot_root/${artifact_names[$index]}")" || {
    echo "Could not estimate logical archive size for ${volume_keys[$index]}." >&2
    exit 1
  }
  [[ "$logical_size" =~ ^(0|[1-9][0-9]*)$ ]] || {
    echo "Archive logical-size estimate is invalid for ${volume_keys[$index]}." >&2
    exit 1
  }
  printf 'Logical regular-file size estimate for %s: %s bytes.\n' \
    "${volume_keys[$index]}" "$logical_size"
  all_volume_keys+=("${volume_keys[$index]}")
done

capacity_args=(capacity-check --destination "$artifact_staging_dir")
for index in "${!preflight_copy_sources[@]}"; do
  capacity_args+=(--copy "${preflight_copy_sources[$index]}" "${preflight_copy_sizes[$index]}")
done
if ! capacity_report="$(python3 "$script_dir/restore-volume-archive.py" \
  "${capacity_args[@]}")"; then
  echo "Temporary staging capacity preflight failed; no staging copies or recovery volumes were created." >&2
  exit 1
fi
[[ "$capacity_report" =~ ^(0|[1-9][0-9]*)\ (0|[1-9][0-9]*)$ ]] || {
  echo "Temporary staging capacity preflight returned invalid measurements." >&2
  exit 1
}
required_staging_bytes="${BASH_REMATCH[1]}"
available_staging_bytes="${BASH_REMATCH[2]}"
echo "Temporary staging capacity preflight passed: $required_staging_bytes additional bytes required; $available_staging_bytes available."

stage_verified_artifact "$backup_manifest_redis_artifact" \
  "$backup_manifest_redis_size_bytes" "$backup_manifest_redis_sha256"
for index in "${!artifact_names[@]}"; do
  case "${artifact_names[$index]}" in
    caddy_data.tar.gz)
      expected_size="$backup_manifest_caddy_data_size_bytes"
      expected_sha="$backup_manifest_caddy_data_sha256"
      ;;
    caddy_config.tar.gz)
      expected_size="$backup_manifest_caddy_config_size_bytes"
      expected_sha="$backup_manifest_caddy_config_sha256"
      ;;
    evolution_redis_data.tar.gz)
      expected_size="$backup_manifest_evolution_redis_data_size_bytes"
      expected_sha="$backup_manifest_evolution_redis_data_sha256"
      ;;
    n8n_data.tar.gz)
      expected_size="$backup_manifest_n8n_data_size_bytes"
      expected_sha="$backup_manifest_n8n_data_sha256"
      ;;
    *) echo "Refusing an unknown volume archive mapping." >&2; exit 1 ;;
  esac
  stage_verified_artifact "${artifact_names[$index]}" "$expected_size" "$expected_sha"
done
stage_local_file() {
  local source="$1" destination="$2" expected_size="$3" expected_sha="$4"
  local actual_size actual_sha
  cp -P "$source" "$destination"
  [[ -f "$destination" && ! -L "$destination" ]] || {
    echo "Staged recovery input is not a regular file." >&2
    return 1
  }
  chmod 600 "$destination"
  actual_size="$(wc -c < "$destination" | tr -d '[:space:]')"
  actual_sha="$(openssl dgst -sha256 "$destination" 2>/dev/null)"
  actual_sha="${actual_sha##*= }"
  actual_sha="$(printf '%s' "$actual_sha" | tr '[:upper:]' '[:lower:]')"
  if [[ "$actual_size" != "$expected_size" || "$actual_sha" != "$expected_sha" ]]; then
    echo "Recovery input changed while it was being staged." >&2
    return 1
  fi
}
stage_local_file "$RECOVERY_COMPOSE_FILE" "$staged_compose_file" \
  "$recovery_compose_size" "$recovery_compose_sha256"
stage_local_file "$RECOVERY_ENV_FILE" "$staged_env_file" \
  "$recovery_env_size" "$recovery_env_sha256"
python3 - "$staging_dir" "$staged_compose_file" "$staged_env_file" <<'PY'
import os
import stat
import sys

directory, *files = sys.argv[1:]
if stat.S_IMODE(os.stat(directory, follow_symlinks=False).st_mode) != 0o700:
    raise SystemExit("Recovery input staging directory permissions are not restrictive.")
if any(stat.S_IMODE(os.stat(path, follow_symlinks=False).st_mode) != 0o600 for path in files):
    raise SystemExit("Recovery input staging file permissions are not restrictive.")
PY

compose=(docker compose --env-file "$staged_env_file" -f "$staged_compose_file" \
  -p "$RECOVERY_PROJECT_NAME")
config_json="$temp_dir/recovery-compose.json"
if ! "${compose[@]}" config --format json > "$config_json" 2>/dev/null; then
  echo "Could not render the dedicated recovery Compose configuration." >&2
  exit 1
fi
python3 "$script_dir/restore-volume-archive.py" validate-compose "$config_json" \
  "$RECOVERY_PROJECT_NAME" "$operation_id" "$provider" "$n8n_mode" \
  "$backup_manifest_redis_image" >/dev/null
verify_recovery_images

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
  local volume_name="$1" helper_name
  local attached
  attached="$(docker ps -aq --filter "volume=$volume_name")"
  [[ -z "$attached" ]] || {
    echo "Target volume is attached to a container: $volume_name" >&2
    return 1
  }
  helper_name="${operation_id}-volume-check-${volume_name##*_}"
  run_verified_helper "$RESTORE_ALPINE_IMAGE_ID" volume-check "$helper_name" \
    --label "io.whatsapp-ip.restore.operation=$operation_id" \
    --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
    --label io.whatsapp-ip.restore.role=volume-check \
    --mount "type=volume,source=$volume_name,target=/target" \
    --entrypoint sh -- -ec \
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
  run_verified_helper "$RESTORE_HELPER_IMAGE_ID" "archive-extract-$volume_key" \
    "${operation_id}-archive-extract-$volume_key" \
    --user 0:0 \
    --label "io.whatsapp-ip.restore.operation=$operation_id" \
    --label "io.whatsapp-ip.restore.project=$RECOVERY_PROJECT_NAME" \
    --label "io.whatsapp-ip.restore.role=archive-extract-$volume_key" \
    --mount "type=volume,source=$volume_name,target=/target" \
    --mount "type=bind,source=$artifact_staging_dir/${artifact_names[$index]},target=/restore/${artifact_names[$index]},readonly" \
    --mount "type=bind,source=$script_dir/restore-volume-archive.py,target=/restore/restore.py,readonly" \
    --entrypoint python3 -- /restore/restore.py extract \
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
redis_before_records="$temp_dir/redis-before.records"
python3 "$script_dir/redis-logical-digest.py" capture \
  --container "$redis_container_id" --output "$redis_before_records"
redis_keyspace() {
  local info line header_seen=false
  local database database_seen='|'
  if ! info="$(docker exec "$redis_container_id" redis-cli --raw INFO keyspace | tr -d '\r')"; then
    echo "Could not query recovered Redis keyspace counts." >&2
    return 1
  fi
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    if [[ "$header_seen" == false && "$line" == '# Keyspace' ]]; then
      header_seen=true
      continue
    fi
    if [[ "$line" =~ ^db(0|[1-9][0-9]*):keys=(0|[1-9][0-9]*),expires=(0|[1-9][0-9]*),avg_ttl=(0|[1-9][0-9]*)$ ]]; then
      database="${BASH_REMATCH[1]}"
      [[ "$database_seen" != *"|$database|"* ]] || {
        echo "Redis returned duplicate database keyspace information." >&2
        return 1
      }
      database_seen+="$database|"
      continue
    fi
    echo "Redis returned malformed keyspace verification output." >&2
    return 1
  done <<< "$info"
  [[ "$header_seen" == true ]] || {
    echo "Redis returned malformed keyspace verification output." >&2
    return 1
  }
}
redis_keyspace >/dev/null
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
redis_keyspace >/dev/null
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
redis_after_records="$temp_dir/redis-after.records"
python3 "$script_dir/redis-logical-digest.py" capture \
  --container "$redis_container_id" --output "$redis_after_records"
python3 "$script_dir/redis-logical-digest.py" compare \
  --before "$redis_before_records" --after "$redis_after_records"
redis_keyspace >/dev/null
compose_persistence="$(docker exec "$redis_container_id" redis-cli --raw INFO persistence | tr -d '\r')"
grep -qx 'aof_enabled:1' <<< "$compose_persistence" || {
  echo "AOF-enabled recovery Compose Redis did not report AOF enabled." >&2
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
