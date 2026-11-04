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
    cat > "$target/snapshot/manifest.txt" <<'MANIFEST'
created_at_utc=20261104T100000Z
compose_file=docker-compose.prod.yml
whatsapp_provider=meta
git_revision=0123456789abcdef
app_database=whatsapp_agent
evolution_database=evolution
n8n_backup=excluded
n8n_exclusion=explicitly_disabled_by_configuration
MANIFEST
    : > "$target/snapshot/globals.sql"
    : > "$target/snapshot/application.dump"
    mkdir -p "$target/archive-data"
    printf 'archive fixture\n' > "$target/archive-data/fixture.txt"
    tar -czf "$target/snapshot/caddy_data.tar.gz" -C "$target/archive-data" .
    tar -czf "$target/snapshot/caddy_config.tar.gz" -C "$target/archive-data" .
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
    [[ "${2:-}" == inspect && "${3:-}" == postgres:16-alpine ]] || exit 83
    ;;
  ps)
    [[ "${2:-}" == -a && "${3:-}" == --format ]] || exit 84
    if [[ "${STUB_CONTAINER_COLLISION:-false}" == true ]]; then
      verifier_pid="$(cat "$STUB_VERIFIER_PID_FILE")"
      printf 'whatsapp-ip-restore-check-%s\n' "$verifier_pid"
    fi
    ;;
  create)
    [[ "$*" == *"--network none"* ]] || exit 85
    [[ "$*" != *" -v "* && "$*" != *"--mount"* ]] || exit 86
    printf '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n'
    ;;
  start)
    [[ "${2:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef ]] || exit 87
    [[ "${STUB_CONTAINER_START_FAIL:-false}" == false ]] || exit 88
    ;;
  exec)
    [[ "${2:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef ]] || exit 91
    ;;
  cp)
    [[ "${3:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef:* ]] || exit 92
    ;;
  rm)
    [[ "${2:-}" == -f && "${3:-}" == 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef ]] || exit 89
    printf '%s\n' "$3" >> "$STUB_REMOVED_CONTAINER_IDS"
    ;;
  *) exit 90 ;;
esac
EOF
  chmod 700 "$root/bin/restic" "$root/bin/docker" "$root/verify-restore.sh"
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
      VERIFY_CONFIG_FILE="$root/config/staging.env" \
      VERIFY_SNAPSHOT=f554c3f7 \
      STUB_DOCKER_LOG="$root/capture/docker.log" \
      STUB_RESTIC_LOG="$root/capture/restic.log" \
      STUB_REMOVED_CONTAINER_IDS="$root/capture/removed-container-ids" \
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
  assert grep -qx '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' "$root/capture/removed-container-ids"
  assert test -z "$(find "$root/tmp" -mindepth 1 -maxdepth 1 -print -quit)"
}

test_container_name_collision_does_not_remove_existing_container
test_cleanup_removes_only_owned_container_id
test_cleanup_refuses_replaced_temporary_directory
test_cleanup_refuses_replaced_directory
test_successful_verification_cleans_up_owned_resources
printf 'All restore verifier safety tests passed.\n'
