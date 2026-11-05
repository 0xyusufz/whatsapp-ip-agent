#!/bin/bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
agent_source="$script_dir/backup-agent.sh"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-agent-test.XXXXXX")"
readonly TEST_ALERT_API_KEY='re_test_key_for_isolated_tests'
readonly TEST_AUTH_SCHEME="Be""arer"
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
expected_header="header = \"Authorization: \${EXPECTED_RESEND_SCHEME:-} \${EXPECTED_RESEND_BEARER:-}\""
authorization_present=false
authorization_seen=false
authorization_invalid=false
while IFS= read -r line; do
  if [[ "\$line" == *Authorization* ]]; then
    if [[ "\$line" == "\$expected_header" && "\$authorization_seen" == false && -n "\${EXPECTED_RESEND_BEARER:-}" ]]; then
      authorization_present=true
    else
      authorization_invalid=true
    fi
    authorization_seen=true
  else
    printf '%s\\n' "\$line" >> "$root/curl-config.safe"
  fi
done
[[ "\$authorization_seen" == true && "\$authorization_invalid" == false ]] || authorization_present=false
printf '%s\\n' "\$authorization_present" > "$root/curl-auth-check"
count=0
[[ -r "$root/curl-count" ]] && read -r count < "$root/curl-count"
count=\$((count + 1))
printf '%s\\n' "\$count" > "$root/curl-count"
[[ "\$authorization_present" == true && "\${CURL_FAIL:-0}" != 1 ]]
EOF
  cat > "$root/config/backup-alert.env" <<EOF
BACKUP_ALERT_API_KEY=$TEST_ALERT_API_KEY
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

write_diagnostic_backup_stub() {
  local path="$1"
  local status="$2"
  cat > "$path" <<EOF
#!/bin/bash
printf 'Backup failed stage=application_database_dump exit_status=$status\\n' >&2
printf 'Backup failed stage=disk_space_preflight exit_status=$status\\n' >&2
printf 'Backup failed stage=app_redis_preflight exit_status=$status\\n' >&2
printf 'Backup failed stage=app_redis_rdb_capture exit_status=$status\\n' >&2
printf 'Backup failed stage=app_redis_rdb_validation exit_status=$status\\n' >&2
printf 'Backup failed stage=redis_validation_cleanup exit_status=$status\\n' >&2
printf 'Backup failed stage=application_database_dump exit_status=$status DATABASE_URL=test-only-sensitive-value\\n' >&2
printf 'Backup failed stage=not_a_real_stage exit_status=$status\\n' >&2
printf 'DATABASE_URL=test-only-sensitive-value\\n' >&2
printf 'arbitrary command output containing test-only-sensitive-value\\n' >&2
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

write_signal_backup_stub() {
  local path="$1"
  local signal="$2"
  cat > "$path" <<EOF
#!/bin/bash
exec python3 -c 'import os, signal; os.kill(os.getpid(), signal.SIG$signal)'
EOF
  chmod 700 "$path"
}

install_state_mv_stub() {
  local root="$1"
  cat > "$root/bin/mv" <<'EOF'
#!/bin/bash
source_path="${@: -2:1}"
if [[ "${source_path##*/}" == .last-run.status.* ]]; then
  state_dir="${source_path%/*}"
  trace="$state_dir/state-mv.trace"
  printf 'status\n' >> "$trace"
  if [[ -e "$state_dir/fail-state-write" ]]; then
    count="$(wc -l < "$trace")"
    if (( count >= 2 )); then
      exit 73
    fi
  fi
fi
exec /bin/mv "$@"
EOF
  chmod 700 "$root/bin/mv"
}

run_agent() {
  local root="$1"
  local mode="$2"
  shift 2
  HOME="$root/home" \
    BACKUP_ALERT_CONFIG="$root/config/backup-alert.env" \
    BACKUP_ALERT_TO=yusuffatah16@gmail.com \
    EXPECTED_RESEND_BEARER="$TEST_ALERT_API_KEY" \
    EXPECTED_RESEND_SCHEME="$TEST_AUTH_SCHEME" \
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

test_only_validated_stage_status_is_logged() {
  local root="$test_root/safe-stage-diagnostic"
  make_fixture safe-stage-diagnostic
  mkdir -p "$root/home"
  write_diagnostic_backup_stub "$root/ops/backup/backup.sh" 44

  if run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"; then
    fail "diagnostic backup stub returned success"
  fi
  assert grep -q 'Backup failed stage=application_database_dump exit_status=44' "$root/logs/backup.log"
  assert grep -q 'Backup failed stage=disk_space_preflight exit_status=44' "$root/logs/backup.log"
  assert grep -q 'Backup failed stage=app_redis_preflight exit_status=44' "$root/logs/backup.log"
  assert grep -q 'Backup failed stage=app_redis_rdb_capture exit_status=44' "$root/logs/backup.log"
  assert grep -q 'Backup failed stage=app_redis_rdb_validation exit_status=44' "$root/logs/backup.log"
  assert grep -q 'Backup failed stage=redis_validation_cleanup exit_status=44' "$root/logs/backup.log"
  if grep -Fq 'test-only-sensitive-value' "$root/logs/backup.log" ||
    grep -Fq 'not_a_real_stage' "$root/logs/backup.log" ||
    grep -Fq 'DATABASE_URL=' "$root/logs/backup.log" ||
    grep -Fq 'arbitrary command output' "$root/logs/backup.log"; then
    fail "unrestricted child output was written to persistent logs"
  fi
  assert grep -qx 'failed:44' "$root/state/last-run.status"
  assert test ! -e "$root/state/backup.lock"
}

test_interrupted_children_preserve_exit_state_unlock_and_allow_retry() {
  local signal expected root status
  for signal in INT TERM; do
    root="$test_root/signal-$signal"
    make_fixture "signal-$signal"
    mkdir -p "$root/home"
    expected=130
    [[ "$signal" == TERM ]] && expected=143
    write_signal_backup_stub "$root/ops/backup/backup.sh" "$signal"

    if run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"; then
      fail "SIG$signal backup child returned success"
    else
      status="$?"
    fi
    assert test "$status" -eq "$expected"
    assert grep -qx "failed:$expected" "$root/state/last-run.status"
    assert test ! -e "$root/state/backup.lock"

    write_backup_stub "$root/ops/backup/backup.sh" 0
    run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"
    assert grep -qx success "$root/state/last-run.status"
    assert test ! -e "$root/state/backup.lock"
  done
}

test_failed_state_write_preserves_child_status_and_existing_marker() {
  local root="$test_root/failure-state-write" status
  make_fixture failure-state-write
  mkdir -p "$root/home"
  : > "$root/state/fail-state-write"
  write_signal_backup_stub "$root/ops/backup/backup.sh" TERM
  install_state_mv_stub "$root"

  if run_agent "$root" run \
    --config "$root/config/staging.env" \
    --state-dir "$root/state" \
    --log-dir "$root/logs" > "$root/agent-output.txt" 2>&1; then
    fail "backup with failed state write returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 143
  assert grep -qx running "$root/state/last-run.status"
  assert test "$(wc -l < "$root/state/state-mv.trace" | tr -d ' ')" -eq 2
  assert test ! -e "$root/state/backup.lock"
  assert grep -q 'failed to record backup failure state; exit_status=143' "$root/agent-output.txt"

  rm "$root/state/fail-state-write"
  write_backup_stub "$root/ops/backup/backup.sh" 0
  run_agent "$root" run --config "$root/config/staging.env" --state-dir "$root/state" --log-dir "$root/logs"
  assert grep -qx success "$root/state/last-run.status"
  assert test ! -e "$root/state/backup.lock"
}

test_normal_failure_state_is_written_once() {
  local root="$test_root/failure-state-once" status
  make_fixture failure-state-once
  mkdir -p "$root/home"
  write_backup_stub "$root/ops/backup/backup.sh" 42
  install_state_mv_stub "$root"

  if run_agent "$root" run \
    --config "$root/config/staging.env" \
    --state-dir "$root/state" \
    --log-dir "$root/logs"; then
    fail "failed backup returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert grep -qx failed:42 "$root/state/last-run.status"
  assert test "$(wc -l < "$root/state/state-mv.trace" | tr -d ' ')" -eq 2
  assert test ! -e "$root/state/backup.lock"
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
  local root="$test_root/alerts"
  make_fixture alerts
  mkdir -p "$root/home"
  printf '%s\n' failed:42 > "$root/state/last-run.status"
  printf '%s\n' "$(date +%s)" > "$root/state/last-run.epoch"
  printf '%s\n' "$(date +%s)" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-run.status" "$root/state/last-run.epoch" "$root/state/last-success.epoch"
  : > "$root/agent-output.txt"

  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs" >> "$root/agent-output.txt" 2>&1; then
    fail "status check missed a failed backup"
  fi
  assert grep -qx '1' "$root/curl-count"
  assert grep -qx 'true' "$root/curl-auth-check"
  assert grep -qx 'active' "$root/state/alert.status"
  assert grep -Fxq 'url = "https://api.resend.com/emails"' "$root/curl-config.safe"
  assert grep -Fq 'backup@example.invalid' "$root/curl-config.safe"
  assert grep -Fq 'yusuffatah16@gmail.com' "$root/curl-config.safe"
  assert grep -Fq 'WhatsApp IP Agent backup failure' "$root/curl-config.safe"
  assert grep -Fq 'Backup status check detected a failure.' "$root/curl-config.safe"
  if grep -Fq "$TEST_ALERT_API_KEY" "$root/curl-config.safe" "$root/logs/backup.log" "$root/agent-output.txt"; then
    fail "alert API key was written to a captured request, log, or process output"
  fi

  if run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs" >> "$root/agent-output.txt" 2>&1; then
    fail "status check missed a repeated failed backup"
  fi
  assert grep -qx '1' "$root/curl-count"

  printf '%s\n' success > "$root/state/last-run.status"
  printf '%s\n' "$(date +%s)" > "$root/state/last-run.epoch"
  printf '%s\n' "$(date +%s)" > "$root/state/last-success.epoch"
  chmod 600 "$root/state/last-run.status" "$root/state/last-run.epoch" "$root/state/last-success.epoch"
  run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs" >> "$root/agent-output.txt" 2>&1
  assert grep -qx '2' "$root/curl-count"
  assert grep -qx 'recovered' "$root/state/alert.status"

  run_agent "$root" check --state-dir "$root/state" --log-dir "$root/logs" >> "$root/agent-output.txt" 2>&1
  assert grep -qx '2' "$root/curl-count"
  if grep -Fq "$TEST_ALERT_API_KEY" "$root/curl-config.safe" "$root/logs/backup.log" "$root/agent-output.txt"; then
    fail "alert API key was written to a captured request, log, or process output"
  fi
}

test_fake_curl_rejects_invalid_authorization() {
  local root="$test_root/fake-curl-invalid-auth"
  make_fixture fake-curl-invalid-auth
  : > "$root/curl-config.safe"
  : > "$root/logs/backup.log"

  if printf 'url = "https://api.resend.com/emails"\n' |
    EXPECTED_RESEND_BEARER="$TEST_ALERT_API_KEY" EXPECTED_RESEND_SCHEME="$TEST_AUTH_SCHEME" "$root/bin/curl" >/dev/null 2>&1; then
    fail "fake curl accepted a missing Authorization header"
  fi
  assert grep -qx false "$root/curl-auth-check"

  if printf 'header = "Authorization: %s wrong-test-key"\n' "$TEST_AUTH_SCHEME" |
    EXPECTED_RESEND_BEARER="$TEST_ALERT_API_KEY" EXPECTED_RESEND_SCHEME="$TEST_AUTH_SCHEME" "$root/bin/curl" >/dev/null 2>&1; then
    fail "fake curl accepted an incorrect test key"
  fi
  assert grep -qx false "$root/curl-auth-check"

  if printf 'header = Authorization: %s wrong-test-key' "$TEST_AUTH_SCHEME" |
    EXPECTED_RESEND_BEARER="$TEST_ALERT_API_KEY" EXPECTED_RESEND_SCHEME="$TEST_AUTH_SCHEME" "$root/bin/curl" >/dev/null 2>&1; then
    fail "fake curl accepted a malformed Authorization header"
  fi
  assert grep -qx false "$root/curl-auth-check"

  if printf 'header = "Authorization: ******"\n' |
    EXPECTED_RESEND_BEARER="$TEST_ALERT_API_KEY" EXPECTED_RESEND_SCHEME="$TEST_AUTH_SCHEME" "$root/bin/curl" >/dev/null 2>&1; then
    fail "fake curl accepted the old masked Authorization header"
  fi
  assert grep -qx false "$root/curl-auth-check"

  if printf 'header = "Authorization: %s %s"\nheader = "Authorization: %s %s"\n' \
    "$TEST_AUTH_SCHEME" "$TEST_ALERT_API_KEY" "$TEST_AUTH_SCHEME" "$TEST_ALERT_API_KEY" |
    EXPECTED_RESEND_BEARER="$TEST_ALERT_API_KEY" EXPECTED_RESEND_SCHEME="$TEST_AUTH_SCHEME" "$root/bin/curl" >/dev/null 2>&1; then
    fail "fake curl accepted duplicate Authorization headers"
  fi
  assert grep -qx false "$root/curl-auth-check"

  if grep -Fq "$TEST_ALERT_API_KEY" "$root/curl-config.safe" "$root/logs/backup.log"; then
    fail "fake curl wrote the test API key to a captured request or log"
  fi
  if grep -Fq 'Authorization' "$root/curl-config.safe" "$root/logs/backup.log"; then
    fail "fake curl wrote an Authorization header to a captured file or log"
  fi
}

test_missing_alert_api_key_fails_safely() {
  local root="$test_root/missing-alert-key"
  make_fixture missing-alert-key
  mkdir -p "$root/home"
  : > "$root/logs/backup.log"
  chmod 600 "$root/logs/backup.log"
  sed '/^BACKUP_ALERT_API_KEY=/d' "$root/config/backup-alert.env" > "$root/config/backup-alert.env.tmp"
  chmod 600 "$root/config/backup-alert.env.tmp"
  mv "$root/config/backup-alert.env.tmp" "$root/config/backup-alert.env"

  if run_agent "$root" test-alert > "$root/alert-output.txt" 2>&1; then
    fail "manual alert succeeded without an API key"
  fi
  assert test ! -e "$root/curl-count"
  assert grep -q 'test alert delivery failed; details suppressed' "$root/alert-output.txt"
  if grep -Fq "$TEST_ALERT_API_KEY" "$root/alert-output.txt" "$root/logs/backup.log"; then
    fail "missing-key handling exposed an API key"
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
  assert grep -qx true "$root/curl-auth-check"
  if grep -Fq "$TEST_ALERT_API_KEY" "$root/curl-config.safe" "$root/logs/backup.log"; then
    fail "API failure handling exposed an API key"
  fi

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
test_only_validated_stage_status_is_logged
test_interrupted_children_preserve_exit_state_unlock_and_allow_retry
test_failed_state_write_preserves_child_status_and_existing_marker
test_normal_failure_state_is_written_once
test_failed_integrity_check_preserves_success_and_exit_status
test_backup_path_includes_configured_docker_and_restic_directories
test_unverified_docker_path_fails_closed
test_stale_success_detection
test_alert_deduplication_and_recovery
test_fake_curl_rejects_invalid_authorization
test_missing_alert_api_key_fails_safely
test_alert_delivery_failure_retries
test_manual_alert_does_not_run_backup
test_overlap_guard
test_missing_config_fails_closed
test_log_rotation_is_bounded
printf 'All backup-agent tests passed.\n'
