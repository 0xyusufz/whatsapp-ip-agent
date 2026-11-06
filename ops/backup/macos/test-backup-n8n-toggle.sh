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

assert_not() {
  if "$@"; then
    fail "unexpected match: $*"
  fi
}

make_fixture() {
  local name="$1"
  local enabled="$2"
  local provider="${3:-meta}"
  local root="$test_root/$name"
  mkdir -p "$root/bin" "$root/config" "$root/project" "$root/capture"
  : > "$root/capture/restic.log"
  cp "$script_source" "$root/backup.sh"
  cat > "$root/project/docker-compose.prod.yml" <<'EOF'
services:
  postgres:
    image: postgres:16-alpine
  app-redis:
    image: redis:7-alpine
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
BACKUP_APP_REDIS_VOLUME=whatsapp-ip-agent-prod_app_redis_data
BACKUP_CADDY_DATA_VOLUME=whatsapp-ip-agent-prod_caddy_data
BACKUP_CADDY_CONFIG_VOLUME=whatsapp-ip-agent-prod_caddy_config
BACKUP_EVOLUTION_REDIS_VOLUME=whatsapp-ip-agent-prod_evolution_redis_data
POSTGRES_USER=test-user
EOF
  cat > "$root/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$STUB_DOCKER_LOG"
if [[ "${1:-}" == image && "${2:-}" == inspect ]]; then
  exit 0
fi
if [[ "${1:-}" == start && "${2:-}" == cadd1234567890abcdef ]]; then
  printf 'caddy\n' >> "$STUB_CAPTURE_DIR/started.services"
  [[ "${STUB_START_FAIL_SERVICE:-}" != caddy ]] || exit 43
  rm -f "$STUB_CAPTURE_DIR/stopped.caddy"
  exit 0
fi
if [[ "${1:-}" == inspect && "${2:-}" == --format ]]; then
  if [[ "${4:-}" == cadd1234567890abcdef ]]; then
    [[ "${3:-}" == '{{.State.Running}}' ]] || exit 96
    [[ "${STUB_CADDY_VERIFY_FAIL:-false}" == false && ! -e "$STUB_CAPTURE_DIR/stopped.caddy" ]] &&
      printf 'true\n' || printf 'false\n'
  elif [[ "${4:-}" == 1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef ]]; then
    case "${3:-}" in
      '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')
        printf '%s\n' "${STUB_APP_REDIS_MOUNT:-whatsapp-ip-agent-prod_app_redis_data}"
        ;;
      '{{.Image}}|{{.Config.Image}}')
        printf 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|redis:7-alpine\n'
        ;;
      *) exit 96 ;;
    esac
  else
    exit 96
  fi
  exit 0
fi
if [[ "${1:-}" == volume && "${2:-}" == inspect ]]; then
  if [[ "${3:-}" == --format ]]; then
    [[ "${5:-}" == whatsapp-ip-agent-prod_app_redis_data ]] || exit 95
    printf '%s\n' "${STUB_APP_REDIS_LABELS:-app_redis_data|whatsapp-ip-agent-prod}"
    exit 0
  fi
  [[ "${STUB_MISSING_VOLUME:-}" != "${3:-}" ]] || exit 1
  exit 0
fi
if [[ "${1:-}" == ps && "${2:-}" == -a ]]; then
  [[ "${3:-}" == --format ]] || exit 94
  if [[ "${STUB_REDIS_VALIDATION_COLLISION:-false}" == true ]]; then
    printf 'whatsapp-ip-redis-rdb-check-%s\n' "$PPID"
  fi
  printf '\n'
  exit 0
fi
if [[ "${1:-}" == create && "$*" == *"whatsapp-ip-redis-rdb-check-"* ]]; then
  [[ "$*" == *"--network none"* && "$*" == *"redis-server --dir /tmp"* &&
    "$*" == *"--appendonly no"* && "$*" == *"--save "* ]] || exit 94
  [[ "$*" != *" --mount "* && "$*" != *" -v "* ]] || exit 94
  printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
  exit 0
fi
if [[ "${1:-}" == cp && "$*" == *"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:"* ]]; then
  [[ "${2##*/}" == app_redis.rdb.partial.* ]] || exit 94
  case "$(uname -s)" in
    Darwin) mode="$(stat -f '%Lp' "$2")" ;;
    *) mode="$(stat -c '%a' "$2")" ;;
  esac
  [[ "$mode" == 644 ]] || exit 98
  printf 'cp\n' >> "$STUB_CAPTURE_DIR/redis-permission-order.log"
  [[ "${STUB_REDIS_VALIDATION_COPY_FAIL:-false}" == false ]] || exit 95
  printf '%s\n' "$*" >> "$STUB_CAPTURE_DIR/redis-copy.log"
  exit 0
fi
if [[ "${1:-}" == start && "${2:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
  printf 'start\n' >> "$STUB_CAPTURE_DIR/redis-permission-order.log"
  [[ "${STUB_REDIS_VALIDATION_START_FAIL:-false}" == false ]] || exit 95
  exit 0
fi
if [[ "${1:-}" == exec && "${2:-}" == -i &&
  "${3:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
  shift 3
  if [[ "${1:-}" == redis-cli && "${2:-}" == -t && "${3:-}" == 1 && "${4:-}" == ping ]]; then
    [[ "${STUB_REDIS_VALIDATION_PING_FAIL:-false}" == false ]] || exit 96
    printf 'PONG\n'
    exit 0
  fi
  if [[ "${1:-}" == redis-cli && "${2:-}" == -e ]]; then
    printf '%s\n' "$*" > "$STUB_CAPTURE_DIR/redis-validation-commands.txt"
    cat > "$STUB_CAPTURE_DIR/redis-validation-input.txt"
    [[ "${STUB_REDIS_VALIDATION_COMMAND_FAIL:-false}" == false ]] || exit 97
    exit 0
  fi
  exit 94
fi
if [[ "${1:-}" == exec && "${2:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
  shift 2
  if [[ "${1:-}" == redis-cli && "${2:-}" == -t && "${3:-}" == 1 && "${4:-}" == ping ]]; then
    [[ "${STUB_REDIS_VALIDATION_PING_FAIL:-false}" == false ]] || exit 96
    printf 'PONG\n'
    exit 0
  fi
  exit 94
fi
if [[ "${1:-}" == rm && "${2:-}" == -f &&
  "${3:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
  printf '%s\n' "$3" >> "$STUB_CAPTURE_DIR/removed-redis-containers.txt"
  exit 0
fi
if [[ "${1:-}" == run && "$*" == *" tar -cf - "* ]]; then
  volume_source=
  while (($#)); do
    if [[ "$1" == --mount && "${2:-}" == type=volume,* ]]; then
      mount_spec="$2"
      [[ "$mount_spec" == *",target=/source,readonly" ]] || exit 91
      volume_source="${mount_spec#type=volume,source=}"
      volume_source="${volume_source%,target=/source,readonly}"
      shift 2
    else
      shift
    fi
  done
  [[ -n "$volume_source" ]] || exit 92
  printf '%s\n' "$volume_source" >> "$STUB_CAPTURE_DIR/measured.volumes"
  [[ "${STUB_VOLUME_TAR_FAIL:-}" != "$volume_source" ]] || exit 46
  head -c "${STUB_VOLUME_TAR_BYTES:-4096}" /dev/zero
  exit 0
fi
if [[ "${1:-}" == run ]]; then
  host_backup_dir=
  output=
  volume_source=
  while (($#)); do
    if [[ "$1" == --mount && "${2:-}" == type=volume,* ]]; then
      mount_spec="$2"
      [[ "$mount_spec" == *",target=/source,readonly" ]] || exit 91
      volume_source="${mount_spec#type=volume,source=}"
      volume_source="${volume_source%,target=/source,readonly}"
      printf '%s\n' "$volume_source" >> "$STUB_CAPTURE_DIR/archive.volumes"
      shift 2
    elif [[ "$1" == -v && "${2:-}" == */backup ]]; then
      host_backup_dir="${2%:/backup}"
      shift 2
    elif [[ "$1" == -czf ]]; then
      output="${2##*/}"
      shift 2
    else
      shift
    fi
  done
  [[ -n "$host_backup_dir" && -n "$output" && -n "$volume_source" ]] || exit 92
  fixture_dir="$host_backup_dir/.${output}.fixture"
  mkdir "$fixture_dir"
  printf 'fixture volume data\n' > "$fixture_dir/state"
  tar -czf "$host_backup_dir/$output" -C "$fixture_dir" .
  rm -rf -- "$fixture_dir"
  exit 0
fi
if [[ "${1:-}" == compose ]]; then
  args="$*"
  case "$args" in
    *"ps -q caddy"*)
      printf 'cadd1234567890abcdef\n'
      exit 0
      ;;
    *"ps -q app-redis"*)
      printf '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef\n'
      exit 0
      ;;
    *"config --services"*)
      if [[ "${STUB_N8N_CONFIGURED:-true}" == true ]]; then
        printf 'postgres\nn8n\ncaddy\n'
      else
        printf 'postgres\ncaddy\n'
      fi
      exit 0
      ;;
    *"pg_database_size(current_database())"*)
      database="${@: -1}"
      [[ "${STUB_DATABASE_SIZE_FAIL:-}" != "$database" ]] || exit 44
      case "$database" in
        whatsapp_agent) printf '%s\n' "${STUB_APP_DATABASE_BYTES:-1000000}" ;;
        evolution) printf '%s\n' "${STUB_EVOLUTION_DATABASE_BYTES:-2000000}" ;;
        n8n) printf '%s\n' "${STUB_N8N_DATABASE_BYTES:-3000000}" ;;
        *) exit 97 ;;
      esac
      exit 0
      ;;
    *"ps --status running --services"*)
      ps_query_count=0
      [[ ! -f "$STUB_CAPTURE_DIR/ps-query-count" ]] ||
        ps_query_count="$(cat "$STUB_CAPTURE_DIR/ps-query-count")"
      ps_query_count=$((ps_query_count + 1))
      printf '%s\n' "$ps_query_count" > "$STUB_CAPTURE_DIR/ps-query-count"
      [[ "${STUB_PS_FAIL:-false}" == false ]] || exit 47
      if [[ "${STUB_PS_FAIL_CADDY:-false}" == true && "$ps_query_count" -ge 2 ]]; then
        exit 47
      fi
      printf 'postgres\n'
      if [[ "${STUB_APP_REDIS_RUNNING:-true}" == true ]]; then
        printf 'app-redis\n'
      fi
      if [[ "${STUB_CADDY_RUNNING:-true}" == true && ! -e "$STUB_CAPTURE_DIR/stopped.caddy" ]]; then
        printf 'caddy\n'
      fi
      if [[ "${STUB_N8N_RUNNING:-true}" == true && ! -e "$STUB_CAPTURE_DIR/stopped.n8n" ]]; then
        printf 'n8n\n'
      fi
      if [[ "$STUB_PROVIDER" == evolution ]]; then
        if [[ "${STUB_EVOLUTION_RUNNING:-true}" == true && ! -e "$STUB_CAPTURE_DIR/stopped.evolution" ]]; then
          printf 'evolution\n'
        fi
        if [[ "${STUB_EVOLUTION_REDIS_RUNNING:-true}" == true && ! -e "$STUB_CAPTURE_DIR/stopped.evolution-redis" ]]; then
          printf 'evolution-redis\n'
        fi
      fi
      exit 0
      ;;
    *"exec -T app-redis redis-cli -t 2 ping"*)
      [[ "${STUB_APP_REDIS_PING_FAIL:-false}" == false ]] || exit 48
      printf 'PONG\n'
      exit 0
      ;;
    *"exec -T app-redis redis-cli INFO server"*)
      printf '# Server\r\nredis_version:7.4.2\r\n'
      exit 0
      ;;
    *"exec -T app-redis redis-cli --rdb -"*)
      printf '%s\n' "$*" >> "$STUB_CAPTURE_DIR/redis-rdb-capture.log"
      [[ "${STUB_REDIS_TRANSFER_FAIL:-false}" == false ]] || exit 49
      [[ "${STUB_REDIS_EMPTY_RDB:-false}" == false ]] || exit 0
      printf 'REDIS0009isolated-test-rdb-data'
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
      printf '%s\n' "$service" >> "$STUB_CAPTURE_DIR/started.services"
      if [[ "${STUB_START_FAIL_SERVICE:-}" == "$service" ]]; then
        exit 43
      fi
      rm -f "$STUB_CAPTURE_DIR/stopped.$service"
      exit 0
      ;;
    *"psql"*)
      [[ "${STUB_N8N_DATABASE_AVAILABLE:-true}" == true ]] || exit 1
      printf '1\n'
      exit 0
      ;;
    *"pg_dumpall"*)
      printf '%s\n' "$args" >> "$STUB_CAPTURE_DIR/globals.calls"
      [[ "${STUB_GLOBALS_STREAM_FAIL:-false}" == false ]] || exit 45
      printf 'stub globals\n'
      exit 0
      ;;
    *"pg_dump"*)
      printf '%s\n' "$args" >> "$STUB_CAPTURE_DIR/database-dump.calls"
      if [[ "${STUB_BLOCK_DUMP:-false}" == true ]]; then
        : > "$STUB_CAPTURE_DIR/dump-blocked"
        sleep "${STUB_BLOCK_SECONDS:-1}"
      fi
      [[ "${STUB_DUMP_FAIL:-false}" == false ]] || exit 44
      printf 'stub database dump\n'
      exit 0
      ;;
    *)
      printf 'unexpected compose invocation: %s\n' "$args" >&2
      exit 93
      ;;
  esac
fi
printf 'unexpected docker invocation: %s\n' "$*" >&2
exit 94
EOF
  cat > "$root/bin/chmod" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$#" == 2 && "$1" == 0644 ]] || exit 98
[[ "${STUB_REDIS_CHMOD_FAIL:-false}" == false ]] || exit 100
parent="${2%/*}"
case "$(uname -s)" in
  Darwin) parent_mode="$(stat -f '%Lp' "$parent")" ;;
  *) parent_mode="$(stat -c '%a' "$parent")" ;;
esac
[[ "$parent_mode" == 700 ]] || exit 99
/bin/chmod "$1" "$2"
printf 'chmod:%s\n' "$parent_mode" >> "$STUB_CAPTURE_DIR/redis-permission-order.log"
EOF
  cat > "$root/bin/restic" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
  printf '%s\n' "$*" >> "$STUB_RESTIC_LOG"
  case "${1:-}" in
  backup)
    cp "$2/manifest.txt" "$STUB_CAPTURE_DIR/manifest.txt"
    find "$2" -type f -exec basename {} \; | sort > "$STUB_CAPTURE_DIR/files.txt"
    python3 - "$2" <<'PY'
import hashlib
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
values = {}
for line in (root / "manifest.txt").read_text(encoding="utf-8").splitlines():
    key, value = line.split("=", 1)
    values[key] = value
assert values.get("manifest_version") == "3"
archives = {
    "caddy_data": "caddy_data.tar.gz",
    "caddy_config": "caddy_config.tar.gz",
    "evolution_redis_data": "evolution_redis_data.tar.gz",
    "n8n_data": "n8n_data.tar.gz",
}
for key, filename in archives.items():
    path = root / filename
    size_key = f"archive_{key}_size_bytes"
    hash_key = f"archive_{key}_sha256"
    if path.exists():
        data = path.read_bytes()
        assert values.get(size_key) == str(len(data))
        assert values.get(hash_key) == hashlib.sha256(data).hexdigest()
    else:
        assert size_key not in values and hash_key not in values
PY
    ;;
  check)
    if [[ "${STUB_RESTIC_CHECK_FAIL:-false}" == true ]]; then
      exit 42
    fi
    ;;
  *) exit 95 ;;
esac
EOF
  cat > "$root/bin/df" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$STUB_DF_LOG"
[[ "${STUB_DF_FAIL:-false}" == false ]] || exit 97
if [[ "${STUB_DF_MALFORMED:-false}" == true ]]; then
  printf 'not a valid filesystem measurement\n'
  exit 0
fi
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
printf '/dev/test 100000000 1 %s 1%% %s\n' \
  "${STUB_DF_AVAILABLE_KB:-100000000}" "${STUB_DF_MOUNT:-/test}"
EOF
  cat > "$root/bin/sleep" <<'EOF'
#!/usr/bin/env bash
if [[ "${STUB_REDIS_VALIDATION_PING_FAIL:-false}" == true ]]; then
  exit 0
fi
exec /bin/sleep "$@"
EOF
  chmod 700 "$root/bin/docker" "$root/bin/restic" "$root/bin/df" "$root/bin/sleep" "$root/bin/chmod" "$root/backup.sh"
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
    STUB_DF_LOG="$root/capture/df.log" \
    STUB_RESTIC_LOG="$root/capture/restic.log" \
    STUB_PROVIDER="$(sed -n 's/^WHATSAPP_PROVIDER=//p' "$root/project/production.env")" \
    "$@" bash "$root/backup.sh"
}

start_signal_backup() {
  local root="$1"
  shift
  (
    trap - INT TERM
    exec env \
      PATH="$root/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
      BACKUP_ENV_FILE="$root/config/backup.env" \
      STUB_DOCKER_LOG="$root/capture/docker.log" \
      STUB_CAPTURE_DIR="$root/capture" \
      STUB_DF_LOG="$root/capture/df.log" \
      STUB_PROVIDER="$(sed -n 's/^WHATSAPP_PROVIDER=//p' "$root/project/production.env")" \
      "$@" bash "$root/backup.sh"
  ) > "$root/capture/output.txt" 2>&1 &
  SIGNAL_BACKUP_PID="$!"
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
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  for volume in whatsapp-ip-agent-prod_caddy_data whatsapp-ip-agent-prod_caddy_config whatsapp-ip-agent-prod_n8n_data; do
    assert grep -qx "volume inspect $volume" "$root/capture/docker.log"
    assert grep -qx "$volume" "$root/capture/archive.volumes"
  done
  assert_not grep -qx 'volume inspect whatsapp-ip-agent-prod_evolution_redis_data' "$root/capture/docker.log"
  assert_not grep -Eq -- '-v whatsapp-ip-agent-prod_[^ ]+:/source:ro' "$root/capture/docker.log"
  assert grep -q -- '--mount type=volume,source=whatsapp-ip-agent-prod_caddy_data,target=/source,readonly' "$root/capture/docker.log"
}

test_disabled_backup() {
  local root chmod_line cp_line start_line
  root="$(make_fixture disabled false)"
  run_backup "$root"
  assert grep -qx 'manifest_version=3' "$root/capture/manifest.txt"
  assert grep -qx 'redis_artifact=app_redis.rdb' "$root/capture/manifest.txt"
  assert grep -qx 'redis_artifact_format=rdb' "$root/capture/manifest.txt"
  assert grep -qx 'redis_version=7.4.2' "$root/capture/manifest.txt"
  assert grep -qx 'redis_image=redis:7-alpine' "$root/capture/manifest.txt"
  assert grep -qx 'redis_image_id=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' "$root/capture/manifest.txt"
  assert grep -qx 'redis_artifact_size_bytes=31' "$root/capture/manifest.txt"
  assert grep -qx "redis_artifact_sha256=$(printf 'REDIS0009isolated-test-rdb-data' | openssl dgst -sha256 | awk '{print $NF}')" "$root/capture/manifest.txt"
  for key in caddy_data caddy_config; do
    assert grep -Eq "^archive_${key}_size_bytes=[1-9][0-9]*$" "$root/capture/manifest.txt"
    assert grep -Eq "^archive_${key}_sha256=[[:xdigit:]]{64}$" "$root/capture/manifest.txt"
  done
  assert_not grep -q '^archive_n8n_data_' "$root/capture/manifest.txt"
  assert_not grep -q '^archive_evolution_redis_data_' "$root/capture/manifest.txt"
  assert grep -qx 'app_redis.rdb' "$root/capture/files.txt"
  assert grep -q 'exec -T app-redis redis-cli --rdb -' "$root/capture/redis-rdb-capture.log"
  assert grep -qx 'chmod:700' "$root/capture/redis-permission-order.log"
  assert grep -qx 'cp' "$root/capture/redis-permission-order.log"
  assert grep -qx 'start' "$root/capture/redis-permission-order.log"
  chmod_line="$(grep -n '^chmod:' "$root/capture/redis-permission-order.log" | cut -d: -f1)"
  cp_line="$(grep -n '^cp$' "$root/capture/redis-permission-order.log" | cut -d: -f1)"
  start_line="$(grep -n '^start$' "$root/capture/redis-permission-order.log" | cut -d: -f1)"
  assert test "$chmod_line" -lt "$cp_line"
  assert test "$cp_line" -lt "$start_line"
  assert grep -q 'SELECT 1' "$root/capture/redis-validation-input.txt"
  assert grep -q 'INFO keyspace' "$root/capture/redis-validation-input.txt"
  assert grep -q 'DBSIZE' "$root/capture/redis-validation-input.txt"
  assert grep -q 'volume inspect --format' "$root/capture/docker.log"
  assert_not grep -Eq ' compose .* (stop|start) app-redis' "$root/capture/docker.log"
  assert grep -q '^rm -f bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb$' "$root/capture/docker.log"
  assert grep -qx 'n8n_backup=excluded' "$root/capture/manifest.txt"
  assert grep -qx 'n8n_exclusion=explicitly_disabled_by_configuration' "$root/capture/manifest.txt"
  assert test "$(grep -c '^n8n_database=' "$root/capture/manifest.txt" || true)" -eq 0
  assert test "$(grep -Ec '^n8n(\.dump|_data\.tar\.gz)$' "$root/capture/files.txt" || true)" -eq 0
  assert test "$(grep -Ec -- '--profile n8n| -d n8n |n8n_data' "$root/capture/docker.log" || true)" -eq 0
  assert_not grep -q 'backend-migrate\|evolution-db-init' "$root/capture/docker.log"
  assert_not grep -q 'volume rm' "$root/capture/docker.log"
}

test_app_redis_preflight_and_snapshot_failures() {
  local failure root status
  for failure in stopped unavailable volume-label wrong-mount collision transfer empty invalid validation-ping-timeout permission-failure copy-failure validation-command disk; do
    root="$(make_fixture "app-redis-$failure" false)"
    case "$failure" in
      stopped)
        if run_backup "$root" STUB_APP_REDIS_RUNNING=false > "$root/capture/output.txt" 2>&1; then
          fail "stopped app Redis service was accepted"
        else status="$?"; fi
        assert grep -q 'Required app Redis service or volume is unavailable or mismatched' "$root/capture/output.txt"
        ;;
      unavailable)
        if run_backup "$root" STUB_APP_REDIS_PING_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "unresponsive app Redis service was accepted"
        else status="$?"; fi
        assert grep -q 'Required app Redis service or volume is unavailable or mismatched' "$root/capture/output.txt"
        ;;
      volume-label)
        if run_backup "$root" STUB_APP_REDIS_LABELS=wrong_volume\|whatsapp-ip-agent-prod > "$root/capture/output.txt" 2>&1; then
          fail "incorrect Compose volume label was accepted"
        else status="$?"; fi
        assert grep -q 'Configured app Redis volume is not the expected Compose volume' "$root/capture/output.txt"
        ;;
      wrong-mount)
        if run_backup "$root" STUB_APP_REDIS_MOUNT=whatsapp-ip-agent-prod_other_data > "$root/capture/output.txt" 2>&1; then
          fail "incorrect app Redis /data mount was accepted"
        else status="$?"; fi
        assert grep -q 'app-redis /data volume does not match' "$root/capture/output.txt"
        ;;
      collision)
        if run_backup "$root" STUB_REDIS_VALIDATION_COLLISION=true > "$root/capture/output.txt" 2>&1; then
          fail "existing Redis validation container name was accepted"
        else status="$?"; fi
        assert grep -q 'Disposable Redis validation container name already exists' "$root/capture/output.txt"
        assert_not grep -q '^create --network none --name whatsapp-ip-redis-rdb-check-' "$root/capture/docker.log"
        assert_not grep -q 'rm -f bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' "$root/capture/docker.log"
        ;;
      transfer)
        if run_backup "$root" STUB_REDIS_TRANSFER_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "failed Redis RDB transfer returned success"
        else status="$?"; fi
        assert grep -q 'Could not capture the app Redis RDB snapshot' "$root/capture/output.txt"
        ;;
      empty)
        if run_backup "$root" STUB_REDIS_EMPTY_RDB=true > "$root/capture/output.txt" 2>&1; then
          fail "empty Redis RDB output returned success"
        else status="$?"; fi
        assert grep -q 'app Redis RDB snapshot is missing or empty' "$root/capture/output.txt"
        ;;
      invalid)
        if run_backup "$root" STUB_REDIS_VALIDATION_START_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "invalid Redis RDB returned success"
        else status="$?"; fi
        assert grep -q 'app Redis RDB snapshot failed isolated validation' "$root/capture/output.txt"
        ;;
      validation-ping-timeout)
        if run_backup "$root" STUB_REDIS_VALIDATION_PING_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "Redis that never became ready returned success"
        else status="$?"; fi
        assert grep -q 'Timed out waiting for disposable Redis readiness' "$root/capture/output.txt"
        ;;
      permission-failure)
        if run_backup "$root" STUB_REDIS_CHMOD_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "failed Redis artifact permission correction returned success"
        else status="$?"; fi
        assert_not grep -q '^cp ' "$root/capture/docker.log"
        assert_not grep -q '^start bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb$' "$root/capture/docker.log"
        ;;
      copy-failure)
        if run_backup "$root" STUB_REDIS_VALIDATION_COPY_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "failed disposable Redis RDB copy returned success"
        else status="$?"; fi
        assert grep -q 'app Redis RDB snapshot failed isolated validation' "$root/capture/output.txt"
        ;;
      validation-command)
        if run_backup "$root" STUB_REDIS_VALIDATION_COMMAND_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "failed Redis verification commands returned success"
        else status="$?"; fi
        assert grep -q 'app Redis RDB snapshot failed isolated validation' "$root/capture/output.txt"
        ;;
      disk)
        if run_backup "$root" STUB_DF_AVAILABLE_KB=1 > "$root/capture/output.txt" 2>&1; then
          fail "insufficient space for Redis snapshot returned success"
        else status="$?"; fi
        assert grep -q 'Insufficient free space on the backup temporary filesystem' "$root/capture/output.txt"
        assert test ! -e "$root/capture/redis-rdb-capture.log"
        ;;
    esac
    assert test "$status" -ne 0
    assert_not grep -Eq 'compose .* stop ' "$root/capture/docker.log"
    assert_not grep -Eq ' compose .* (stop|start) app-redis' "$root/capture/docker.log"
    assert_not grep -q 'backend-migrate\|evolution-db-init' "$root/capture/docker.log"
    assert_not grep -q 'volume rm' "$root/capture/docker.log"
    assert_not grep -q '^backup ' "$root/capture/restic.log"
    if [[ -e "$root/capture/redis-rdb-capture.log" ]]; then
      assert test ! -e "$root/capture/manifest.txt"
    fi
    if [[ "$failure" == invalid || "$failure" == validation-ping-timeout ||
      "$failure" == permission-failure || "$failure" == copy-failure ||
      "$failure" == validation-command ]]; then
      assert grep -q '^rm -f bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb$' "$root/capture/docker.log"
      assert test ! -e "$root/capture/files.txt"
    fi
  done
}

test_stale_app_redis_artifact_is_not_reused() {
  local root temporary_root expected_sha
  root="$(make_fixture stale-app-redis false)"
  temporary_root="$root/tmp"
  mkdir -p "$temporary_root"
  printf 'stale old RDB' > "$temporary_root/app_redis.rdb"
  expected_sha="$(printf 'REDIS0009isolated-test-rdb-data' | openssl dgst -sha256 | awk '{print $NF}')"
  run_backup "$root" TMPDIR="$temporary_root"
  assert grep -qx "redis_artifact_sha256=$expected_sha" "$root/capture/manifest.txt"
  assert grep -qx 'app_redis.rdb' "$root/capture/files.txt"
  assert grep -qx 'stale old RDB' "$temporary_root/app_redis.rdb"
  assert test -z "$(find "$temporary_root" -mindepth 1 -maxdepth 1 -name 'whatsapp-ip-backup.*' -print -quit)"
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
      volume) overrides=(STUB_MISSING_VOLUME=whatsapp-ip-agent-prod_n8n_data) ;;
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

test_missing_required_volumes_fail_before_service_changes() {
  local volume enabled provider root
  for volume in app_redis_data caddy_data caddy_config evolution_redis_data n8n_data; do
    enabled=false
    provider=meta
    case "$volume" in
      evolution_redis_data) provider=evolution ;;
      n8n_data) enabled=true ;;
    esac
    root="$(make_fixture "missing-$volume" "$enabled" "$provider")"
    if run_backup "$root" STUB_MISSING_VOLUME="whatsapp-ip-agent-prod_$volume" > "$root/capture/output.txt" 2>&1; then
      fail "missing required volume was accepted: $volume"
    fi
    assert grep -Fq "Required backup volume is missing or unavailable: whatsapp-ip-agent-prod_$volume" "$root/capture/output.txt"
    assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
    assert_not grep -Eq '^run ' "$root/capture/docker.log"
  done
}

test_conditional_volumes_are_not_preflighted() {
  local root
  root="$(make_fixture conditional-disabled false meta)"
  run_backup "$root" STUB_MISSING_VOLUME=whatsapp-ip-agent-prod_n8n_data
  assert_not grep -qx 'volume inspect whatsapp-ip-agent-prod_n8n_data' "$root/capture/docker.log"
  assert_not grep -qx 'volume inspect whatsapp-ip-agent-prod_evolution_redis_data' "$root/capture/docker.log"
  assert_not grep -qx 'whatsapp-ip-agent-prod_n8n_data' "$root/capture/measured.volumes"

  root="$(make_fixture conditional-evolution false evolution)"
  run_backup "$root" STUB_MISSING_VOLUME=whatsapp-ip-agent-prod_n8n_data
  assert grep -qx 'volume inspect whatsapp-ip-agent-prod_evolution_redis_data' "$root/capture/docker.log"
  assert_not grep -qx 'volume inspect whatsapp-ip-agent-prod_n8n_data' "$root/capture/docker.log"
  assert grep -qx 'whatsapp-ip-agent-prod_evolution_redis_data' "$root/capture/measured.volumes"
  assert_not grep -qx 'whatsapp-ip-agent-prod_n8n_data' "$root/capture/measured.volumes"
  assert grep -qx 'whatsapp-ip-agent-prod_evolution_redis_data' "$root/capture/archive.volumes"
}

test_disk_space_preflight_uses_temporary_filesystem_and_selected_inputs() {
  local root temporary_root
  root="$(make_fixture disk-space-selected false evolution)"
  temporary_root="$root/custom-tmp"
  mkdir -p "$temporary_root"
  run_backup "$root" TMPDIR="$temporary_root" STUB_DF_AVAILABLE_KB=12000000

  assert grep -Fq -- "-Pk $temporary_root/whatsapp-ip-backup." "$root/capture/df.log"
  assert grep -qx 'whatsapp-ip-agent-prod_caddy_data' "$root/capture/measured.volumes"
  assert grep -qx 'whatsapp-ip-agent-prod_caddy_config' "$root/capture/measured.volumes"
  assert grep -qx 'whatsapp-ip-agent-prod_evolution_redis_data' "$root/capture/measured.volumes"
  assert_not grep -qx 'whatsapp-ip-agent-prod_n8n_data' "$root/capture/measured.volumes"
  assert grep -q 'pg_database_size(current_database()).*whatsapp_agent' "$root/capture/docker.log"
  assert grep -q 'pg_database_size(current_database()).*evolution' "$root/capture/docker.log"
  assert_not grep -q 'pg_database_size(current_database()).*n8n' "$root/capture/docker.log"
  assert grep -q 'tar -cf - -C /source .' "$root/capture/docker.log"
}

test_disk_space_preflight_includes_enabled_n8n_resources() {
  local root
  root="$(make_fixture disk-space-n8n-enabled true meta)"
  run_backup "$root" STUB_DF_AVAILABLE_KB=12000000

  assert grep -q 'pg_database_size(current_database()).*n8n' "$root/capture/docker.log"
  assert grep -qx 'whatsapp-ip-agent-prod_n8n_data' "$root/capture/measured.volumes"
  assert grep -qx 'whatsapp-ip-agent-prod_n8n_data' "$root/capture/archive.volumes"
}

test_insufficient_disk_space_aborts_before_stopping_services_or_archiving() {
  local root status
  root="$(make_fixture disk-space-insufficient false evolution)"
  if run_backup "$root" STUB_DF_AVAILABLE_KB=1 > "$root/capture/output.txt" 2>&1; then
    fail "insufficient temporary disk space returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q 'Insufficient free space on the backup temporary filesystem' "$root/capture/output.txt"
  assert grep -q 'Backup failed stage=disk_space_preflight exit_status=1' "$root/capture/output.txt"
  assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
  assert_not grep -q 'tar -czf' "$root/capture/docker.log"
  assert test "$(grep -c 'pg_dumpall --globals-only' "$root/capture/docker.log")" -eq 1
}

test_missing_or_malformed_filesystem_measurements_fail_safely() {
  local mode root status
  for mode in missing malformed; do
    root="$(make_fixture "disk-space-$mode" false meta)"
    if [[ "$mode" == missing ]]; then
      if run_backup "$root" STUB_DF_FAIL=true > "$root/capture/output.txt" 2>&1; then
        fail "missing filesystem measurement returned success"
      else
        status="$?"
      fi
    else
      if run_backup "$root" STUB_DF_MALFORMED=true > "$root/capture/output.txt" 2>&1; then
        fail "malformed filesystem measurement returned success"
      else
        status="$?"
      fi
    fi
    assert test "$status" -eq 1
    assert grep -q 'Backup failed stage=disk_space_preflight exit_status=1' "$root/capture/output.txt"
    assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
    assert_not grep -q 'tar -czf' "$root/capture/docker.log"
  done
}

test_disk_space_measurement_failures_abort_cleanly() {
  local failure root status temporary_root
  for failure in database globals volume; do
    root="$(make_fixture "disk-space-$failure-failure" false evolution)"
    temporary_root="$root/tmp"
    mkdir -p "$temporary_root"

    case "$failure" in
      database)
        if run_backup "$root" TMPDIR="$temporary_root" STUB_DATABASE_SIZE_FAIL=evolution > "$root/capture/output.txt" 2>&1; then
          fail "database-size measurement failure returned success"
        else
          status="$?"
        fi
        assert grep -q 'Could not estimate an included PostgreSQL dump size.' "$root/capture/output.txt"
        ;;
      globals)
        if run_backup "$root" TMPDIR="$temporary_root" STUB_GLOBALS_STREAM_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "globals stream measurement failure returned success"
        else
          status="$?"
        fi
        assert grep -q 'Could not estimate the PostgreSQL globals dump size.' "$root/capture/output.txt"
        ;;
      volume)
        if run_backup "$root" TMPDIR="$temporary_root" STUB_VOLUME_TAR_FAIL=whatsapp-ip-agent-prod_evolution_redis_data > "$root/capture/output.txt" 2>&1; then
          fail "volume tar-stream measurement failure returned success"
        else
          status="$?"
        fi
        assert grep -q 'Could not estimate an included Docker volume archive size.' "$root/capture/output.txt"
        ;;
    esac

    assert test "$status" -eq 1
    assert grep -q 'Backup failed stage=disk_space_preflight exit_status=1' "$root/capture/output.txt"
    assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
    assert_not grep -q 'pg_dump --format=custom' "$root/capture/docker.log"
    assert_not grep -q 'tar -czf' "$root/capture/docker.log"
    assert test ! -e "$root/capture/database-dump.calls"
    if [[ "$failure" == database ]]; then
      assert test ! -e "$root/capture/globals.calls"
    else
      assert test "$(wc -l < "$root/capture/globals.calls")" -eq 1
    fi
    assert test -z "$(find "$temporary_root" -mindepth 1 -maxdepth 1 -name 'whatsapp-ip-backup.*' -print -quit)"
    assert test -z "$(find "$root" -mindepth 1 -maxdepth 3 \( -name '*.dump' -o -name '*.tar.gz' \) -print -quit)"
  done
}

test_disk_space_reserve_is_configurable_and_validated() {
  local root status
  root="$(make_fixture disk-space-reserve-default-value false meta)"
  if run_backup "$root" STUB_DF_AVAILABLE_KB=5000000 > "$root/capture/output.txt" 2>&1; then
    fail "default 5 GiB safety reserve was not enforced"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q 'required 10739434650 bytes' "$root/capture/output.txt"
  assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"

  root="$(make_fixture disk-space-reserve-default false meta)"
  if run_backup "$root" STUB_DF_AVAILABLE_KB=10000000 BACKUP_DISK_SPACE_RESERVE_BYTES=6442450944 > "$root/capture/output.txt" 2>&1; then
    fail "configured reserve larger than available space was accepted"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q 'Backup failed stage=disk_space_preflight exit_status=1' "$root/capture/output.txt"
  assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"

  root="$(make_fixture disk-space-reserve-custom false meta)"
  run_backup "$root" STUB_DF_AVAILABLE_KB=12000000 BACKUP_DISK_SPACE_RESERVE_BYTES=1024 > "$root/capture/output.txt" 2>&1
  assert test -f "$root/capture/manifest.txt"

  root="$(make_fixture redis-reserve-custom false meta)"
  run_backup "$root" STUB_DF_AVAILABLE_KB=6000000 BACKUP_APP_REDIS_RDB_RESERVE_BYTES=1024 > "$root/capture/output.txt" 2>&1
  assert test -f "$root/capture/manifest.txt"

  root="$(make_fixture redis-reserve-invalid false meta)"
  if run_backup "$root" BACKUP_APP_REDIS_RDB_RESERVE_BYTES=not-a-number > "$root/capture/output.txt" 2>&1; then
    fail "malformed Redis RDB reserve was accepted"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q 'BACKUP_APP_REDIS_RDB_RESERVE_BYTES must be a non-negative integer' "$root/capture/output.txt"
  assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
  assert test ! -e "$root/capture/redis-rdb-capture.log"

  root="$(make_fixture disk-space-reserve-invalid false meta)"
  if run_backup "$root" BACKUP_DISK_SPACE_RESERVE_BYTES=not-a-number > "$root/capture/output.txt" 2>&1; then
    fail "malformed disk-space reserve was accepted"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q 'BACKUP_DISK_SPACE_RESERVE_BYTES must be a non-negative integer' "$root/capture/output.txt"
  assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
}

test_pre_stopped_services_are_not_started() {
  local root
  root="$(make_fixture pre-stopped false evolution)"
  run_backup "$root" \
    STUB_CADDY_RUNNING=false \
    STUB_EVOLUTION_RUNNING=false \
    STUB_EVOLUTION_REDIS_RUNNING=false
  assert_not grep -Eq ' compose .* (stop|start) (caddy|evolution|evolution-redis)$' "$root/capture/docker.log"
  assert test ! -s "$root/capture/started.services"
}

test_docker_state_query_failure_aborts_safely() {
  local root status
  root="$(make_fixture state-query-failure false meta)"
  if run_backup "$root" STUB_PS_FAIL_CADDY=true > "$root/capture/output.txt" 2>&1; then
    fail "Docker service-state query failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q 'Could not determine whether service is running: caddy' "$root/capture/output.txt"
  assert_not grep -Eq ' compose .* stop ' "$root/capture/docker.log"
  assert_not grep -q '^start cadd1234567890abcdef$' "$root/capture/docker.log"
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
  assert_not grep -q '^start cadd1234567890abcdef$' "$root/capture/docker.log"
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
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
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
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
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
    if [[ "$service" == caddy ]]; then
      assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
    else
      assert test "$(grep -c " start $service\$" "$root/capture/docker.log")" -eq 1
    fi
  done
}

test_successful_evolution_path_starts_each_stopped_service_once() {
  local root
  root="$(make_fixture successful-evolution false evolution)"
  run_backup "$root"

  for service in caddy evolution-redis evolution; do
    if [[ "$service" == caddy ]]; then
      assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
    else
      assert test "$(grep -c " start $service\$" "$root/capture/docker.log")" -eq 1
    fi
  done
  printf 'caddy\nevolution-redis\nevolution\n' > "$root/capture/expected-start-order.txt"
  assert cmp -s "$root/capture/expected-start-order.txt" "$root/capture/started.services"
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c '^inspect --format {{.State.Running}} cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  assert_not grep -q 'compose .* start caddy' "$root/capture/docker.log"
  assert_not grep -q 'backend-migrate' "$root/capture/docker.log"
}

test_sigint_and_sigterm_restore_services_once() {
  local signal expected root pid status attempt
  for signal in INT TERM; do
    root="$(make_fixture "signal-$signal" false evolution)"
    set -m
    start_signal_backup "$root" STUB_BLOCK_DUMP=true STUB_BLOCK_SECONDS=2
    pid="$SIGNAL_BACKUP_PID"
    for ((attempt = 0; attempt < 100; attempt++)); do
      [[ -e "$root/capture/dump-blocked" ]] && break
      sleep 0.05
    done
    assert test -e "$root/capture/dump-blocked"
    kill -s "$signal" "$pid"
    if wait "$pid"; then
      fail "backup returned success after SIG$signal"
    else
      status="$?"
    fi
    set +m
    expected=130
    [[ "$signal" == TERM ]] && expected=143
    assert test "$status" -eq "$expected"
    for service in caddy evolution-redis evolution; do
      if [[ "$service" == caddy ]]; then
        assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
      else
        assert test "$(grep -c " start $service\$" "$root/capture/docker.log")" -eq 1
      fi
    done
    printf 'caddy\nevolution-redis\nevolution\n' > "$root/capture/expected-start-order.txt"
    assert cmp -s "$root/capture/expected-start-order.txt" "$root/capture/started.services"
    assert grep -q "Backup interrupted by SIG$signal" "$root/capture/output.txt"
  done
}

test_caddy_recovery_failure_is_reported_once() {
  local root status
  root="$(make_fixture restart-failure false evolution)"
  if run_backup "$root" STUB_START_FAIL_SERVICE=caddy > "$root/capture/output.txt" 2>&1; then
    fail "service restart failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c 'compose .* start caddy' "$root/capture/docker.log" || true)" -eq 0
  assert grep -q 'Failed to restart backup-paused service: caddy' "$root/capture/output.txt"
  assert grep -q 'Backup failed stage=service_recovery exit_status=1' "$root/capture/output.txt"
}

test_caddy_running_state_is_verified() {
  local root status
  root="$(make_fixture caddy-verification-failure false meta)"
  if run_backup "$root" STUB_CADDY_VERIFY_FAIL=true > "$root/capture/output.txt" 2>&1; then
    fail "Caddy verification failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  assert test "$(grep -c '^inspect --format {{.State.Running}} cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  assert grep -q 'Failed to verify backup-paused service is running: caddy' "$root/capture/output.txt"
  assert_not grep -q 'compose .* start caddy' "$root/capture/docker.log"
}

test_backup_failure_status_survives_cleanup_failure() {
  local root status
  root="$(make_fixture backup-and-cleanup-failure false evolution)"
  if run_backup "$root" STUB_DUMP_FAIL=true STUB_START_FAIL_SERVICE=caddy > "$root/capture/output.txt" 2>&1; then
    fail "dump failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 44
  assert test "$(grep -c '^start cadd1234567890abcdef$' "$root/capture/docker.log")" -eq 1
  assert grep -q 'Failed to restart backup-paused service: caddy' "$root/capture/output.txt"
  assert grep -q 'Preserving the original backup failure status.' "$root/capture/output.txt"
  assert grep -q 'Backup failed stage=application_database_dump exit_status=44' "$root/capture/output.txt"
}

test_evolution_waits_for_redis_recovery() {
  local root status
  root="$(make_fixture evolution-redis-restart-failure false evolution)"
  if run_backup "$root" STUB_START_FAIL_SERVICE=evolution-redis > "$root/capture/output.txt" 2>&1; then
    fail "Evolution Redis restart failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert test "$(grep -c ' start evolution-redis$' "$root/capture/docker.log")" -eq 1
  assert_not grep -q ' start evolution$' "$root/capture/docker.log"
  assert grep -q 'Skipping Evolution restart because its Redis dependency did not restart.' "$root/capture/output.txt"
}

test_diagnostics_are_stage_specific_and_secret_safe() {
  local root status
  root="$(make_fixture safe-diagnostics false meta)"
  if run_backup "$root" STUB_DUMP_FAIL=true > "$root/capture/output.txt" 2>&1; then
    fail "simulated database dump failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 44
  assert grep -q 'Backup failed stage=application_database_dump exit_status=44' "$root/capture/output.txt"
  assert_not grep -Eq 'test-only-password|test-user|RESTIC_|AWS_|DATABASE_URL|api[_-]?key' "$root/capture/output.txt"
}

test_no_restic_retention_deletion_is_introduced() {
  assert_not grep -Eq '(^|[[:space:]])(forget|prune)([[:space:]]|$)' "$script_source"
  assert_not grep -Eq 'docker[[:space:]]+volume[[:space:]]+rm' "$script_source"
}

test_enabled_backup
test_disabled_backup
test_app_redis_preflight_and_snapshot_failures
test_stale_app_redis_artifact_is_not_reused
test_failed_restic_check_fails_backup
test_missing_and_invalid_values_fail_closed
test_unavailable_resources_fail_before_service_changes
test_missing_required_volumes_fail_before_service_changes
test_conditional_volumes_are_not_preflighted
test_disk_space_preflight_uses_temporary_filesystem_and_selected_inputs
test_disk_space_preflight_includes_enabled_n8n_resources
test_insufficient_disk_space_aborts_before_stopping_services_or_archiving
test_missing_or_malformed_filesystem_measurements_fail_safely
test_disk_space_measurement_failures_abort_cleanly
test_disk_space_reserve_is_configurable_and_validated
test_pre_stopped_services_are_not_started
test_docker_state_query_failure_aborts_safely
test_first_stop_failure_does_not_start_unstopped_services
test_partial_stop_failure_restarts_service
test_later_stop_failure_recovers_only_reached_services
test_redis_stop_failure_restarts_redis_and_prior_services
test_successful_evolution_path_starts_each_stopped_service_once
test_sigint_and_sigterm_restore_services_once
test_caddy_recovery_failure_is_reported_once
test_caddy_running_state_is_verified
test_backup_failure_status_survives_cleanup_failure
test_evolution_waits_for_redis_recovery
test_diagnostics_are_stage_specific_and_secret_safe
test_no_restic_retention_deletion_is_introduced
printf 'All n8n backup toggle tests passed.\n'
