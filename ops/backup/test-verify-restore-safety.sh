#!/usr/bin/env bash
set -Eeuo pipefail

script_source="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/verify-restore.sh"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-verify-safety.XXXXXX")"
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
  local root="$test_root/$name"
  mkdir -p "$root/bin" "$root/config" "$root/tmp" "$root/capture" "$root/victim"
  cp "$script_source" "$root/verify-restore.sh"
  cp "$(dirname "$script_source")/backup-manifest.sh" "$root/backup-manifest.sh"
  printf 'do not remove\n' > "$root/victim/keep.txt"
  printf 'test-only-password\n' > "$root/config/restic-password"
  cat > "$root/config/shared.env" <<EOF
RESTIC_REPOSITORY=unused://test-only
RESTIC_PASSWORD_FILE=$root/config/restic-password
BACKUP_RESTIC_BIN=$root/bin/restic
EOF
  cat > "$root/config/staging.env" <<EOF
BACKUP_ENV_FILE=$root/config/shared.env
EOF
  chmod 600 "$root/config/restic-password" "$root/config/shared.env" "$root/config/staging.env"

  cat > "$root/bin/restic" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$STUB_RESTIC_LOG"
  write_redis_manifest_field() {
    local field="$1"
    local value="$2"
    [[ "${STUB_REDIS_MISSING_FIELD:-}" != "$field" ]] || return 0
    if [[ "${STUB_REDIS_INVALID_FIELD:-}" == "$field" ]]; then
      case "$field" in
        redis_artifact) value="../app_redis.rdb" ;;
        redis_artifact_format) value="unknown" ;;
        redis_version) value="invalid" ;;
        redis_image) value="redis:latest" ;;
        redis_image_id) value="not-an-image-id" ;;
        redis_artifact_size_bytes) value="0" ;;
        redis_artifact_sha256) value="invalid" ;;
      esac
    fi
    printf '%s=%s\n' "$field" "$value"
  }
  case "${1:-}" in
  restore)
    target=
    while (($#)); do
      if [[ "$1" == --target ]]; then
        target="$2"
        shift 2
      else
        shift
      fi
    done
    [[ -n "$target" ]] || exit 81
    if [[ "${STUB_SWAP_WORKDIR_FOR_SYMLINK:-false}" == true ]]; then
      rmdir "$target"
      ln -s "$STUB_VICTIM_DIR" "$target"
      exit 42
    fi
    if [[ "${STUB_SWAP_WORKDIR_FOR_DIRECTORY:-false}" == true ]]; then
      mv "$target" "$target.original"
      mkdir "$target"
      printf 'replacement directory\n' > "$target/keep.txt"
      exit 42
    fi
    mkdir -p "$target/snapshot"
    if [[ "${STUB_MANIFEST_VERSION:-1}" != 1 ]]; then
      printf 'REDIS0009test-rdb-data' > "$target/snapshot/app_redis.rdb"
      rdb_size="$(wc -c < "$target/snapshot/app_redis.rdb" | tr -d '[:space:]')"
      rdb_sha="$(openssl dgst -sha256 "$target/snapshot/app_redis.rdb" | awk '{print $NF}')"
      [[ "${STUB_REDIS_MISSING_ARTIFACT:-false}" == false ]] || rm -f "$target/snapshot/app_redis.rdb"
      [[ "${STUB_REDIS_BAD_CHECKSUM:-false}" == false ]] || rdb_sha="$(printf '0%.0s' {1..64})"
      manifest_version="${STUB_MANIFEST_VERSION}"
    else
      manifest_version=""
    fi
    {
      if [[ -n "$manifest_version" ]]; then
        printf 'manifest_version=%s\n' "$manifest_version"
        write_redis_manifest_field redis_artifact app_redis.rdb
        write_redis_manifest_field redis_artifact_format rdb
        write_redis_manifest_field redis_version 7.4.2
        write_redis_manifest_field redis_image redis:7-alpine
        write_redis_manifest_field redis_image_id sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        write_redis_manifest_field redis_artifact_size_bytes "${STUB_REDIS_BAD_SIZE:-$rdb_size}"
        write_redis_manifest_field redis_artifact_sha256 "$rdb_sha"
      fi
      cat <<'MANIFEST'
created_at_utc=20261104T100000Z
compose_file=docker-compose.prod.yml
whatsapp_provider=meta
git_revision=0123456789abcdef
app_database=whatsapp_agent
evolution_database=evolution
n8n_backup=excluded
n8n_exclusion=explicitly_disabled_by_configuration
MANIFEST
    } > "$target/snapshot/manifest.txt"
    : > "$target/snapshot/globals.sql"
    : > "$target/snapshot/application.dump"
    mkdir -p "$target/archive-data"
    printf 'archive fixture\n' > "$target/archive-data/fixture.txt"
    tar -czf "$target/snapshot/caddy_data.tar.gz" -C "$target/archive-data" .
    tar -czf "$target/snapshot/caddy_config.tar.gz" -C "$target/archive-data" .
    if [[ "$manifest_version" == 3 ]]; then
      for archive in caddy_data caddy_config; do
        artifact="$target/snapshot/$archive.tar.gz"
        size="$(wc -c < "$artifact" | tr -d '[:space:]')"
        sha="$(openssl dgst -sha256 "$artifact" | awk '{print $NF}')"
        printf 'archive_%s_size_bytes=%s\n' "$archive" "$size" \
          >> "$target/snapshot/manifest.txt"
        printf 'archive_%s_sha256=%s\n' "$archive" "$sha" \
          >> "$target/snapshot/manifest.txt"
      done
    fi
    [[ "${STUB_RESTIC_RESTORE_FAIL:-false}" == false ]] || exit 42
    ;;
  snapshots)
    exit 0
    ;;
  *) exit 82 ;;
esac
EOF

  cat > "$root/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" | sed 's/-e POSTGRES_PASSWORD=[^ ]*/-e POSTGRES_PASSWORD=[redacted]/' >> "$STUB_DOCKER_LOG"
case "${1:-}" in
  image)
    [[ "${2:-}" == inspect ]] || exit 83
    if [[ "${3:-}" == sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa &&
      "${STUB_REDIS_IMAGE_MISSING:-false}" == true ]]; then
      exit 83
    fi
    [[ "${3:-}" == postgres:16-alpine ||
      "${3:-}" == sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ]] || exit 83
    ;;
  ps)
    [[ "${2:-}" == -a && "${3:-}" == --format ]] || exit 84
    if [[ "${STUB_REDIS_CONTAINER_COLLISION:-false}" == true ]]; then
      printf '%s\n' "whatsapp-ip-redis-restore-check-$(cat "$STUB_VERIFIER_PID_FILE")"
    fi
    if [[ "${STUB_CONTAINER_COLLISION:-false}" == true ]]; then
      verifier_pid="$(cat "$STUB_VERIFIER_PID_FILE")"
      printf 'whatsapp-ip-restore-check-%s\n' "$verifier_pid"
    fi
    ;;
  create)
    [[ "$*" == *"--network none"* ]] || exit 85
    [[ "$*" != *" -v "* && "$*" != *"--mount"* ]] || exit 86
    if [[ "$*" == *"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"* ]]; then
      [[ "$*" == *"redis-server --dir /tmp"* && "$*" == *"--appendonly no"* &&
        "$*" == *"--save "* ]] || exit 85
      printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
    else
      printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
    fi
    ;;
  start)
    if [[ "${2:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
      printf 'start\n' >> "$STUB_REDIS_PERMISSION_ORDER"
      [[ "${STUB_REDIS_START_FAIL:-false}" == false ]] || exit 88
    else
      [[ "${2:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef ]] || exit 87
      [[ "${STUB_CONTAINER_START_FAIL:-false}" == false ]] || exit 88
    fi
    ;;
  exec)
    if [[ "${2:-}" == -i &&
      "${3:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
      shift 3
      [[ "${1:-}" == redis-cli && "${2:-}" == -e ]] || exit 91
      printf '%s\n' "$*" > "$STUB_REDIS_COMMANDS"
      cat > "$STUB_REDIS_INPUT"
      [[ "${STUB_REDIS_COMMAND_FAIL:-false}" == false ]] || exit 94
      exit 0
    fi
    if [[ "${2:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
      shift 2
      if [[ "${1:-}" == redis-cli && "${2:-}" == -t &&
        "${3:-}" == 1 && "${4:-}" == ping ]]; then
        [[ "${STUB_REDIS_PING_FAIL:-false}" == false ]] || exit 93
        printf 'PONG\n'
      else
        exit 91
      fi
      exit 0
    fi
    [[ "${2:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef ]] || exit 91
    if [[ "${3:-}" == pg_isready ]]; then
      [[ "$*" == *"pg_isready -h 127.0.0.1 -U restore_admin -d postgres" ]] || exit 95
      printf '%s\n' "$*" >> "$STUB_PG_READINESS_LOG"
      exit 0
    fi
    if [[ "${STUB_PG_VERIFY_FAIL:-false}" == true &&
      "$*" == *'SELECT count(*) FROM "conversations"'* ]]; then
      exit 86
    fi
    ;;
  cp)
    if [[ "${3:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:* ]]; then
      [[ "${3:-}" == *:/tmp/app_redis.rdb ]] || exit 92
      case "$(uname -s)" in
        Darwin) mode="$(stat -f '%Lp' "$2")" ;;
        *) mode="$(stat -c '%a' "$2")" ;;
      esac
      [[ "$mode" == 644 ]] || exit 93
      printf 'cp\n' >> "$STUB_REDIS_PERMISSION_ORDER"
      printf '%s\n' "$*" >> "$STUB_REDIS_COPY_LOG"
      exit 0
    fi
    [[ "${3:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef:* ]] || exit 92
    ;;
  rm)
    [[ "${2:-}" == -f ]] || exit 89
    if [[ "${3:-}" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
      [[ "${STUB_REDIS_REMOVE_FAIL:-false}" == false ]] || exit 90
      printf '%s\n' "$3" >> "$STUB_REMOVED_REDIS_IDS"
      exit 0
    fi
    [[ "${3:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef ]] || exit 89
    [[ "${STUB_PG_REMOVE_FAIL:-false}" == false ]] || exit 90
    printf '%s\n' "$3" >> "$STUB_REMOVED_CONTAINER_IDS"
    ;;
  *) exit 90 ;;
esac
EOF
  cat > "$root/bin/chmod" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$#" == 2 && "$1" == 0644 ]] || exit 94
[[ "${STUB_REDIS_CHMOD_FAIL:-false}" == false ]] || exit 96
parent="${2%/*}"
case "$(uname -s)" in
  Darwin) parent_mode="$(stat -f '%Lp' "$parent")" ;;
  *) parent_mode="$(stat -c '%a' "$parent")" ;;
esac
[[ "$parent_mode" == 700 ]] || exit 95
/bin/chmod "$1" "$2"
printf 'chmod:%s\n' "$parent_mode" >> "$STUB_REDIS_PERMISSION_ORDER"
EOF
  cat > "$root/bin/rm" <<'EOF'
  #!/usr/bin/env bash
  if [[ "${STUB_FAIL_WORKSPACE_RM:-false}" == true &&
    "${1:-}" == -rf && "${2:-}" == -- &&
    "${3:-}" == "$STUB_TMPDIR_CANONICAL"/whatsapp-ip-restore-check.* ]]; then
  exit 91
fi
exec /bin/rm "$@"
EOF
  chmod 700 "$root/bin/restic" "$root/bin/docker" "$root/bin/chmod" "$root/bin/rm" "$root/verify-restore.sh"
  printf '%s\n' "$root"
}

run_verifier() {
  local root="$1"
  shift
  local pid_file="$root/capture/verifier.pid"
  (
    exec /bin/sh -c '
      pid_file="$1"
      shift
      printf "%s\n" "$$" > "$pid_file"
      exec env "$@"
    ' verifier-launch "$pid_file" \
      PATH="$root/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
      HOME="$root" \
      TMPDIR="$root/tmp" \
      STUB_TMPDIR_CANONICAL="$(cd -P "$root/tmp" && pwd -P)" \
      VERIFY_CONFIG_FILE="$root/config/staging.env" \
      VERIFY_SNAPSHOT=f554c3f7 \
      STUB_DOCKER_LOG="$root/capture/docker.log" \
      STUB_RESTIC_LOG="$root/capture/restic.log" \
      STUB_REMOVED_CONTAINER_IDS="$root/capture/removed-container-ids" \
      STUB_REMOVED_REDIS_IDS="$root/capture/removed-redis-ids" \
      STUB_REDIS_COMMANDS="$root/capture/redis-commands.txt" \
      STUB_REDIS_INPUT="$root/capture/redis-input.txt" \
      STUB_REDIS_COPY_LOG="$root/capture/redis-copy.log" \
      STUB_PG_READINESS_LOG="$root/capture/pg-readiness.log" \
      STUB_REDIS_PERMISSION_ORDER="$root/capture/redis-permission-order.log" \
      STUB_VERIFIER_PID_FILE="$pid_file" \
      STUB_VICTIM_DIR="$root/victim" \
      "$@" \
      bash "$root/verify-restore.sh"
  )
}

test_container_name_collision_does_not_remove_existing_container() {
  local root status create_count
  root="$(make_fixture collision)"
  if run_verifier "$root" STUB_CONTAINER_COLLISION=true > "$root/capture/output.txt" 2>&1; then
    fail "container-name collision returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  if ! grep -q 'Disposable container name already exists' "$root/capture/output.txt"; then
    cat "$root/capture/output.txt" >&2
    fail "expected name-collision refusal"
  fi
  assert grep -q '^ps -a --format {{.Names}}$' "$root/capture/docker.log"
  assert grep -q '^restore f554c3f7 --tag whatsapp-ip-agent --target ' "$root/capture/restic.log"
  create_count="$(grep -c '^create ' "$root/capture/docker.log" || true)"
  assert test "$create_count" -eq 0
  assert test ! -e "$root/capture/removed-container-ids"
  assert test -f "$root/victim/keep.txt"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_cleanup_removes_only_owned_container_id() {
  local root status
  root="$(make_fixture owned-container)"
  if run_verifier "$root" STUB_CONTAINER_START_FAIL=true > "$root/capture/output.txt" 2>&1; then
    fail "simulated disposable-container start failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 1
  assert grep -q '^restore f554c3f7 --tag whatsapp-ip-agent --target ' "$root/capture/restic.log"
  assert grep -q '^create --network none --name whatsapp-ip-restore-check-' "$root/capture/docker.log"
  assert grep -qx 'rm -f 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' "$root/capture/docker.log"
  assert grep -qx '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' "$root/capture/removed-container-ids"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_cleanup_refuses_replaced_temporary_directory() {
  local root status replaced_path
  root="$(make_fixture unsafe-temp)"
  if run_verifier "$root" STUB_SWAP_WORKDIR_FOR_SYMLINK=true > "$root/capture/output.txt" 2>&1; then
    fail "simulated restore failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert grep -q 'Refusing to remove an unvalidated temporary restore directory.' "$root/capture/output.txt"
  assert test -f "$root/victim/keep.txt"
  assert grep -qx 'do not remove' "$root/victim/keep.txt"
  replaced_path="$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
  assert test -n "$replaced_path"
  assert test -L "$replaced_path"
  assert test ! -e "$root/capture/removed-container-ids"
}

test_cleanup_refuses_replaced_directory() {
  local root status replacement
  root="$(make_fixture replaced-temp)"
  if run_verifier "$root" STUB_SWAP_WORKDIR_FOR_DIRECTORY=true > "$root/capture/output.txt" 2>&1; then
    fail "simulated restore failure returned success"
  else
    status="$?"
  fi
  assert test "$status" -eq 42
  assert grep -q 'Refusing to remove an unvalidated temporary restore directory.' "$root/capture/output.txt"
  replacement="$(find "$root/tmp" -mindepth 1 -maxdepth 1 -type d \
    -name 'whatsapp-ip-restore-check.*' ! -name '*.original' -print -quit)"
  assert test -f "$replacement/keep.txt"
  assert grep -qx 'replacement directory' "$replacement/keep.txt"
}

test_successful_verification_cleans_up_owned_resources() {
  local root
  root="$(make_fixture successful)"
  if ! run_verifier "$root" > "$root/capture/output.txt" 2>&1; then
    cat "$root/capture/output.txt" >&2
    cat "$root/capture/restic.log" "$root/capture/docker.log" >&2
    fail "isolated successful verification failed"
  fi
  assert grep -q 'passed: f554c3f7' "$root/capture/output.txt"
  assert grep -q '^restore f554c3f7 --tag whatsapp-ip-agent --target ' "$root/capture/restic.log"
  assert grep -q '^snapshots --tag whatsapp-ip-agent --latest 1$' "$root/capture/restic.log"
  assert grep -q '^create --network none --name whatsapp-ip-restore-check-' "$root/capture/docker.log"
  assert grep -q '^exec 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef pg_isready -h 127.0.0.1 -U restore_admin -d postgres$' \
    "$root/capture/docker.log"
  assert_not grep -q 'pg_isready -U restore_admin -d postgres$' "$root/capture/docker.log"
  assert grep -qx 'exec 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef pg_isready -h 127.0.0.1 -U restore_admin -d postgres' \
    "$root/capture/pg-readiness.log"
  assert grep -qx '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' "$root/capture/removed-container-ids"
  assert grep -q 'Redis RDB verification: skipped (manifest v1; Redis RDB metadata unavailable)' "$root/capture/output.txt"
  assert test ! -e "$root/capture/removed-redis-ids"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_version_two_snapshot_restores_in_isolated_redis() {
  local root chmod_line cp_line start_line
  root="$(make_fixture redis-version-two)"
  if ! run_verifier "$root" STUB_MANIFEST_VERSION=2 > "$root/capture/output.txt" 2>&1; then
    cat "$root/capture/output.txt" "$root/capture/docker.log" >&2
    fail "valid version 2 snapshot failed Redis verification"
  fi
  if ! grep -q 'Redis RDB verification: passed' "$root/capture/output.txt"; then
    cat "$root/capture/output.txt" >&2
    fail "version 2 manifest did not trigger Redis verification"
  fi
  assert grep -q '^create --network none --name whatsapp-ip-redis-restore-check-.*sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa redis-server --dir /tmp' "$root/capture/docker.log"
  assert grep -q '^image inspect sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$' \
    "$root/capture/docker.log"
  assert grep -q '^create --network none --name whatsapp-ip-restore-check-' "$root/capture/docker.log"
  assert grep -q -- '--appendonly no' "$root/capture/docker.log"
  assert grep -q -- '--save ' "$root/capture/docker.log"
  assert grep -q 'SELECT 1' "$root/capture/redis-input.txt"
  assert grep -q 'INFO keyspace' "$root/capture/redis-input.txt"
  assert grep -q 'DBSIZE' "$root/capture/redis-input.txt"
  assert grep -qx 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' "$root/capture/removed-redis-ids"
  assert grep -qx 'chmod:700' "$root/capture/redis-permission-order.log"
  assert grep -qx 'cp' "$root/capture/redis-permission-order.log"
  assert grep -qx 'start' "$root/capture/redis-permission-order.log"
  chmod_line="$(grep -n '^chmod:' "$root/capture/redis-permission-order.log" | cut -d: -f1)"
  cp_line="$(grep -n '^cp$' "$root/capture/redis-permission-order.log" | cut -d: -f1)"
  start_line="$(grep -n '^start$' "$root/capture/redis-permission-order.log" | cut -d: -f1)"
  assert test "$chmod_line" -lt "$cp_line"
  assert test "$cp_line" -lt "$start_line"
  assert_not grep -Eq '^create .* -v |^create .*--mount' "$root/capture/docker.log"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
  assert_not grep -q '^compose ' "$root/capture/docker.log"
  assert_not grep -q 'backend-migrate\|evolution-db-init\|volume rm' "$root/capture/docker.log"
}

test_version_three_snapshot_restores_in_isolated_redis() {
  local root
  root="$(make_fixture redis-version-three)"
  if ! run_verifier "$root" STUB_MANIFEST_VERSION=3 > "$root/capture/output.txt" 2>&1; then
    cat "$root/capture/output.txt" "$root/capture/docker.log" >&2
    fail "valid version 3 snapshot failed Redis verification"
  fi
  assert grep -q 'Redis RDB verification: passed' "$root/capture/output.txt"
  assert grep -q '^create --network none --name whatsapp-ip-redis-restore-check-.*sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa redis-server --dir /tmp' "$root/capture/docker.log"
  assert grep -q '^cp .*app_redis.rdb bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:/tmp/app_redis.rdb$' \
    "$root/capture/redis-copy.log"
  assert grep -q '^start bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb$' \
    "$root/capture/docker.log"
  assert grep -q 'exec bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb redis-cli -t 1 ping' \
    "$root/capture/docker.log"
  assert grep -q 'SELECT 1' "$root/capture/redis-input.txt"
  assert grep -q 'INFO keyspace' "$root/capture/redis-input.txt"
  assert grep -q 'DBSIZE' "$root/capture/redis-input.txt"
  assert grep -qx 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    "$root/capture/removed-redis-ids"
  assert grep -qx '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' \
    "$root/capture/removed-container-ids"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_missing_redis_image_fails_before_container_creation() {
  local root status
  root="$(make_fixture redis-image-unavailable)"
  if run_verifier "$root" STUB_MANIFEST_VERSION=3 STUB_REDIS_IMAGE_MISSING=true \
    > "$root/capture/output.txt" 2>&1; then
    fail "verification succeeded without the required Redis image"
  else
    status="$?"
  fi
  assert test "$status" -ne 0
  assert grep -q 'Required Redis verification image is not available locally.' \
    "$root/capture/output.txt"
  assert grep -qx 'image inspect sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
    "$root/capture/docker.log"
  assert_not grep -q '^create --network none --name whatsapp-ip-redis-restore-check-' \
    "$root/capture/docker.log"
  assert test ! -e "$root/capture/removed-redis-ids"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_version_two_metadata_and_artifact_fail_closed() {
  local failure root status
  for failure in missing checksum size future invalid-version; do
    root="$(make_fixture "redis-invalid-$failure")"
    case "$failure" in
      missing)
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_MISSING_ARTIFACT=true > "$root/capture/output.txt" 2>&1; then
          fail "version 2 snapshot without RDB was accepted"
        else status="$?"; fi
        ;;
      checksum)
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_BAD_CHECKSUM=true > "$root/capture/output.txt" 2>&1; then
          fail "version 2 checksum mismatch was accepted"
        else status="$?"; fi
        assert grep -q 'Redis RDB checksum does not match' "$root/capture/output.txt"
        ;;
      size)
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_BAD_SIZE=999 > "$root/capture/output.txt" 2>&1; then
          fail "version 2 size mismatch was accepted"
        else status="$?"; fi
        assert grep -q 'Redis RDB size does not match' "$root/capture/output.txt"
        ;;
      future)
        if run_verifier "$root" STUB_MANIFEST_VERSION=4 > "$root/capture/output.txt" 2>&1; then
          fail "unsupported manifest version was accepted"
        else status="$?"; fi
        assert grep -q 'Backup manifest is malformed or ambiguous' "$root/capture/output.txt"
        ;;
      invalid-version)
        if run_verifier "$root" STUB_MANIFEST_VERSION=not-a-version > "$root/capture/output.txt" 2>&1; then
          fail "invalid manifest version was accepted"
        else status="$?"; fi
        assert grep -q 'Backup manifest is malformed or ambiguous' "$root/capture/output.txt"
        ;;
    esac
    assert test "$status" -ne 0
    assert test ! -e "$root/capture/removed-redis-ids"
    assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
  done
}

test_version_three_metadata_and_artifact_fail_closed() {
  local failure root status
  for failure in missing-artifact size checksum missing-metadata invalid-metadata; do
    root="$(make_fixture "redis-v3-invalid-$failure")"
    case "$failure" in
      missing-artifact)
        if run_verifier "$root" STUB_MANIFEST_VERSION=3 STUB_REDIS_MISSING_ARTIFACT=true \
          > "$root/capture/output.txt" 2>&1; then
          fail "version 3 snapshot without RDB was accepted"
        else status="$?"; fi
        assert grep -q 'Restored snapshot is missing app_redis.rdb' "$root/capture/output.txt"
        ;;
      size)
        if run_verifier "$root" STUB_MANIFEST_VERSION=3 STUB_REDIS_BAD_SIZE=999 \
          > "$root/capture/output.txt" 2>&1; then
          fail "version 3 RDB size mismatch was accepted"
        else status="$?"; fi
        assert grep -q 'Redis RDB size does not match' "$root/capture/output.txt"
        ;;
      checksum)
        if run_verifier "$root" STUB_MANIFEST_VERSION=3 STUB_REDIS_BAD_CHECKSUM=true \
          > "$root/capture/output.txt" 2>&1; then
          fail "version 3 RDB checksum mismatch was accepted"
        else status="$?"; fi
        assert grep -q 'Redis RDB checksum does not match' "$root/capture/output.txt"
        ;;
      missing-metadata)
        if run_verifier "$root" STUB_MANIFEST_VERSION=3 \
          STUB_REDIS_MISSING_FIELD=redis_artifact_sha256 \
          > "$root/capture/output.txt" 2>&1; then
          fail "version 3 manifest missing Redis metadata was accepted"
        else status="$?"; fi
        ;;
      invalid-metadata)
        if run_verifier "$root" STUB_MANIFEST_VERSION=3 \
          STUB_REDIS_INVALID_FIELD=redis_image_id \
          > "$root/capture/output.txt" 2>&1; then
          fail "version 3 manifest with invalid Redis metadata was accepted"
        else status="$?"; fi
        ;;
    esac
    assert test "$status" -ne 0
    if [[ "$failure" == missing-metadata || "$failure" == invalid-metadata ]]; then
      assert grep -q 'Backup manifest is malformed or ambiguous' "$root/capture/output.txt"
    fi
    assert test ! -e "$root/capture/removed-redis-ids"
    assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
  done
}

test_each_version_two_redis_metadata_field_is_required_and_valid() {
  local field state root status
  for field in redis_artifact redis_artifact_format redis_version redis_image \
    redis_image_id redis_artifact_size_bytes redis_artifact_sha256; do
    for state in missing invalid; do
      root="$(make_fixture "redis-metadata-$field-$state")"
      if [[ "$state" == missing ]]; then
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 \
          STUB_REDIS_MISSING_FIELD="$field" > "$root/capture/output.txt" 2>&1; then
          fail "version 2 manifest missing $field was accepted"
        else status="$?"; fi
      else
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 \
          STUB_REDIS_INVALID_FIELD="$field" > "$root/capture/output.txt" 2>&1; then
          fail "version 2 manifest with invalid $field was accepted"
        else status="$?"; fi
      fi
      assert test "$status" -ne 0
      assert grep -q 'Backup manifest is malformed or ambiguous' "$root/capture/output.txt"
      assert test ! -e "$root/capture/removed-redis-ids"
      assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
    done
  done
}

test_redis_verification_failures_clean_up_owned_container() {
  local failure root status
  for failure in start command collision permission; do
    root="$(make_fixture "redis-failure-$failure")"
    if [[ "$failure" == collision ]]; then
      if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_CONTAINER_COLLISION=true > "$root/capture/output.txt" 2>&1; then
        fail "Redis validation container collision was accepted"
      else status="$?"; fi
      assert grep -q 'Disposable Redis container name already exists' "$root/capture/output.txt"
      assert test ! -e "$root/capture/removed-redis-ids"
    else
      if [[ "$failure" == start ]]; then
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_START_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "Redis verification startup failure returned success"
        else status="$?"; fi
      elif [[ "$failure" == permission ]]; then
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_CHMOD_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "Redis artifact permission correction failure returned success"
        else status="$?"; fi
        assert_not grep -q '^cp ' "$root/capture/docker.log"
        assert_not grep -q '^start bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb$' "$root/capture/docker.log"
      else
        if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_COMMAND_FAIL=true > "$root/capture/output.txt" 2>&1; then
          fail "Redis verification command failure returned success"
        else status="$?"; fi
      fi
      assert test "$status" -ne 0
      assert grep -qx 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' "$root/capture/removed-redis-ids"
    fi
    assert_not grep -q 'backend-migrate\|evolution-db-init' "$root/capture/docker.log"
    assert_not grep -q 'volume rm' "$root/capture/docker.log"
    assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
  done
}

test_cleanup_failures_are_reported_and_preserve_verification_status() {
  local root status workspace
  root="$(make_fixture redis-cleanup-failure)"
  if run_verifier "$root" STUB_MANIFEST_VERSION=2 STUB_REDIS_REMOVE_FAIL=true \
    > "$root/capture/output.txt" 2>&1; then
    fail "Redis container cleanup failure returned success"
  else status="$?"; fi
  assert test "$status" -eq 1
  assert grep -q 'Failed to remove verifier-owned Redis container' "$root/capture/output.txt"
  assert grep -q 'Verifier cleanup failed; preserving the original verification failure status' "$root/capture/output.txt"
  assert test ! -e "$root/capture/removed-redis-ids"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"

  root="$(make_fixture workspace-cleanup-failure)"
  if run_verifier "$root" STUB_RESTIC_RESTORE_FAIL=true STUB_FAIL_WORKSPACE_RM=true \
    > "$root/capture/output.txt" 2>&1; then
    fail "workspace cleanup failure hid the original verification failure"
  else status="$?"; fi
  assert test "$status" -eq 42
  if ! grep -q 'Failed to remove verifier temporary workspace' "$root/capture/output.txt"; then
    cat "$root/capture/output.txt" >&2
    cat "$root/capture/docker.log" >&2
    fail "workspace cleanup failure was not reported"
  fi
  assert grep -q 'Verifier cleanup failed; preserving the original verification failure status' "$root/capture/output.txt"
  workspace="$(sed -n 's/^restore f554c3f7 --tag whatsapp-ip-agent --target //p' "$root/capture/restic.log")"
  assert test -d "$workspace"
  /bin/rm -rf -- "$workspace"

  root="$(make_fixture postgres-cleanup-failure)"
  if run_verifier "$root" STUB_PG_VERIFY_FAIL=true STUB_PG_REMOVE_FAIL=true \
    > "$root/capture/output.txt" 2>&1; then
    fail "PostgreSQL container cleanup failure hid the verification failure"
  else status="$?"; fi
  assert test "$status" -eq 86
  assert grep -q 'SELECT count(\*) FROM "conversations"' "$root/capture/docker.log"
  assert grep -q 'Failed to remove verifier-owned PostgreSQL container' "$root/capture/output.txt"
  assert grep -q 'Verifier cleanup failed; preserving the original verification failure status' \
    "$root/capture/output.txt"
  assert_not grep -q 'restore verification passed' "$root/capture/output.txt"
  assert test ! -e "$root/capture/removed-container-ids"
  workspace="$(sed -n 's/^restore f554c3f7 --tag whatsapp-ip-agent --target //p' "$root/capture/restic.log")"
  assert test ! -e "$workspace"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_container_name_collision_does_not_remove_existing_container
test_cleanup_removes_only_owned_container_id
test_cleanup_refuses_replaced_temporary_directory
test_cleanup_refuses_replaced_directory
test_successful_verification_cleans_up_owned_resources
test_version_two_snapshot_restores_in_isolated_redis
test_version_three_snapshot_restores_in_isolated_redis
test_missing_redis_image_fails_before_container_creation
test_version_two_metadata_and_artifact_fail_closed
test_version_three_metadata_and_artifact_fail_closed
test_each_version_two_redis_metadata_field_is_required_and_valid
test_redis_verification_failures_clean_up_owned_container
test_cleanup_failures_are_reported_and_preserve_verification_status
printf 'All restore verifier safety tests passed.\n'
