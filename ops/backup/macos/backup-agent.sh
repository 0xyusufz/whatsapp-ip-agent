#!/bin/bash
set -Eeuo pipefail
set +x
umask 077

readonly STALE_AFTER_HOURS_DEFAULT=30
readonly LOG_MAX_BYTES_DEFAULT=1048576
readonly LOG_ROTATIONS_DEFAULT=5
readonly ALERT_CONFIG_DEFAULT="${HOME:?HOME is required}/.config/whatsapp-ip-agent/backup-alert.env"
readonly ALERT_RECIPIENT_DEFAULT="yusuffatah16@gmail.com"

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd -- "$script_dir/../../.." && pwd -P)"
backup_script="$repo_root/ops/backup/backup.sh"
state_dir="${HOME:?HOME is required}/Library/Application Support/WhatsApp IP Agent Backup/state"
log_dir="${HOME:?HOME is required}/Library/Logs/WhatsApp IP Agent Backup"
log_file=""
lock_dir=""
run_started=false
run_finished=false

usage() {
  printf 'Usage: %s run --config PATH [--state-dir PATH] [--log-dir PATH]\n' "$0"
  printf '       %s check [--state-dir PATH] [--log-dir PATH] [--stale-after-hours N]\n' "$0"
}

fail() {
  printf 'backup-agent: %s\n' "$1" >&2
  exit "${2:-1}"
}

require_absolute_path() {
  [[ "$2" == /* ]] || fail "$1 must be an absolute path."
}

ensure_private_dir() {
  local directory="$1"
  local mode owner

  mkdir -p -m 700 "$directory" || fail "Could not create a private state or log directory."
  [[ -d "$directory" && ! -L "$directory" ]] || fail "State and log paths must be real directories."
  mode="$(stat -f '%Lp' "$directory")"
  owner="$(stat -f '%u' "$directory")"
  (( (8#$mode & 077) == 0 )) || fail "State and log directories must not be accessible by group or other users."
  [[ "$owner" == "$(id -u)" ]] || fail "State and log directories must be owned by the current user."
}

ensure_private_file() {
  local file="$1"
  local mode owner

  [[ -f "$file" && ! -L "$file" && -r "$file" ]] || fail "A required configuration or password file is missing, unreadable, or not a regular file."
  mode="$(stat -f '%Lp' "$file")"
  owner="$(stat -f '%u' "$file")"
  (( (8#$mode & 077) == 0 )) || fail "Configuration and password files must not be accessible by group or other users."
  [[ "$owner" == "$(id -u)" ]] || fail "Configuration and password files must be owned by the current user."
}

rotate_logs() {
  local bytes index temporary
  [[ -f "$log_file" ]] || return 0
  bytes="$(stat -f '%z' "$log_file")"
  (( bytes < LOG_MAX_BYTES_DEFAULT )) && return 0

  if (( bytes > LOG_MAX_BYTES_DEFAULT )); then
    temporary="$log_file.trim.$$"
    tail -c "$LOG_MAX_BYTES_DEFAULT" "$log_file" > "$temporary"
    mv -f -- "$temporary" "$log_file"
  fi
  rm -f -- "$log_file.$LOG_ROTATIONS_DEFAULT"
  for ((index = LOG_ROTATIONS_DEFAULT - 1; index >= 1; index--)); do
    if [[ -f "$log_file.$index" ]]; then
      mv -- "$log_file.$index" "$log_file.$((index + 1))"
    fi
  done
  mv -- "$log_file" "$log_file.1"
}

log_event() {
  local message="$1"
  local line bytes
  line="$(date -u '+%Y-%m-%dT%H:%M:%SZ') $message"
  if [[ -f "$log_file" ]]; then
    bytes="$(stat -f '%z' "$log_file")"
    if (( bytes + ${#line} + 1 > LOG_MAX_BYTES_DEFAULT )); then
      rotate_logs
    fi
  fi
  printf '%s\n' "$line" >> "$log_file"
}

write_state() {
  local filename="$1"
  local content="$2"
  local temporary="$state_dir/.${filename}.$$"
  printf '%s\n' "$content" > "$temporary"
  mv -f -- "$temporary" "$state_dir/$filename"
}

parse_run_args() {
  local argument
  while (($#)); do
    argument="$1"
    case "$argument" in
      --config)
        (($# >= 2)) || fail "--config requires a path."
        config_path="$2"
        shift 2
        ;;
      --state-dir)
        (($# >= 2)) || fail "--state-dir requires a path."
        state_dir="$2"
        shift 2
        ;;
      --log-dir)
        (($# >= 2)) || fail "--log-dir requires a path."
        log_dir="$2"
        shift 2
        ;;
      *)
        fail "Unknown run option."
        ;;
    esac
  done
}

load_configuration() {
  local config_path="$1"
  local base_config compose_path docker_bin restic_bin password_path

  require_absolute_path "Configuration path" "$config_path"
  ensure_private_file "$config_path"

  unset RESTIC_REPOSITORY RESTIC_PASSWORD_FILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
  unset AWS_DEFAULT_REGION AWS_ENDPOINT_URL
  # Configuration files are trusted shell-assignment files, matching backup.sh.
  {
    # shellcheck disable=SC1090
    source "$config_path"
    set +x
  } >/dev/null 2>&1
  base_config="${BACKUP_ENV_FILE:-}"
  [[ -n "$base_config" ]] || fail "BACKUP_ENV_FILE must explicitly identify the Restic/R2 configuration."
  require_absolute_path "BACKUP_ENV_FILE" "$base_config"
  ensure_private_file "$base_config"

  {
    # shellcheck disable=SC1090
    source "$base_config"
    set +x
  } >/dev/null 2>&1
  # Staging-specific paths and volume names override shared Restic credentials.
  {
    # shellcheck disable=SC1090
    source "$config_path"
    set +x
  } >/dev/null 2>&1

  [[ -n "${RESTIC_REPOSITORY:-}" ]] || fail "RESTIC_REPOSITORY is required."
  password_path="${RESTIC_PASSWORD_FILE:-}"
  [[ -n "$password_path" ]] || fail "RESTIC_PASSWORD_FILE is required."
  require_absolute_path "RESTIC_PASSWORD_FILE" "$password_path"
  ensure_private_file "$password_path"
  [[ -n "${AWS_ACCESS_KEY_ID:-}" && -n "${AWS_SECRET_ACCESS_KEY:-}" ]] || fail "R2 access credentials are required in the protected configuration."
  [[ -n "${AWS_DEFAULT_REGION:-}" && -n "${AWS_ENDPOINT_URL:-}" ]] || fail "R2 region and endpoint are required in the protected configuration."

  : "${PRODUCTION_ENV_FILE:?PRODUCTION_ENV_FILE must be configured.}"
  : "${COMPOSE_PROJECT_DIR:?COMPOSE_PROJECT_DIR must be configured.}"
  : "${COMPOSE_FILE:?COMPOSE_FILE must be configured.}"
  : "${COMPOSE_PROJECT_NAME:?COMPOSE_PROJECT_NAME must be configured.}"
  require_absolute_path "PRODUCTION_ENV_FILE" "$PRODUCTION_ENV_FILE"
  require_absolute_path "COMPOSE_PROJECT_DIR" "$COMPOSE_PROJECT_DIR"
  ensure_private_file "$PRODUCTION_ENV_FILE"
  [[ -d "$COMPOSE_PROJECT_DIR" ]] || fail "COMPOSE_PROJECT_DIR is missing."
  compose_path="$COMPOSE_FILE"
  [[ "$compose_path" == /* ]] || compose_path="$COMPOSE_PROJECT_DIR/$compose_path"
  [[ -r "$compose_path" && -f "$compose_path" ]] || fail "COMPOSE_FILE is missing or unreadable."
  [[ "$COMPOSE_PROJECT_NAME" == "whatsapp-ip-agent-prod" ]] || fail "COMPOSE_PROJECT_NAME does not match the repository's production Compose project."

  : "${BACKUP_APP_DATABASE:?BACKUP_APP_DATABASE must be explicitly configured.}"
  : "${BACKUP_N8N_DATABASE:?BACKUP_N8N_DATABASE must be explicitly configured.}"
  : "${BACKUP_EVOLUTION_DATABASE:?BACKUP_EVOLUTION_DATABASE must be explicitly configured.}"
  : "${BACKUP_N8N_VOLUME:?BACKUP_N8N_VOLUME must be explicitly configured.}"
  : "${BACKUP_CADDY_DATA_VOLUME:?BACKUP_CADDY_DATA_VOLUME must be explicitly configured.}"
  : "${BACKUP_CADDY_CONFIG_VOLUME:?BACKUP_CADDY_CONFIG_VOLUME must be explicitly configured.}"
  : "${BACKUP_EVOLUTION_REDIS_VOLUME:?BACKUP_EVOLUTION_REDIS_VOLUME must be explicitly configured.}"

  docker_bin="${BACKUP_DOCKER_BIN:-}"
  [[ -n "$docker_bin" && "$docker_bin" == /* && -x "$docker_bin" ]] || fail "BACKUP_DOCKER_BIN must explicitly identify an executable Docker CLI."
  restic_bin="${BACKUP_RESTIC_BIN:-/opt/homebrew/bin/restic}"
  [[ "$restic_bin" == /* && -x "$restic_bin" ]] || fail "The configured Restic executable is missing or not executable."
  PATH="$(dirname -- "$docker_bin"):$(dirname -- "$restic_bin"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  export PATH
  BACKUP_ENV_FILE="$config_path"
  export BACKUP_ENV_FILE RESTIC_REPOSITORY RESTIC_PASSWORD_FILE
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION AWS_ENDPOINT_URL
}

load_alert_configuration() {
  local alert_config="${BACKUP_ALERT_CONFIG:-$ALERT_CONFIG_DEFAULT}"
  local mode owner

  [[ "$alert_config" == /* && -f "$alert_config" && ! -L "$alert_config" && -r "$alert_config" ]] || return 1
  mode="$(stat -f '%Lp' "$alert_config")" || return 1
  owner="$(stat -f '%u' "$alert_config")" || return 1
  (( (8#$mode & 077) == 0 )) || return 1
  [[ "$owner" == "$(id -u)" ]] || return 1

  unset BACKUP_ALERT_API_KEY BACKUP_ALERT_FROM BACKUP_ALERT_TO
  {
    # shellcheck disable=SC1090
    source "$alert_config"
    set +x
  } >/dev/null 2>&1 || return 1

  [[ "${BACKUP_ALERT_API_KEY:-}" =~ ^re_[A-Za-z0-9_-]+$ ]] || return 1
  [[ "${BACKUP_ALERT_FROM:-}" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || return 1
  [[ "${BACKUP_ALERT_TO:-$ALERT_RECIPIENT_DEFAULT}" == "$ALERT_RECIPIENT_DEFAULT" ]] || return 1
  BACKUP_ALERT_TO="$ALERT_RECIPIENT_DEFAULT"
}

send_alert_email() {
  local event="$1"
  local reason="$2"
  local timestamp subject body

  load_alert_configuration || return 1
  command -v curl >/dev/null 2>&1 || return 1

  timestamp="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  case "$event" in
    failure)
      subject="WhatsApp IP Agent backup failure"
      body="Backup status check detected a failure. UTC time: $timestamp. Reason: $reason."
      ;;
    recovery)
      subject="WhatsApp IP Agent backup recovered"
      body="Backup status check detected recovery. UTC time: $timestamp."
      ;;
    test)
      subject="WhatsApp IP Agent backup alert test"
      body="This is a manually requested test of backup email alert delivery. UTC time: $timestamp."
      ;;
    *)
      return 1
      ;;
  esac

  {
    printf 'url = "https://api.resend.com/emails"\n'
    printf 'request = "POST"\n'
    auth_scheme="Be""arer"
    printf 'header = "Authorization: %s %s"\n' "$auth_scheme" "$BACKUP_ALERT_API_KEY"
    printf 'header = "Content-Type: application/json"\n'
    printf 'data = "{\\"from\\":\\"%s\\",\\"to\\":[\\"%s\\"],\\"subject\\":\\"%s\\",\\"text\\":\\"%s\\"}"\n' \
      "$BACKUP_ALERT_FROM" "$BACKUP_ALERT_TO" "$subject" "$body"
    printf 'max-time = 20\n'
  } | curl --config - --silent --fail --output /dev/null >/dev/null 2>&1
}

notify_failure() {
  local reason="$1"
  local alert_state="$state_dir/alert.status"
  local current=""

  if [[ -r "$alert_state" ]]; then
    IFS= read -r current < "$alert_state" || true
  fi
  if [[ "$current" == "active" ]]; then
    return 0
  fi

  if ! send_alert_email failure "$reason"; then
    log_event "alert delivery failed type=failure"
    return 1
  fi
  if ! write_state "alert.status" "active"; then
    log_event "alert state update failed"
    return 1
  fi
  log_event "alert sent type=failure reason=$reason"
}

notify_recovery() {
  local alert_state="$state_dir/alert.status"
  local current=""

  [[ -r "$alert_state" ]] || return 0
  IFS= read -r current < "$alert_state" || true
  [[ "$current" == "active" ]] || return 0

  if ! send_alert_email recovery "status_ok"; then
    log_event "alert delivery failed type=recovery"
    return 1
  fi
  if ! write_state "alert.status" "recovered"; then
    log_event "alert state update failed"
    return 1
  fi
  log_event "alert sent type=recovery"
}

finish_run() {
  local exit_status="$1"
  if [[ "$run_started" == true && "$run_finished" == false ]]; then
    write_state "last-run.status" "failed:$exit_status" || true
    log_event "backup failed exit_status=$exit_status" || true
  fi
  release_lock
}

release_lock() {
  if [[ -n "$lock_dir" && -d "$lock_dir" ]]; then
    rmdir "$lock_dir" 2>/dev/null || true
  fi
}

run_backup() {
  local config_path="$1"
  local -a child_status
  ensure_private_dir "$state_dir"
  ensure_private_dir "$log_dir"
  log_file="$log_dir/backup.log"
  lock_dir="$state_dir/backup.lock"
  if ! mkdir -m 700 "$lock_dir" 2>/dev/null; then
    printf 'backup-agent: backup lock is held; run skipped.\n' >&2
    return 75
  fi

  rotate_logs
  run_started=true
  trap 'finish_run "$?"' EXIT
  write_state "last-run.epoch" "$(date +%s)"
  write_state "last-run.status" "running"
  log_event "backup started"
  load_configuration "$config_path"

  # Persist only the backup script's fixed-format, non-secret failure marker.
  local backup_status=0
  set +e
  {
    ( "$backup_script" 2>&1 >/dev/null ) 2>/dev/null | while IFS= read -r line; do
      if [[ "$line" =~ ^Backup\ failed\ stage=(configuration_loading|provider_detection|runtime_preflight|workspace_setup|n8n_preflight|volume_preflight|disk_space_preflight|app_redis_preflight|app_redis_rdb_capture|app_redis_rdb_validation|redis_validation_cleanup|postgres_globals_dump|service_state_query|service_stop_n8n|service_stop_caddy|service_stop_evolution|service_stop_evolution_redis|application_database_dump|n8n_database_dump|evolution_database_dump|n8n_volume_archive|caddy_data_archive|caddy_config_archive|evolution_redis_archive|service_recovery|temporary_file_cleanup|restic_backup|restic_check|completion)\ exit_status=[0-9]+$ ]]; then
        log_event "$line" || true
      fi
    done
    child_status=("${PIPESTATUS[@]}")
  } 2>/dev/null
  set -e
  backup_status="${child_status[0]}"

  if (( backup_status != 0 )); then
    run_finished=true
    if ! write_state "last-run.status" "failed:$backup_status"; then
      printf 'backup-agent: failed to record backup failure state; exit_status=%s\n' "$backup_status" >&2
      log_event "backup failure state update failed exit_status=$backup_status" || true
    fi
    log_event "backup failed exit_status=$backup_status" || true
    return "$backup_status"
  fi

  write_state "last-success.epoch" "$(date +%s)"
  write_state "last-run.status" "success"
  run_finished=true
  log_event "backup succeeded"
}

check_status() {
  local stale_after_hours="$1"
  local now last_success last_run_status last_run_epoch age failure_reason=""

  [[ "$stale_after_hours" =~ ^[1-9][0-9]*$ ]] || fail "Stale threshold must be a positive integer number of hours."
  ensure_private_dir "$state_dir"
  ensure_private_dir "$log_dir"
  log_file="$log_dir/backup.log"
  lock_dir="$state_dir/backup.lock"
  if ! mkdir -m 700 "$lock_dir" 2>/dev/null; then
    printf 'backup-agent: status check skipped because the agent lock is held.\n' >&2
    return 75
  fi
  trap 'release_lock' EXIT
  rotate_logs

  last_run_status=""
  if [[ -r "$state_dir/last-run.status" ]]; then
    IFS= read -r last_run_status < "$state_dir/last-run.status" || true
  fi
  if [[ "$last_run_status" =~ ^failed:([0-9]+)$ ]]; then
    failure_reason="last_backup_exit_status"
  elif [[ "$last_run_status" == "running" ]]; then
    failure_reason="unfinished_backup"
  fi

  if [[ -z "$failure_reason" ]]; then
    if [[ ! -r "$state_dir/last-success.epoch" ]]; then
      failure_reason="no_success_marker"
    else
      IFS= read -r last_success < "$state_dir/last-success.epoch" || true
      if [[ ! "$last_success" =~ ^[0-9]+$ ]]; then
        failure_reason="invalid_success_marker"
      else
        now="$(date +%s)"
        age=$((now - last_success))
        if (( age > stale_after_hours * 3600 )); then
          failure_reason="stale_success"
        fi
      fi
    fi
  fi

  if [[ -z "$failure_reason" ]]; then
    last_run_epoch=""
    if [[ -r "$state_dir/last-run.epoch" ]]; then
      IFS= read -r last_run_epoch < "$state_dir/last-run.epoch" || true
    fi
    if [[ "$last_run_status" != "success" || ! "$last_run_epoch" =~ ^[0-9]+$ || "$last_run_epoch" -gt "$last_success" ]]; then
      failure_reason="run_state_not_successful"
    fi
  fi

  if [[ -n "$failure_reason" ]]; then
    log_event "status failed reason=$failure_reason"
    notify_failure "$failure_reason" || true
    return 1
  fi

  log_event "status succeeded"
  notify_recovery || return 1
}

test_alert() {
  if ! send_alert_email test "manual_test"; then
    printf 'backup-agent: test alert delivery failed; details suppressed.\n' >&2
    return 1
  fi
  printf 'backup-agent: test alert sent.\n'
}

[[ "${1:-}" == "run" || "${1:-}" == "check" || "${1:-}" == "test-alert" ]] || {
  usage >&2
  exit 64
}
operation="$1"
shift

config_path=""
stale_after_hours="${BACKUP_STALE_AFTER_HOURS:-$STALE_AFTER_HOURS_DEFAULT}"
if [[ "$operation" == "test-alert" ]]; then
  (($# == 0)) || fail "test-alert does not accept options."
  test_alert
elif [[ "$operation" == "run" ]]; then
  parse_run_args "$@"
  [[ -n "${config_path:-}" ]] || fail "run requires --config."
  run_backup "$config_path"
else
  while (($#)); do
    case "$1" in
      --state-dir)
        (($# >= 2)) || fail "--state-dir requires a path."
        state_dir="$2"
        shift 2
        ;;
      --log-dir)
        (($# >= 2)) || fail "--log-dir requires a path."
        log_dir="$2"
        shift 2
        ;;
      --stale-after-hours)
        (($# >= 2)) || fail "--stale-after-hours requires a value."
        stale_after_hours="$2"
        shift 2
        ;;
      *)
        fail "Unknown check option."
        ;;
    esac
  done
  check_status "$stale_after_hours"
fi
