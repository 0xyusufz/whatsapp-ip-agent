#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-volume-restore-test.XXXXXX")"
trap 'rm -rf -- "$test_root"' EXIT

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
assert() { "$@" || fail "assertion failed: $*"; }
assert_not() { if "$@"; then fail "unexpected success: $*"; fi; }

project_name="whatsapp-ip-recovery-0123456789abcdef01234567"
operation_id="${project_name##*-}"

make_fixture() {
  local name="$1" provider="${2:-meta}" n8n="${3:-excluded}"
  local root="$test_root/$name"
  mkdir -p "$root/bin" "$root/project" "$root/snapshot" "$root/volumes" "$root/capture"
  : > "$root/project/recovery.env"
  cat > "$root/project/recovery.yml" <<EOF
name: $project_name
services:
  app-redis:
    image: redis:7-alpine
    command: [redis-server, --appendonly, "yes"]
    labels:
      io.whatsapp-ip.restore.operation: $operation_id
      io.whatsapp-ip.restore.project: $project_name
      io.whatsapp-ip.restore.role: compose-app-redis
    networks: [recovery_internal]
    volumes: [{type: volume, source: app_redis_data, target: /data}]
  caddy:
    image: caddy:2-alpine
    labels: {io.whatsapp-ip.restore.operation: $operation_id}
    networks: [recovery_internal]
    volumes:
      - {type: volume, source: caddy_data, target: /data}
      - {type: volume, source: caddy_config, target: /config}
EOF
  if [[ "$provider" == evolution ]]; then
    cat >> "$root/project/recovery.yml" <<EOF
  evolution-redis:
    image: redis:7-alpine
    labels: {io.whatsapp-ip.restore.operation: $operation_id}
    networks: [recovery_internal]
    volumes: [{type: volume, source: evolution_redis_data, target: /data}]
EOF
  fi
  if [[ "$n8n" == enabled ]]; then
    cat >> "$root/project/recovery.yml" <<EOF
  n8n:
    image: example/n8n
    labels: {io.whatsapp-ip.restore.operation: $operation_id}
    networks: [recovery_internal]
    volumes: [{type: volume, source: n8n_data, target: /home/node/.n8n}]
EOF
  fi
  cat >> "$root/project/recovery.yml" <<EOF
volumes:
  app_redis_data: {name: ${project_name}_app_redis_data, labels: {io.whatsapp-ip.restore.operation: $operation_id}}
  caddy_data: {name: ${project_name}_caddy_data, labels: {io.whatsapp-ip.restore.operation: $operation_id}}
  caddy_config: {name: ${project_name}_caddy_config, labels: {io.whatsapp-ip.restore.operation: $operation_id}}
EOF
  if [[ "$provider" == evolution ]]; then
    printf '  evolution_redis_data: {name: %s_evolution_redis_data, labels: {io.whatsapp-ip.restore.operation: %s}}\n' \
      "$project_name" "$operation_id" >> "$root/project/recovery.yml"
  fi
  if [[ "$n8n" == enabled ]]; then
    printf '  n8n_data: {name: %s_n8n_data, labels: {io.whatsapp-ip.restore.operation: %s}}\n' \
      "$project_name" "$operation_id" >> "$root/project/recovery.yml"
  fi
  cat >> "$root/project/recovery.yml" <<EOF
networks:
  recovery_internal:
    name: ${project_name}_recovery_internal
    internal: true
    labels: {io.whatsapp-ip.restore.operation: $operation_id}
EOF
  cat > "$root/snapshot/manifest.txt" <<EOF
manifest_version=2
created_at_utc=20261105T100000Z
compose_file=docker-compose.prod.yml
whatsapp_provider=$provider
git_revision=0123456789abcdef
app_database=whatsapp_agent
evolution_database=evolution
redis_artifact=app_redis.rdb
redis_artifact_format=rdb
redis_version=7.4.2
redis_image=redis:7-alpine
redis_image_id=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
redis_artifact_size_bytes=20
redis_artifact_sha256=$(printf 'REDIS0009fixture-rdb' | openssl dgst -sha256 | awk '{print $NF}')
n8n_backup=$n8n
EOF
  [[ "$n8n" == excluded ]] &&
    printf 'n8n_exclusion=explicitly_disabled_by_configuration\n' >> "$root/snapshot/manifest.txt" ||
    printf 'n8n_database=n8n\n' >> "$root/snapshot/manifest.txt"
  printf 'REDIS0009fixture-rdb' > "$root/snapshot/app_redis.rdb"
  : > "$root/snapshot/globals.sql"
  : > "$root/snapshot/application.dump"
  [[ "$provider" != evolution ]] || : > "$root/snapshot/evolution.dump"
  [[ "$n8n" != enabled ]] || : > "$root/snapshot/n8n.dump"
  python3 - "$root/snapshot" "$provider" "$n8n" <<'PY'
import io
import os
import sys
import tarfile
from pathlib import Path
root = Path(sys.argv[1])
names = ["caddy_data.tar.gz", "caddy_config.tar.gz"]
if sys.argv[2] == "evolution":
    names.append("evolution_redis_data.tar.gz")
if sys.argv[3] == "enabled":
    names.append("n8n_data.tar.gz")
for name in names:
    with tarfile.open(root / name, "w:gz") as archive:
        for path, directory, data in [(".", True, None), ("fixture", False, name.encode())]:
            member = tarfile.TarInfo(path)
            member.uid, member.gid = os.getuid(), os.getgid()
            member.mode, member.mtime = (0o750 if directory else 0o640), 1_700_000_000
            if directory:
                member.type = tarfile.DIRTYPE
                archive.addfile(member)
            else:
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
PY
  python3 - "$root/project/recovery.yml" "$root/capture/compose.json" "$provider" "$n8n" <<'PY'
import json
import sys
project_file, out, provider, n8n = sys.argv[1:]
project = "whatsapp-ip-recovery-0123456789abcdef01234567"
operation = project.rsplit("-", 1)[1]
services, volumes = {}, {}
mappings = {
    "app-redis": [("app_redis_data", "/data")],
    "caddy": [("caddy_data", "/data"), ("caddy_config", "/config")],
}
if provider == "evolution":
    mappings["evolution-redis"] = [("evolution_redis_data", "/data")]
if n8n == "enabled":
    mappings["n8n"] = [("n8n_data", "/home/node/.n8n")]
for service, mounts in mappings.items():
    labels = {"io.whatsapp-ip.restore.operation": operation}
    if service == "app-redis":
        labels.update({
            "io.whatsapp-ip.restore.project": project,
            "io.whatsapp-ip.restore.role": "compose-app-redis",
        })
    item = {
        "labels": labels,
        "networks": {"recovery_internal": {}},
        "volumes": [{"type": "volume", "source": key, "target": target}
                    for key, target in mounts],
    }
    if service == "app-redis":
        item.update(image="redis:7-alpine", command=["redis-server", "--appendonly", "yes"])
    services[service] = item
    for key, _ in mounts:
        volumes[key] = {
            "name": f"{project}_{key}", "driver": "local",
            "labels": {"io.whatsapp-ip.restore.operation": operation},
        }
config = {
    "name": project, "services": services, "volumes": volumes,
    "networks": {"recovery_internal": {
        "name": f"{project}_recovery_internal", "internal": True,
        "labels": {"io.whatsapp-ip.restore.operation": operation},
    }},
}
open(out, "w", encoding="utf-8").write(json.dumps(config))
PY
  cat > "$root/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$STUB_DOCKER_LOG"
project="$STUB_PROJECT_NAME"
operation="${project##*-}"
volumes="$STUB_VOLUME_ROOT"
labels="$STUB_LABEL_ROOT"
case "${1:-}" in
  compose)
    if [[ "$*" == *"config --format json"* ]]; then
      if [[ "${STUB_BAD_PROJECT:-false}" == true ]]; then
        sed 's/whatsapp-ip-recovery-0123456789abcdef01234567/wrong-project/g' "$STUB_COMPOSE_JSON"
      else cat "$STUB_COMPOSE_JSON"; fi
    elif [[ "$*" == *" up "* ]]; then
      printf 'true\n' > "$STUB_COMPOSE_STARTED"
    elif [[ "$*" == *" ps -q app-redis"* ]]; then
      printf 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\n'
    else exit 91
    fi
    ;;
  image)
    [[ "${2:-}" == inspect ]] || exit 92
    [[ "$*" != *"--format"* ]] || printf 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n'
    ;;
  volume)
    case "${2:-}" in
      ls)
        for path in "$volumes"/*; do
          [[ ! -d "$path" ]] || basename "$path"
        done
        ;;
      create)
        key=""
        name="${*: -1}"
        while (($#)); do
          [[ "$1" != --label ]] || { [[ "$2" != com.docker.compose.volume=* ]] || key="${2#*=}"; shift 2; continue; }
          shift
        done
        [[ -n "$key" && ! -e "$volumes/$name" ]] || exit 93
        mkdir "$volumes/$name"
        printf '%s|%s|%s\n' "$project" "$key" "$operation" > "$labels/$name"
        printf '%s\n' "$name"
        ;;
      inspect)
        name="${*: -1}"
        [[ -f "$labels/$name" ]] || exit 94
        if [[ "${STUB_WRONG_VOLUME_LABEL:-false}" == true ]]; then
          printf 'wrong|wrong|wrong\n'
        else
          cat "$labels/$name"
        fi
        ;;
      *) exit 95 ;;
    esac
    ;;
  network)
    if [[ "${2:-}" == ls ]]; then
      [[ "${STUB_NETWORK_EXISTS:-false}" == false ]] ||
        printf '%s_recovery_internal\n' "$project"
    elif [[ "${2:-}" == inspect ]]; then
      name="${*: -1}"
      printf '%s|true|%s|%s\n' "$name" "$project" "$operation"
    else exit 96; fi
    ;;
  ps)
    if [[ "$*" == *"--filter volume="* ]]; then
      :
    elif [[ "$*" == *"--filter label=io.whatsapp-ip.restore.operation="* ]]; then
      printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
    else exit 97; fi
    ;;
  run)
    if [[ "$*" == *"redis-server --version"* ]]; then
      printf 'Redis server v=7.4.2 sha=fixture\n'
    elif [[ "$*" == *'id -u redis'* ]]; then
      printf '999:1000\n'
    elif [[ "$*" == *'find /target'* ]]; then
      [[ "${STUB_NONEMPTY_VOLUME:-false}" == false ]]
    elif [[ "$*" == *"restore.py extract"* ]]; then
      artifact=""
      volume=""
      for arg in "$@"; do
        [[ "$arg" != */caddy_data.tar.gz && "$arg" != */caddy_config.tar.gz &&
           "$arg" != */evolution_redis_data.tar.gz && "$arg" != */n8n_data.tar.gz ]] || artifact="${arg##*/}"
        [[ "$arg" != type=volume,source=* ]] || { volume="${arg#type=volume,source=}"; volume="${volume%%,*}"; }
      done
      case "$artifact" in
        caddy_data.tar.gz) key=caddy_data; service=caddy; target=/data ;;
        caddy_config.tar.gz) key=caddy_config; service=caddy; target=/config ;;
        evolution_redis_data.tar.gz) key=evolution_redis_data; service=evolution-redis; target=/data ;;
        n8n_data.tar.gz) key=n8n_data; service=n8n; target=/home/node/.n8n ;;
        *) exit 98 ;;
      esac
      [[ "${STUB_EXTRACT_FAIL:-false}" == false ]] || exit 99
      python3 - "$STUB_ARCHIVE_HELPER" "$artifact" "$key" "$service" "$target" \
        "$STUB_PROVIDER" "$STUB_N8N" "$STUB_SNAPSHOT/$artifact" "$volumes/$volume" <<'PY'
import importlib.util
import sys
sys.dont_write_bytecode = True
script, artifact, key, service, target, provider, n8n, archive, volume = sys.argv[1:]
spec = importlib.util.spec_from_file_location("restore_volume_archive", script)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.authorize_extraction(artifact, key, service, target, provider, n8n, "/target")
module.extract_archive(archive, volume)
PY
    elif [[ "$*" == *"cp /restore/app_redis.rdb"* ]]; then
      [[ "${STUB_SEED_FAIL:-false}" == false ]]
    elif [[ "$*" == *"redis-server --dir /data"* ]]; then
      [[ "${STUB_BAD_REDIS_ID:-false}" == false ]] ||
        { printf 'invalid-container-id\n'; exit 0; }
      printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
    else exit 100
    fi
    ;;
  exec)
    if [[ "$*" == *"redis-cli -t 1 ping"* ]]; then printf 'PONG\n'
    elif [[ "$*" == *"INFO keyspace"* ]]; then printf '# Keyspace\ndb1:keys=3,expires=0,avg_ttl=0\n'
    elif [[ "$*" == *"CONFIG SET appendonly yes"* ]]; then printf 'OK\n'
    elif [[ "$*" == *"INFO persistence"* ]]; then
      printf 'aof_enabled:1\naof_rewrite_in_progress:0\naof_last_bgrewrite_status:ok\naof_last_write_status:ok\naof_current_size:40\n'
    elif [[ "$*" == *"appendonlydir/appendonly.aof.manifest"* ]]; then exit 0
    elif [[ "$*" == *"stat -c"* ]]; then printf '999:1000\n999:1000\n999:1000\n999:1000\n'
    else exit 101; fi
    ;;
  stop) exit 0 ;;
  inspect)
    id="${*: -1}"
    if [[ "$*" == *".State.Running"* ]]; then printf 'false\n'
    elif [[ "$*" == *".State.ExitCode"* ]]; then printf '0\n'
    elif [[ "$*" == *".Mounts"* ]]; then printf '%s_app_redis_data|/data\n' "$project"
    elif [[ "$*" == *"{{.Image}}"* ]]; then
      printf 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n'
    elif [[ "$id" == ccccc* ]]; then
      printf '/%s-app-redis-1|%s|%s|compose-app-redis|%s|app-redis\n' \
        "$project" "$operation" "$project" "$project"
    elif [[ "$id" == bbbbb* ]]; then
      if [[ "${STUB_WRONG_CONTAINER_OWNER:-false}" == true ]]; then
        printf '/unrelated-container|wrong|wrong|other\n'
      else
        printf '/%s-redis-convert|%s|%s|redis-convert\n' \
          "$project" "$operation" "$project"
      fi
    else exit 102; fi
    ;;
  rm) exit 0 ;;
  *) exit 103 ;;
esac
DOCKER
  chmod 700 "$root/bin/docker"
  : > "$root/capture/docker.log"
  touch "$root/capture/compose-started"
  rm "$root/capture/compose-started"
  printf '%s\n' "$root"
}

run_restore() {
  local root="$1"; shift
  (
    env PATH="$root/bin:$PATH" \
      STUB_DOCKER_LOG="$root/capture/docker.log" \
      STUB_COMPOSE_JSON="$root/capture/compose.json" \
      STUB_ARCHIVE_HELPER="$script_dir/restore-volume-archive.py" \
      STUB_SNAPSHOT="$root/snapshot" STUB_VOLUME_ROOT="$root/volumes" \
      STUB_LABEL_ROOT="$root/capture" \
      STUB_PROJECT_NAME="$project_name" STUB_PROVIDER="$(sed -n 's/^whatsapp_provider=//p' "$root/snapshot/manifest.txt")" \
      STUB_N8N="$(sed -n 's/^n8n_backup=//p' "$root/snapshot/manifest.txt")" \
      STUB_COMPOSE_STARTED="$root/capture/compose-started" \
      RECOVERY_COMPOSE_FILE="$root/project/recovery.yml" \
      RECOVERY_ENV_FILE="$root/project/recovery.env" \
      RECOVERY_PROJECT_NAME="$project_name" \
      RESTORE_HELPER_IMAGE=python:3.12-alpine APP_REDIS_IMAGE=redis:7-alpine \
      CONFIRM_VOLUME_RESTORE=yes "$@" \
      bash "$script_dir/restore-volumes.sh" "$root/snapshot"
  )
}

test_isolated_meta_restore_and_only_redis_service_start() {
  local root
  root="$(make_fixture meta)"
  if ! run_restore "$root" > "$root/capture/output" 2>&1; then
    cat "$root/capture/output" >&2; cat "$root/capture/docker.log" >&2; fail "Meta fixture failed"
  fi
  assert grep -q 'No application consumers were started' "$root/capture/output"
  assert test -f "$root/volumes/${project_name}_caddy_data/fixture"
  assert test -f "$root/volumes/${project_name}_caddy_config/fixture"
  assert grep -q 'CONFIG SET appendonly yes' "$root/capture/docker.log"
  assert grep -q 'compose .* up -d --no-deps --pull never app-redis' "$root/capture/docker.log"
  if grep -Eq 'compose .* up .* (backend|caddy|n8n|evolution)' "$root/capture/docker.log"; then
    fail "a non-Redis service was started"
  fi
  assert test -f "$root/capture/compose-started"
}

test_provider_and_n8n_conditioning() {
  local root
  root="$(make_fixture optional evolution enabled)"
  run_restore "$root" > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "optional services fixture failed"
  }
  assert test -f "$root/volumes/${project_name}_evolution_redis_data/fixture"
  assert test -f "$root/volumes/${project_name}_n8n_data/fixture"
  root="$(make_fixture excluded meta excluded)"
  run_restore "$root" > "$root/capture/output" 2>&1 || fail "excluded services fixture failed"
  assert test ! -e "$root/volumes/${project_name}_evolution_redis_data"
  assert test ! -e "$root/volumes/${project_name}_n8n_data"
}

test_invalid_identity_nonempty_and_failures_are_safe() {
  local root
  root="$(make_fixture bad-compose)"
  if run_restore "$root" STUB_BAD_PROJECT=true > "$root/capture/output" 2>&1; then fail "bad Compose project accepted"; fi
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  root="$(make_fixture network-collision)"
  if run_restore "$root" STUB_NETWORK_EXISTS=true > "$root/capture/output" 2>&1; then
    fail "preexisting recovery network accepted"
  fi
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  root="$(make_fixture occupied)"
  mkdir "$root/volumes/${project_name}_caddy_data"
  if run_restore "$root" > "$root/capture/output" 2>&1; then fail "preexisting target accepted"; fi
  assert_not grep -q 'redis-server --dir /data' "$root/capture/docker.log"
  root="$(make_fixture wrong-volume-label)"
  if run_restore "$root" STUB_WRONG_VOLUME_LABEL=true > "$root/capture/output" 2>&1; then
    fail "wrong volume ownership label accepted"
  fi
  assert_not grep -q 'CONFIG SET appendonly yes' "$root/capture/docker.log"
  root="$(make_fixture nonempty)"
  if run_restore "$root" STUB_NONEMPTY_VOLUME=true > "$root/capture/output" 2>&1; then fail "nonempty target accepted"; fi
  assert_not grep -q 'CONFIG SET appendonly yes' "$root/capture/docker.log"
  root="$(make_fixture extract-failure)"
  if run_restore "$root" STUB_EXTRACT_FAIL=true > "$root/capture/output" 2>&1; then fail "extract failure ignored"; fi
  assert_not grep -q 'compose .* up -d' "$root/capture/docker.log"
  root="$(make_fixture invalid-redis-id)"
  if run_restore "$root" STUB_BAD_REDIS_ID=true > "$root/capture/output" 2>&1; then
    fail "invalid Redis container ID accepted"
  fi
  assert grep -q 'stop --time 30 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    "$root/capture/docker.log"
  assert grep -q 'rm bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    "$root/capture/docker.log"
  root="$(make_fixture unrelated-container)"
  if run_restore "$root" STUB_BAD_REDIS_ID=true STUB_WRONG_CONTAINER_OWNER=true \
    > "$root/capture/output" 2>&1; then
    fail "unowned Redis helper container accepted"
  fi
  assert_not grep -q 'stop --time 30 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    "$root/capture/docker.log"
  assert_not grep -q 'rm bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    "$root/capture/docker.log"
  root="$(make_fixture concurrent-lock)"
  lock="$root/capture/whatsapp-ip-volume-restore-$operation_id.lock"
  mkdir "$lock"
  printf '%s\n' "$operation_id" > "$lock/operation"
  if run_restore "$root" TMPDIR="$root/capture" > "$root/capture/output" 2>&1; then
    fail "concurrent recovery operation was accepted"
  fi
  assert test -f "$lock/operation"
}

test_isolated_meta_restore_and_only_redis_service_start
test_provider_and_n8n_conditioning
test_invalid_identity_nonempty_and_failures_are_safe
printf 'All volume restoration orchestration tests passed.\n'
