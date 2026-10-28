#!/usr/bin/env bash
set -Eeuo pipefail

script_source="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)/backup.sh"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-n8n-test.XXXXXX")"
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
  local enabled="$2"
  local provider="${3:-meta}"
  local root="$test_root/$name"
  mkdir -p "$root/bin" "$root/config" "$root/project" "$root/capture"
  cp "$script_source" "$root/backup.sh"
  cat > "$root/project/docker-compose.prod.yml" <<'EOF'
services:
  postgres:
    image: postgres:16-alpine
  n8n:
    image: n8nio/n8n
    profiles: ["n8n"]
  evolution:
    image: example.invalid/evolution
    profiles: ["evolution"]
  evolution-redis:
    image: redis
    profiles: ["evolution"]
  caddy:
    image: caddy
EOF
  printf 'WHATSAPP_PROVIDER=%s\n' "$provider" > "$root/project/production.env"
  printf 'test-only-password\n' > "$root/config/restic-password"
  cat > "$root/config/backup.env" <<EOF
BACKUP_N8N_ENABLED=$enabled
RESTIC_REPOSITORY=unused://test-only
RESTIC_PASSWORD_FILE=$root/config/restic-password
PRODUCTION_ENV_FILE=$root/project/production.env
COMPOSE_PROJECT_DIR=$root/project
COMPOSE_FILE=docker-compose.prod.yml
COMPOSE_PROJECT_NAME=whatsapp-ip-agent-prod
BACKUP_N8N_VOLUME=whatsapp-ip-agent-prod_n8n_data
POSTGRES_USER=test-user
EOF
  cat > "$root/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$STUB_DOCKER_LOG"
if [[ "${1:-}" == image && "${2:-}" == inspect ]]; then
  exit 0
fi
if [[ "${1:-}" == volume && "${2:-}" == inspect ]]; then
  [[ "${STUB_N8N_VOLUME_AVAILABLE:-true}" == true ]] || exit 1
  exit 0
fi
if [[ "${1:-}" == run ]]; then
  host_backup_dir=
  output=
  while (($#)); do
    if [[ "$1" == -v && "${2:-}" == */backup ]]; then
      host_backup_dir="${2%:/backup}"
      shift 2
    elif [[ "$1" == -czf ]]; then
      output="${2##*/}"
      shift 2
    else
      shift
    fi
  done
  [[ -n "$host_backup_dir" && -n "$output" ]] || exit 92
  : > "$host_backup_dir/$output"
  exit 0
fi
if [[ "${1:-}" == compose ]]; then
  args="$*"
  case "$args" in
    *"config --services"*)
      if [[ "${STUB_N8N_CONFIGURED:-true}" == true ]]; then
        printf 'postgres\nn8n\ncaddy\n'
      else
        printf 'postgres\ncaddy\n'
      fi
      exit 0
      ;;
    *"ps --status running --services"*)
      printf 'postgres\n'
      [[ -e "$STUB_CAPTURE_DIR/stopped.caddy" ]] || printf 'caddy\n'
      if [[ "${STUB_N8N_RUNNING:-true}" == true && ! -e "$STUB_CAPTURE_DIR/stopped.n8n" ]]; then
        printf 'n8n\n'
      fi
      if [[ "$STUB_PROVIDER" == evolution ]]; then
        [[ -e "$STUB_CAPTURE_DIR/stopped.evolution" ]] || printf 'evolution\n'
        [[ -e "$STUB_CAPTURE_DIR/stopped.evolution-redis" ]] || printf 'evolution-redis\n'
      fi
      exit 0
      ;;
    *" stop "*)
      service=""
      for argument in "$@"; do service="$argument"; done
      : > "$STUB_CAPTURE_DIR/stopped.$service"
      [[ "${STUB_STOP_FAIL_SERVICE:-}" != "$service" ]] || exit 42
      exit 0
      ;;
    *" start "*)
      service=""
      for argument in "$@"; do service="$argument"; done
      rm -f "$STUB_CAPTURE_DIR/stopped.$service"
      exit 0
      ;;
    *"psql"*)
      [[ "${STUB_N8N_DATABASE_AVAILABLE:-true}" == true ]] || exit 1
      printf '1\n'
      exit 0
      ;;
    *"pg_dumpall"*)
      printf 'stub globals\n'
      exit 0
      ;;
    *"pg_dump"*)
      printf 'stub database dump\n'
      exit 0
      ;;
    *)
      printf 'unexpected compose invocation: %s\n' "$args" >&2
      exit 93
      ;;
  esac
fi
printf 'unexpected docker invocation\n' >&2
exit 94
EOF
  cat > "$root/bin/restic" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
case "${1:-}" in
  backup)
    cp "$2/manifest.txt" "$STUB_CAPTURE_DIR/manifest.txt"
    find "$2" -type f -exec basename {} \; | sort > "$STUB_CAPTURE_DIR/files.txt"
    ;;
  check)
    if [[ "${STUB_RESTIC_CHECK_FAIL:-false}" == true ]]; then
      exit 42
    fi
    ;;
  *) exit 95 ;;
esac
EOF
  chmod 700 "$root/bin/docker" "$root/bin/restic" "$root/backup.sh"
  chmod 600 "$root/config/backup.env" "$root/config/restic-password" "$root/project/production.env"
  printf '%s\n' "$root"
}

run_backup() {
  local root="$1"
  shift
  env \
    PATH="$root/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    BACKUP_ENV_FILE="$root/config/backup.env" \
    STUB_DOCKER_LOG="$root/capture/docker.log" \
    STUB_CAPTURE_DIR="$root/capture" \
    STUB_PROVIDER="$(sed -n 's/^WHATSAPP_PROVIDER=//p' "$root/project/production.env")" \
    "$@" bash "$root/backup.sh"
}

test_enabled_backup() {
  local root
  root="$(make_fixture enabled true)"
  run_backup "$root"
  assert grep -qx 'n8n_backup=enabled' "$root/capture/manifest.txt"
  assert grep -qx 'n8n_database=n8n' "$root/capture/manifest.txt"
  assert grep -qx 'n8n.dump' "$root/capture/files.txt"
  assert grep -qx 'n8n_data.tar.gz' "$root/capture/files.txt"
  assert grep -q -- '--profile n8n stop n8n' "$root/capture/docker.log"
  assert grep -q -- '--profile n8n start n8n' "$root/capture/docker.log"
  assert test "$(grep -c -- '--profile n8n start n8n' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' start caddy$' "$root/capture/docker.log")" -eq 1
}

test_disabled_backup() {
  local root
  root="$(make_fixture disabled false)"
  run_backup "$root"
  assert grep -qx 'n8n_backup=excluded' "$root/capture/manifest.txt"
  assert grep -qx 'n8n_exclusion=explicitly_disabled_by_configuration' "$root/capture/manifest.txt"
  assert test "$(grep -c '^n8n_database=' "$root/capture/manifest.txt" || true)" -eq 0
  assert test "$(grep -Ec '^n8n(\.dump|_data\.tar\.gz)$' "$root/capture/files.txt" || true)" -eq 0
  assert test "$(grep -Ec -- '--profile n8n| -d n8n |n8n_data' "$root/capture/docker.log" || true)" -eq 0
}

test_failed_restic_check_fails_backup() {
  local root status
  root="$(make_fixture integrity-failure true)"
  if run_backup "$root" STUB_RESTIC_CHECK_FAIL=true > "$root/capture/output.txt" 2>&1; then
    fail "simulated Restic integrity-check failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert test "$(grep -c 'Encrypted backup completed' "$root/capture/output.txt" || true)" -eq 0
}

test_missing_and_invalid_values_fail_closed() {
  local name value root
  for name in missing invalid; do
    value=''
    [[ "$name" == invalid ]] && value='TRUE'
    root="$(make_fixture "$name" "$value")"
    if [[ "$name" == missing ]]; then
      sed '/^BACKUP_N8N_ENABLED=/d' "$root/config/backup.env" > "$root/config/backup.env.new"
      chmod 600 "$root/config/backup.env.new"
      mv "$root/config/backup.env.new" "$root/config/backup.env"
    fi
    if run_backup "$root"; then
      fail "$name BACKUP_N8N_ENABLED value was accepted"
    fi
    assert test ! -e "$root/capture/docker.log"
  done
}

test_unavailable_resources_fail_before_service_changes() {
  local name root
  local -a overrides
  for name in unconfigured stopped database volume; do
    root="$(make_fixture "$name" true)"
    case "$name" in
      unconfigured) overrides=(STUB_N8N_CONFIGURED=false) ;;
      stopped) overrides=(STUB_N8N_RUNNING=false) ;;
      database) overrides=(STUB_N8N_DATABASE_AVAILABLE=false) ;;
      volume) overrides=(STUB_N8N_VOLUME_AVAILABLE=false) ;;
    esac
    if run_backup "$root" "${overrides[@]}"; then
      fail "unavailable n8n resource was accepted: $name"
    fi
    assert test -e "$root/capture/docker.log"
    if grep -Eq ' compose .* stop ' "$root/capture/docker.log"; then
      fail "backup changed service state before rejecting n8n resource: $name"
    fi
  done
}

test_first_stop_failure_does_not_start_unstopped_services() {
  local root status
  root="$(make_fixture first-stop-failure true)"

  if run_backup "$root" STUB_STOP_FAIL_SERVICE=n8n > "$root/capture/output.txt" 2>&1; then
    fail "partially failed n8n stop returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert test "$(grep -c ' start n8n$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' stop caddy$' "$root/capture/docker.log" || true)" -eq 0
  assert test "$(grep -c ' start caddy$' "$root/capture/docker.log" || true)" -eq 0
}

test_partial_stop_failure_restarts_service() {
  local root status
  root="$(make_fixture partial-stop-failure true)"

  if run_backup "$root" STUB_STOP_FAIL_SERVICE=caddy > "$root/capture/output.txt" 2>&1; then
    fail "partially failed Caddy stop returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert test "$(grep -c ' stop n8n$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' stop caddy$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' start n8n$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' start caddy$' "$root/capture/docker.log")" -eq 1
}

test_later_stop_failure_recovers_only_reached_services() {
  local root status
  root="$(make_fixture later-stop-failure true evolution)"

  if run_backup "$root" STUB_STOP_FAIL_SERVICE=evolution > "$root/capture/output.txt" 2>&1; then
    fail "partially failed Evolution stop returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert test "$(grep -c ' start n8n$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' start caddy$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' start evolution$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c ' stop evolution-redis$' "$root/capture/docker.log" || true)" -eq 0
  assert test "$(grep -c ' start evolution-redis$' "$root/capture/docker.log" || true)" -eq 0
}

test_redis_stop_failure_restarts_redis_and_prior_services() {
  local root status
  root="$(make_fixture redis-stop-failure true evolution)"

  if run_backup "$root" STUB_STOP_FAIL_SERVICE=evolution-redis > "$root/capture/output.txt" 2>&1; then
    fail "partially failed Evolution Redis stop returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  for service in n8n caddy evolution evolution-redis; do
    assert test "$(grep -c " start $service\$" "$root/capture/docker.log")" -eq 1
  done
}

test_successful_evolution_path_starts_each_stopped_service_once() {
  local root
  root="$(make_fixture successful-evolution true evolution)"
  run_backup "$root"

  for service in n8n caddy evolution evolution-redis; do
    assert test "$(grep -c " start $service\$" "$root/capture/docker.log")" -eq 1
  done
}

test_enabled_backup
test_disabled_backup
test_failed_restic_check_fails_backup
test_missing_and_invalid_values_fail_closed
test_unavailable_resources_fail_before_service_changes
test_first_stop_failure_does_not_start_unstopped_services
test_partial_stop_failure_restarts_service
test_later_stop_failure_recovers_only_reached_services
test_redis_stop_failure_restarts_redis_and_prior_services
test_successful_evolution_path_starts_each_stopped_service_once
printf 'All n8n backup toggle tests passed.\n'
