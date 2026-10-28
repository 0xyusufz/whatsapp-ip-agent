#!/bin/bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
agent_source="$script_dir/backup-agent.sh"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-agent-test.XXXXXX")"
trap 'rm -rf -- "$test_root"' EXIT

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

assert() {
  "$@" || fail "assertion failed: $*"
}

make_fixture() {
  local name="$1"
  local root="$test_root/$name"
  mkdir -p "$root/ops/backup/macos" "$root/ops/backup" "$root/project" "$root/config" "$root/bin" "$root/state" "$root/logs" "$root/home/.config/whatsapp-ip-agent"
  cp "$agent_source" "$root/ops/backup/macos/backup-agent.sh"
  : > "$root/project/docker-compose.prod.yml"
  : > "$root/project/production.env"
  cat > "$root/config/base.env" <<EOF
RESTIC_REPOSITORY=s3:https://example.invalid/unused
RESTIC_PASSWORD_FILE=$root/config/restic-password
AWS_ACCESS_KEY_ID=test-access-key
AWS_SECRET_ACCESS_KEY=test-secret-key
AWS_DEFAULT_REGION=auto
AWS_ENDPOINT_URL=https://example.invalid
EOF
  cat > "$root/config/staging.env" <<EOF
BACKUP_ENV_FILE=$root/config/base.env
PRODUCTION_ENV_FILE=$root/project/production.env
COMPOSE_PROJECT_DIR=$root/project
COMPOSE_FILE=docker-compose.prod.yml
COMPOSE_PROJECT_NAME=whatsapp-ip-agent-prod
BACKUP_APP_DATABASE=whatsapp_agent
BACKUP_N8N_DATABASE=n8n
BACKUP_EVOLUTION_DATABASE=evolution
BACKUP_N8N_VOLUME=whatsapp-ip-agent-prod_n8n_data
BACKUP_CADDY_DATA_VOLUME=whatsapp-ip-agent-prod_caddy_data
BACKUP_CADDY_CONFIG_VOLUME=whatsapp-ip-agent-prod_caddy_config
BACKUP_EVOLUTION_REDIS_VOLUME=whatsapp-ip-agent-prod_evolution_redis_data
BACKUP_DOCKER_BIN=$root/bin/docker
BACKUP_RESTIC_BIN=$root/bin/restic
BACKUP_STALE_AFTER_HOURS=30
EOF
  printf 'not-a-real-password\n' > "$root/config/restic-password"
  cat > "$root/bin/docker" <<'EOF'
#!/bin/sh
exit 0
EOF
  cat > "$root/bin/restic" <<'EOF'
#!/bin/sh
exit 0
EOF
  cat > "$root/bin/curl" <<EOF
#!/bin/bash
cat > "$root/curl-config"
count=0
[[ -r "$root/curl-count" ]] && read -r count < "$root/curl-count"
count=\$((count + 1))
printf '%s\\n' "\$count" > "$root/curl-count"
[[ "\${CURL_FAIL:-0}" != 1 ]]
EOF
  cat > "$root/config/backup-alert.env" <<'EOF'
BACKUP_ALERT_API_KEY=re_test_key_for_isolated_tests
BACKUP_ALERT_FROM=backup@example.invalid
EOF
  chmod 700 "$root/config" "$root/bin" "$root/state" "$root/logs" "$root/home/.config" "$root/home/.config/whatsapp-ip-agent"
  chmod 600 "$root/project/production.env"
  chmod 600 "$root/config/base.env" "$root/config/staging.env" "$root/config/restic-password" "$root/config/backup-alert.env"
  chmod 700 "$root/bin/docker" "$root/bin/restic" "$root/bin/curl"
  return 0
}

write_backup_stub() {
  local path="$1"
  local status="$2"
  cat > "$path" <<EOF
#!/bin/bash
printf 'synthetic backup stdout\\n'
printf 'synthetic backup stderr\\n' >&2
exit $status
EOF
  chmod 700 "$path"
}

write_restic_check_failure_stub() {
  local path="$1"
  cat > "$path" <<'EOF'
#!/bin/bash
[[ "${1:-}" == "check" ]] || exit 97
exit 42
EOF
  chmod 700 "$path"
}

run_agent() {
  local root="$1"
  local mode="$2"
  shift 2
  HOME="$root/home" \
    BACKUP_ALERT_CONFIG="$root/config/backup-alert.env" \
    BACKUP_ALERT_TO=yusuffatah16@gmail.com \
    CURL_CALLS="$root/curl-count" \
    PATH="$root/bin:$PATH" \
    bash "$root/ops/backup/macos/backup-agent.sh" "$mode" "$@"
}

test_success_marker_and_status() {
  local root="$test_root/success" before
  make_fixture success
  mkdir -p "$root/home"
  write_backup_stub "$root/ops/backup/backup.sh" 0

  run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"
  assert test -s "$root/state/last-success.epoch"
  assert grep -qx 'success' "$root/state/last-run.status"
  [[ ! -d "$root/state/backup.lock" ]] || fail "backup lock was not released"
  assert run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs" --stale-after-hours 30
  if grep -Fq 'test-access-key' "$root/logs/backup.log" ||
    grep -Fq 'test-secret-key' "$root/logs/backup.log" ||
    grep -Fq 'not-a-real-password' "$root/logs/backup.log"; then
    fail "a config fixture value was written to logs"
  fi
}

test_failure_preserves_success() {
  local root="$test_root/failure" previous
  make_fixture failure
  mkdir -p "$root/home"
  printf '%s\n' "$(date +%s)" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-success.epoch"
  previous="$(cat "$root/state/last-success.epoch")"
  write_backup_stub "$root/ops/backup/backup.sh" 42

  if run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "failed backup stub returned success"
  fi
  assert grep -qx "$previous" "$root/state/last-success.epoch"
  assert grep -qx 'failed:42' "$root/state/last-run.status"
  if grep -Fq 'synthetic backup' "$root/logs/backup.log"; then
    fail "backup child output was written to persistent logs"
  fi
  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "status check missed failed backup"
  fi
}

test_failed_integrity_check_preserves_success_and_exit_status() {
  local root="$test_root/integrity-check-failure" previous status
  make_fixture integrity-check-failure
  mkdir -p "$root/home"
  previous="$(date +%s)"
  printf '%s\n' "$previous" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-success.epoch"
  write_restic_check_failure_stub "$root/bin/restic"
  cat > "$root/ops/backup/backup.sh" <<'EOF'
#!/bin/bash
set -Eeuo pipefail
restic check
EOF
  chmod 700 "$root/ops/backup/backup.sh"

  if run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "simulated Restic integrity-check failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert grep -qx "$previous" "$root/state/last-success.epoch"
  assert grep -qx 'failed:42' "$root/state/last-run.status"
}

test_backup_path_includes_configured_docker_and_restic_directories() {
  local root="$test_root/path"
  make_fixture path
  mkdir -p "$root/home"
  cat > "$root/ops/backup/backup.sh" <<'EOF'
#!/bin/bash
set -Eeuo pipefail
[[ "$(command -v docker)" == "$EXPECTED_DOCKER_BIN" ]]
[[ "$(command -v restic)" == "$EXPECTED_RESTIC_BIN" ]]
EOF
  chmod 700 "$root/ops/backup/backup.sh"

  EXPECTED_DOCKER_BIN="$root/bin/docker" \
    EXPECTED_RESTIC_BIN="$root/bin/restic" \
    run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"
  assert grep -qx 'success' "$root/state/last-run.status"
}

test_unverified_docker_path_fails_closed() {
  local root="$test_root/missing-docker"
  make_fixture missing-docker
  mkdir -p "$root/home"
  awk -v docker="$root/bin/not-installed" '
    /^BACKUP_DOCKER_BIN=/ { print "BACKUP_DOCKER_BIN=" docker; next }
    { print }
  ' "$root/config/staging.env" > "$root/config/staging.env.new"
  chmod 600 "$root/config/staging.env.new"
  mv "$root/config/staging.env.new" "$root/config/staging.env"
  cat > "$root/ops/backup/backup.sh" <<EOF
#!/bin/bash
touch "$root/backup-was-invoked"
EOF
  chmod 700 "$root/ops/backup/backup.sh"

  if run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "runner accepted an unverified Docker executable path"
  fi
  assert test ! -e "$root/backup-was-invoked"
}

test_stale_success_detection() {
  local root="$test_root/stale"
  make_fixture stale
  mkdir -p "$root/home"
  printf '%s\n' "$(( $(date +%s) - 7200 ))" > "$root/state/last-success.epoch"
  printf '%s\n' 'success' > "$root/state/last-run.status"
  printf '%s\n' "$(( $(date +%s) - 7200 ))" > "$root/state/last-run.epoch"
  chmod 600 "$root/state/"*
  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs" --stale-after-hours 1; then
    fail "status check missed stale success marker"
  fi
  assert grep -q 'reason=stale_success' "$root/logs/backup.log"
}

test_alert_deduplication_and_recovery() {
  local root="$test_root/alerts" status
  make_fixture alerts
  mkdir -p "$root/home"
  printf '%s\n' failed:42 > "$root/state/last-run.status"
  printf '%s\n' "$(date +%s)" > "$root/state/last-run.epoch"
  printf '%s\n' "$(date +%s)" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-run.status" "$root/state/last-run.epoch" "$root/state/last-success.epoch"

  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "status check missed a failed backup"
  fi
  assert grep -qx '1' "$root/curl-count"
  assert grep -qx 'active' "$root/state/alert.status"
  assert grep -Fxq 'url = "https://api.resend.com/emails"' "$root/curl-config"
  assert grep -Fq 'Authorization: Bearer re_test_key_for_isolated_tests' "$root/curl-config"
  assert grep -Fq 'backup@example.invalid' "$root/curl-config"
  assert grep -Fq 'yusuffatah16@gmail.com' "$root/curl-config"

  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "status check missed a repeated failed backup"
  fi
  assert grep -qx '1' "$root/curl-count"

  printf '%s\n' success > "$root/state/last-run.status"
  printf '%s\n' "$(date +%s)" > "$root/state/last-run.epoch"
  printf '%s\n' "$(date +%s)" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-run.status" "$root/state/last-run.epoch" "$root/state/last-success.epoch"
  run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"
  assert grep -qx '2' "$root/curl-count"
  assert grep -qx 'recovered' "$root/state/alert.status"

  run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"
  assert grep -qx '2' "$root/curl-count"
  if grep -Fq 're_test_key_for_isolated_tests' "$root/logs/backup.log"; then
    fail "alert API key was written to logs"
  fi
}

test_alert_delivery_failure_retries() {
  local root="$test_root/alert-retry"
  make_fixture alert-retry
  mkdir -p "$root/home"
  printf '%s\n' failed:42 > "$root/state/last-run.status"
  printf '%s\n' "$(date +%s)" > "$root/state/last-run.epoch"
  printf '%s\n' "$(date +%s)" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-run.status" "$root/state/last-run.epoch" "$root/state/last-success.epoch"

  if CURL_FAIL=1 run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "status check missed a failed backup when alert delivery failed"
  fi
  assert grep -qx '1' "$root/curl-count"
  assert test ! -e "$root/state/alert.status"
  assert grep -q 'alert delivery failed type=failure' "$root/logs/backup.log"

  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "status check missed a failed backup when alert delivery recovered"
  fi
  assert grep -qx '2' "$root/curl-count"
  assert grep -qx 'active' "$root/state/alert.status"
}

test_manual_alert_does_not_run_backup() {
  local root="$test_root/manual-alert"
  make_fixture manual-alert
  mkdir -p "$root/home"
  write_backup_stub "$root/ops/backup/backup.sh" 42
  run_agent "$root" test-alert
  assert grep -qx '1' "$root/curl-count"
  assert test ! -e "$root/state/last-run.status"
  assert test ! -e "$root/backup-was-invoked"
}

test_overlap_guard() {
  local root="$test_root/overlap"
  make_fixture overlap
  mkdir -p "$root/home" "$root/state/backup.lock"
  chmod 700 "$root/state/backup.lock"
  write_backup_stub "$root/ops/backup/backup.sh" 0
  if run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "overlapping run was not rejected"
  else
    local status="$?"
    assert test "$status" -eq 75
  fi
  assert test -d "$root/state/backup.lock"
}

test_missing_config_fails_closed() {
  local root="$test_root/missing"
  make_fixture missing
  mkdir -p "$root/home"
  if run_agent "$root" run --config "$root/config/absent.env" --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "missing configuration was accepted"
  fi
}

test_log_rotation_is_bounded() {
  local root="$test_root/rotation"
  make_fixture rotation
  mkdir -p "$root/home"
  write_backup_stub "$root/ops/backup/backup.sh" 0
  printf '%1048577s' 'x' > "$root/logs/backup.log"
  run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"
  assert test -s "$root/logs/backup.log.1"
  assert test "$(stat -f '%z' "$root/logs/backup.log.1")" -eq 1048576
  assert test "$(stat -f '%z' "$root/logs/backup.log")" -le 1048576
  assert grep -q 'backup started' "$root/logs/backup.log"
}

test_success_marker_and_status
test_failure_preserves_success
test_failed_integrity_check_preserves_success_and_exit_status
test_backup_path_includes_configured_docker_and_restic_directories
test_unverified_docker_path_fails_closed
test_stale_success_detection
test_alert_deduplication_and_recovery
test_alert_delivery_failure_retries
test_manual_alert_does_not_run_backup
test_overlap_guard
test_missing_config_fails_closed
test_log_rotation_is_bounded
printf 'All backup-agent tests passed.\n'
