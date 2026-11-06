#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
real_python_bin="$(command -v python3)"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-volume-restore-test.XXXXXX")"
trap 'rm -rf -- "$test_root"' EXIT

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
assert() { "$@" || fail "assertion failed: $*"; }
assert_not() { if "$@"; then fail "unexpected success: $*"; fi; }

project_name="whatsapp-ip-recovery-0123456789abcdef01234567"
operation_id="${project_name##*-}"
full_snapshot_id="$(printf 'a%.0s' {1..64})"
test_python_digest="$(printf '1%.0s' {1..64})"
test_alpine_digest="$(printf '2%.0s' {1..64})"
# These digest, image-ID, and platform values are synthetic fake-Docker test data only.
test_python_image="python:3.12-alpine@sha256:$test_python_digest"
test_alpine_image="alpine:3.24@sha256:$test_alpine_digest"
test_python_image_id="sha256:$(printf '3%.0s' {1..64})"
test_alpine_image_id="sha256:$(printf '4%.0s' {1..64})"

make_fixture() {
  local name="$1" provider="${2:-meta}" n8n="${3:-excluded}"
  local root="$test_root/$name"
  mkdir -p "$root/bin" "$root/project" "$root/snapshot" "$root/volumes" "$root/capture"
  : > "$root/capture/keyspace-count"
  : > "$root/capture/keyspace-output"
  printf 'FIXTURE_VALUE=original\n' > "$root/project/recovery.env"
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
manifest_version=3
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
  local -a artifacts=(caddy_data.tar.gz caddy_config.tar.gz)
  [[ "$provider" != evolution ]] || artifacts+=(evolution_redis_data.tar.gz)
  [[ "$n8n" != enabled ]] || artifacts+=(n8n_data.tar.gz)
  for artifact in "${artifacts[@]}"; do
    case "$artifact" in
      caddy_data.tar.gz) key=caddy_data ;;
      caddy_config.tar.gz) key=caddy_config ;;
      evolution_redis_data.tar.gz) key=evolution_redis_data ;;
      n8n_data.tar.gz) key=n8n_data ;;
    esac
    printf 'archive_%s_size_bytes=%s\n' "$key" \
      "$(wc -c < "$root/snapshot/$artifact" | tr -d '[:space:]')" >> "$root/snapshot/manifest.txt"
    printf 'archive_%s_sha256=%s\n' "$key" \
      "$(openssl dgst -sha256 "$root/snapshot/$artifact" | awk '{print $NF}')" >> "$root/snapshot/manifest.txt"
  done
  cat > "$root/project/backup.env" <<EOF
RESTIC_REPOSITORY=unused://test-only
RESTIC_PASSWORD_FILE=$root/config/restic-password
EOF
  mkdir -p "$root/config"
  : > "$root/config/restic-password"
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
        "image": {
            "app-redis": "redis:7-alpine",
            "caddy": "caddy:2-alpine",
            "evolution-redis": "redis:7-alpine",
            "n8n": "docker.n8n.io/n8nio/n8n:2.44.7",
        }[service],
        "command": (["redis-server", "--appendonly", "yes"]
                    if service in ("app-redis", "evolution-redis") else None),
        "entrypoint": None,
        "labels": labels,
        "networks": {"recovery_internal": {}},
        "volumes": [{"type": "volume", "source": key, "target": target}
                    for key, target in mounts],
    }
    services[service] = item
    for key, _ in mounts:
        volumes[key] = {
            "name": f"{project}_{key}",
            "labels": {"io.whatsapp-ip.restore.operation": operation},
        }
config = {
    "name": project, "services": services, "volumes": volumes,
    "networks": {"recovery_internal": {
        "name": f"{project}_recovery_internal", "driver": "bridge",
        "internal": True, "ipam": {},
        "labels": {"io.whatsapp-ip.restore.operation": operation},
    }},
}
open(out, "w", encoding="utf-8").write(json.dumps(config))
PY
  cat > "$root/bin/restic" <<'RESTIC'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$STUB_RESTIC_LOG"
case "${1:-}" in
  snapshots)
    if [[ "${STUB_AMBIGUOUS_SNAPSHOT:-false}" == true ]]; then
      python3 - <<'PY'
import json
print(json.dumps([
    {"id": "aaaaaaaa" + "a" * 56, "tags": ["whatsapp-ip-agent"]},
    {"id": "aaaaaaaa" + "b" * 56, "tags": ["whatsapp-ip-agent"]},
]))
PY
    else
      python3 - "$STUB_SNAPSHOT_ID" <<'PY'
import json
import sys
print(json.dumps([{"id": sys.argv[1], "tags": ["whatsapp-ip-agent"]}]))
PY
    fi
    ;;
  restore)
    [[ "${2:-}" == "$STUB_SNAPSHOT_ID" ]] || exit 110
    target=""
    while (($#)); do
      if [[ "$1" == --target ]]; then target="$2"; shift 2; else shift; fi
    done
    [[ -n "$target" ]] || exit 111
    if [[ "${STUB_NESTED_LAYOUT:-false}" == true ]]; then
      snapshot_root="$target/var/backups/whatsapp-ip-agent"
    else
      snapshot_root="$target"
    fi
    mkdir -p "$snapshot_root"
    cp -R "$STUB_RESTIC_SOURCE/." "$snapshot_root/"
    printf '%s\n' "$target" > "$STUB_RESTORED_DIR_FILE"
    printf '%s\n' "$snapshot_root" > "$STUB_RESTORED_SNAPSHOT_ROOT"
    find "$snapshot_root" -maxdepth 1 -type f -exec basename {} \; | sort \
      > "$STUB_RESTORED_SNAPSHOT_FILES"
    ;;
  *) exit 112 ;;
esac
RESTIC
  chmod 700 "$root/bin/restic"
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
    compose_args="$*"
    shift
    compose_env=""
    compose_file=""
    while (($#)); do
      case "$1" in
        --env-file) compose_env="$2"; shift 2 ;;
        -f) compose_file="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    [[ -n "$compose_env" && -n "$compose_file" &&
       -f "$compose_env" && ! -L "$compose_env" &&
       -f "$compose_file" && ! -L "$compose_file" ]] || exit 104
    python3 - "$compose_env" "$compose_file" <<'PY' || exit 105
import os
import stat
import sys
if any(stat.S_IMODE(os.stat(path, follow_symlinks=False).st_mode) != 0o600
       for path in sys.argv[1:]):
    raise SystemExit(1)
PY
    grep -q '^FIXTURE_VALUE=original$' "$compose_env" || exit 106
    grep -q '^name: ' "$compose_file" || exit 107
    printf '%s|%s\n' "$compose_env" "$compose_file" >> "$STUB_COMPOSE_INPUTS"
    if [[ "$compose_args" == *"config --format json"* ]]; then
      if [[ "${STUB_BAD_PROJECT:-false}" == true ]]; then
        sed 's/whatsapp-ip-recovery-0123456789abcdef01234567/wrong-project/g' "$STUB_COMPOSE_JSON"
      elif [[ "${STUB_BAD_SERVICE_PROPERTY:-false}" == true ]]; then
        python3 - "$STUB_COMPOSE_JSON" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as file:
    config = json.load(file)
config["services"]["app-redis"]["privileged"] = False
json.dump(config, sys.stdout)
PY
      else cat "$STUB_COMPOSE_JSON"; fi
    elif [[ "$compose_args" == *" up "* ]]; then
      if [[ "${STUB_REPLACE_INPUTS:-false}" == true &&
            ! -e "$STUB_INPUTS_REPLACED" ]]; then
        printf 'replaced compose\n' > "$STUB_ORIGINAL_COMPOSE"
        printf 'replaced env\n' > "$STUB_ORIGINAL_ENV"
        printf 'replaced\n' > "$STUB_INPUTS_REPLACED"
        grep -q '^FIXTURE_VALUE=original$' "$compose_env" || exit 108
        grep -q '^name: ' "$compose_file" || exit 109
      fi
      printf 'true\n' > "$STUB_COMPOSE_STARTED"
    elif [[ "$compose_args" == *" ps -q app-redis"* ]]; then
      printf 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc\n'
    else exit 91
    fi
    ;;
  image)
    [[ "${2:-}" == inspect ]] || exit 92
    reference="${*: -1}"
    if [[ "$*" == *"{{json .}}"* ]]; then
      case "$reference" in
        python:3.12-alpine@sha256:*)
          [[ "${STUB_PYTHON_IMAGE_MISSING:-false}" == false ]] || exit 1
          image_id="${STUB_PYTHON_IMAGE_ID:-$STUB_PYTHON_IMAGE_ID_DEFAULT}"
          repo_digest="docker.io/library/python@sha256:$STUB_PYTHON_DIGEST"
          [[ "${STUB_PYTHON_REPODIGEST:-match}" == missing ]] && repo_digest=""
          [[ "${STUB_PYTHON_REPODIGEST:-match}" != mismatch ]] ||
            repo_digest="docker.io/library/python@sha256:$(printf '9%.0s' {1..64})"
          platform="${STUB_PYTHON_PLATFORM:-linux/amd64}"
          ;;
        alpine:3.24@sha256:*)
          [[ "${STUB_ALPINE_IMAGE_MISSING:-false}" == false ]] || exit 1
          image_id="${STUB_ALPINE_IMAGE_ID:-$STUB_ALPINE_IMAGE_ID_DEFAULT}"
          repo_digest="docker.io/library/alpine@sha256:$STUB_ALPINE_DIGEST"
          [[ "${STUB_ALPINE_REPODIGEST:-match}" == missing ]] && repo_digest=""
          [[ "${STUB_ALPINE_REPODIGEST:-match}" != mismatch ]] ||
            repo_digest="docker.io/library/alpine@sha256:$(printf '8%.0s' {1..64})"
          platform="${STUB_ALPINE_PLATFORM:-linux/amd64}"
          ;;
        *) exit 1 ;;
      esac
      os="${platform%%/*}"
      arch="${platform#*/}"
      python3 - "$image_id" "$repo_digest" "$os" "$arch" <<'PY'
import json
import sys
image_id, repo_digest, os_name, architecture = sys.argv[1:]
print(json.dumps({
    "Id": image_id,
    "RepoDigests": [repo_digest] if repo_digest else [],
    "Os": os_name,
    "Architecture": architecture,
}))
PY
    elif [[ "$*" == *"{{.Id}}"* ]]; then
      printf 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n'
    fi
    ;;
  info)
    printf '%s\n' "${STUB_DAEMON_PLATFORM:-linux/amd64}"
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
        if [[ "${STUB_MUTATE_SOURCE:-false}" == true &&
              ! -e "$STUB_SOURCE_MUTATED" ]]; then
          restored="$(cat "$STUB_RESTORED_DIR_FILE")"
          printf 'substituted archive\n' > "$restored/caddy_data.tar.gz"
          printf 'mutated RDB after staging\n' > "$restored/app_redis.rdb"
          cp "$restored/caddy_data.tar.gz" "$STUB_SOURCE_MUTATION_ARCHIVE"
          cp "$restored/app_redis.rdb" "$STUB_SOURCE_MUTATION_RDB"
          : > "$STUB_SOURCE_MUTATED"
        fi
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
    mount_source=""
    run_args="$*"
    run_argv=("$@")
    cidfile=""
    helper_name=""
    helper_image_id=""
    helper_role=""
    while (($#)); do
      case "$1" in
        --cidfile) cidfile="${2:-}"; shift 2 ;;
        --name) helper_name="${2:-}"; shift 2 ;;
        --label)
          [[ "${2:-}" != io.whatsapp-ip.restore.role=* ]] ||
            helper_role="${2#io.whatsapp-ip.restore.role=}"
          shift 2
          ;;
        "$STUB_PYTHON_IMAGE_ID_DEFAULT"|"$STUB_ALPINE_IMAGE_ID_DEFAULT")
          helper_image_id="$1"; shift
          ;;
        *) shift ;;
      esac
    done
    if [[ -n "$cidfile" ]]; then
      [[ -n "$helper_image_id" && -n "$helper_name" && -n "$helper_role" ]] || exit 116
      [[ ! -e "$cidfile" ]] || {
        printf 'Docker refused existing CID file: %s\n' "$cidfile" >&2
        exit 118
      }
      helper_container_id=dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd
      printf '%s\n' "$helper_container_id" > "$cidfile"
      printf '%s|%s|%s|%s\n' "$helper_image_id" "$helper_name" "$operation" "$helper_role" \
        > "$labels/helper-container"
      printf 'helper-exec|%s|%s\n' "$helper_image_id" "$run_args" >> "$STUB_DOCKER_LOG"
      [[ "${STUB_HELPER_RUN_FAIL:-false}" == false ]] || exit 117
    fi
    set -- "${run_argv[@]}"
    if [[ -n "$cidfile" && "$run_args" == *"helper-preflight-"* ]]; then
      if [[ "${STUB_REPLACE_HELPER_TAGS:-false}" == true ]]; then
        : > "$labels/helper-tags-replaced-after-verification"
      fi
      exit 0
    fi
    for arg in "${run_argv[@]}"; do
      if [[ "$arg" == type=bind,source=*,target=/restore/*.tar.gz,readonly ||
            "$arg" == type=bind,source=*,target=/restore/app_redis.rdb,readonly ]]; then
        mount_source="${arg#type=bind,source=}"
        mount_source="${mount_source%%,*}"
      fi
    done
    if [[ "$run_args" == *"redis-server --version"* ]]; then
      printf 'Redis server v=7.4.2 sha=fixture\n'
    elif [[ "$run_args" == *'id -u redis'* ]]; then
      printf '999:1000\n'
    elif [[ "$run_args" == *'find /target'* ]]; then
      [[ "${STUB_NONEMPTY_VOLUME:-false}" == false ]]
    elif [[ "$run_args" == *"restore.py extract"* ]]; then
      artifact=""
      volume=""
      for arg in "${run_argv[@]}"; do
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
      [[ -n "$mount_source" ]] || exit 113
      printf '%s|%s\n' "$artifact" "$mount_source" >> "$STUB_ARTIFACT_MOUNTS"
      python3 - "$STUB_ARCHIVE_HELPER" "$artifact" "$key" "$service" "$target" \
        "$STUB_PROVIDER" "$STUB_N8N" "$mount_source" "$volumes/$volume" <<'PY'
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
    elif [[ "$run_args" == *"cp /restore/app_redis.rdb"* ]]; then
      [[ -n "$mount_source" ]] || exit 114
      printf 'app_redis.rdb|%s\n' "$mount_source" >> "$STUB_ARTIFACT_MOUNTS"
      [[ "$(openssl dgst -sha256 "$mount_source" | awk '{print $NF}')" == "$STUB_EXPECTED_RDB_SHA" ]] || exit 115
      [[ "${STUB_SEED_FAIL:-false}" == false ]]
    elif [[ "$run_args" == *"redis-server --dir /data"* ]]; then
      [[ "${STUB_BAD_REDIS_ID:-false}" == false ]] ||
        { printf 'invalid-container-id\n'; exit 0; }
      printf 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
    else exit 100
    fi
    ;;
  exec)
    if [[ "$*" == *"redis-cli -t 1 ping"* ]]; then printf 'PONG\n'
    elif [[ "$*" == *"whatsapp-ip-time"* ]]; then printf '1\n0\n'
    elif [[ "$*" == *"whatsapp-ip-key-scan"* ]]; then
      printf '0\n61692d66616b65|zset|-1\n'
    elif [[ "$*" == *"whatsapp-ip-zset-scan"* ]]; then
      if [[ "${STUB_LOGICAL_DIGEST_MISMATCH:-false}" == true &&
            "$*" == *"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"* ]]; then
        printf '0\n6974656d|2\n'
      else
        printf '0\n6974656d|1\n'
      fi
    elif [[ "$*" == *"whatsapp-ip-key-status"* ]]; then
      printf 'zset\n-1\n'
    elif [[ "$*" == *"INFO keyspace"* ]]; then
      if [[ "$*" == *" -n "* ]]; then
        printf '# Keyspace\ndb1:keys=3,expires=0,avg_ttl=0\n'
        exit 0
      fi
      container_id="${2:-}"
      if [[ "$container_id" == bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ]]; then
        keyspace_call="$(cat "$STUB_KEYSPACE_COUNT_FILE")"
        keyspace_call=$((keyspace_call + 1))
        printf '%s\n' "$keyspace_call" > "$STUB_KEYSPACE_COUNT_FILE"
        [[ "$keyspace_call" == 1 ]] && stage=before || stage=after
      else
        stage=compose
      fi
      db=1 keys=3 expires=0 avg_ttl=0
      case "${STUB_KEYSPACE_SCENARIO:-}" in
        avg-ttl-diff)
          case "$stage" in before) avg_ttl=11 ;; after) avg_ttl=22 ;; compose) avg_ttl=33 ;; esac
          ;;
        counts-decrease)
          case "$stage" in
            before) keys=3; expires=2 ;;
            after) keys=2; expires=1 ;;
            compose) keys=1; expires=0 ;;
          esac
          ;;
        malformed)
          if [[ "$stage" == after ]]; then
            printf '# Keyspace\nnot-a-database\n'
            exit 0
          fi
          ;;
        missing)
          if [[ "$stage" == after ]]; then
            printf '# Server\nredis_version:7.4.2\n'
            exit 0
          fi
          ;;
      esac
      printf '%s|%s|%s\n' "$stage" "$keys" "$expires" >> "$STUB_KEYSPACE_OUTPUT_LOG"
      printf '# Keyspace\ndb%s:keys=%s,expires=%s,avg_ttl=%s\n' \
        "$db" "$keys" "$expires" "$avg_ttl"
    elif [[ "$*" == *"CONFIG SET appendonly yes"* ]]; then printf 'OK\n'
    elif [[ "$*" == *"INFO persistence"* ]]; then
      if [[ "${STUB_COMPOSE_AOF_DISABLED:-false}" == true &&
            "$*" == *"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"* ]]; then
        printf 'aof_enabled:0\naof_rewrite_in_progress:0\naof_last_bgrewrite_status:ok\naof_last_write_status:ok\naof_current_size:40\n'
      else
        printf 'aof_enabled:1\naof_rewrite_in_progress:0\naof_last_bgrewrite_status:ok\naof_last_write_status:ok\naof_current_size:40\n'
      fi
    elif [[ "$*" == *"appendonlydir/appendonly.aof.manifest"* ]]; then exit 0
    elif [[ "$*" == *"stat -c"* ]]; then printf '999:1000\n999:1000\n999:1000\n999:1000\n'
    else exit 101; fi
    ;;
  stop) exit 0 ;;
  inspect)
    id="${*: -1}"
    if [[ "$*" == *'{{.Image}}|{{.Name}}|{{ index .Config.Labels "io.whatsapp-ip.restore.operation" }}'* ]]; then
      [[ -f "$labels/helper-container" ]] || exit 102
      IFS='|' read -r helper_image_id helper_name helper_operation helper_role \
        < "$labels/helper-container"
      if [[ "${STUB_HELPER_CONTAINER_IMAGE_MISMATCH:-false}" == true ]]; then
        helper_image_id="sha256:$(printf '5%.0s' {1..64})"
      fi
      printf '%s|/%s|%s|%s|%s\n' \
        "$helper_image_id" "$helper_name" "$helper_operation" "$project" "$helper_role"
    elif [[ "$*" == *".State.Running"* ]]; then printf 'false\n'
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
  rm)
    if [[ "${3:-}" == dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd ]]; then
      rm -f "$labels/helper-container"
    fi
    exit 0
    ;;
  *) exit 103 ;;
esac
DOCKER
  chmod 700 "$root/bin/docker"
  cat > "$root/bin/python3" <<'PYTHON'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "${STUB_CAPACITY_MODE:-}" == insufficient ||
  "${STUB_CAPACITY_MODE:-}" == unavailable ||
  "${STUB_CAPACITY_MODE:-}" == invalid ]]; then
  exec "$STUB_REAL_PYTHON" -c '
import importlib.util
import os
import sys
from types import SimpleNamespace

sys.dont_write_bytecode = True
real_python, *arguments = sys.argv[1:]
if len(arguments) >= 2 and arguments[0].endswith("restore-volume-archive.py") and arguments[1] == "capacity-check":
    mode = os.environ["STUB_CAPACITY_MODE"]
    def fake_statvfs(path):
        if mode == "unavailable":
            raise OSError("synthetic statvfs failure")
        blocks = -1 if mode == "invalid" else 0
        return SimpleNamespace(f_bavail=blocks, f_frsize=1)
    spec = importlib.util.spec_from_file_location("restore_volume_archive", arguments[0])
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.os.statvfs = fake_statvfs
    sys.argv = arguments
    sys.exit(module.main())
else:
    os.execv(real_python, [real_python, *arguments])
' "$STUB_REAL_PYTHON" "$@"
fi
exec "$STUB_REAL_PYTHON" "$@"
PYTHON
  chmod 700 "$root/bin/python3"
  : > "$root/capture/docker.log"
  touch "$root/capture/compose-started"
  rm "$root/capture/compose-started"
  printf '%s\n' "$root"
}

run_restore() {
  local root="$1"; shift
  local selection="$full_snapshot_id"
  if [[ "$#" -gt 0 && "$1" != *=* ]]; then
    selection="$1"
    shift
  fi
  local -a selection_args=()
  [[ "$selection" == __MISSING__ ]] || selection_args=("$selection")
  (
    env PATH="$root/bin:$PATH" \
    STUB_REAL_PYTHON="$real_python_bin" \
      BACKUP_ENV_FILE="$root/project/backup.env" \
      BACKUP_RESTIC_BIN="$root/bin/restic" \
      STUB_RESTIC_LOG="$root/capture/restic.log" \
      STUB_RESTIC_SOURCE="$root/snapshot" \
      STUB_SNAPSHOT_ID="$full_snapshot_id" \
      STUB_RESTORED_DIR_FILE="$root/capture/restored-dir" \
      STUB_RESTORED_SNAPSHOT_ROOT="$root/capture/restored-snapshot-root" \
      STUB_RESTORED_SNAPSHOT_FILES="$root/capture/restored-snapshot-files" \
      STUB_EXPECTED_RDB_SHA="$(sed -n 's/^redis_artifact_sha256=//p' "$root/snapshot/manifest.txt")" \
      STUB_SOURCE_MUTATED="$root/capture/source-mutated" \
      STUB_SOURCE_MUTATION_ARCHIVE="$root/capture/source-archive-after-mutation" \
      STUB_SOURCE_MUTATION_RDB="$root/capture/source-rdb-after-mutation" \
      STUB_ARTIFACT_MOUNTS="$root/capture/artifact-mounts" \
      STUB_DOCKER_LOG="$root/capture/docker.log" \
      STUB_COMPOSE_JSON="$root/capture/compose.json" \
      STUB_ARCHIVE_HELPER="$script_dir/restore-volume-archive.py" \
      STUB_SNAPSHOT="$root/snapshot" STUB_VOLUME_ROOT="$root/volumes" \
      STUB_LABEL_ROOT="$root/capture" \
      STUB_PROJECT_NAME="$project_name" STUB_PROVIDER="$(sed -n 's/^whatsapp_provider=//p' "$root/snapshot/manifest.txt")" \
      STUB_N8N="$(sed -n 's/^n8n_backup=//p' "$root/snapshot/manifest.txt")" \
      STUB_COMPOSE_STARTED="$root/capture/compose-started" \
      STUB_COMPOSE_INPUTS="$root/capture/compose-inputs" \
      STUB_ORIGINAL_COMPOSE="$root/project/recovery.yml" \
      STUB_ORIGINAL_ENV="$root/project/recovery.env" \
      STUB_INPUTS_REPLACED="$root/capture/inputs-replaced" \
      RECOVERY_COMPOSE_FILE="$root/project/recovery.yml" \
      RECOVERY_ENV_FILE="$root/project/recovery.env" \
      RECOVERY_PROJECT_NAME="$project_name" \
      RESTORE_HELPER_IMAGE="$test_python_image" RESTORE_ALPINE_IMAGE="$test_alpine_image" \
      RESTORE_HELPER_PLATFORM=linux/amd64 APP_REDIS_IMAGE=redis:7-alpine \
      STUB_PYTHON_DIGEST="$test_python_digest" STUB_ALPINE_DIGEST="$test_alpine_digest" \
      STUB_PYTHON_IMAGE_ID_DEFAULT="$test_python_image_id" \
      STUB_ALPINE_IMAGE_ID_DEFAULT="$test_alpine_image_id" \
      STUB_KEYSPACE_COUNT_FILE="$root/capture/keyspace-count" \
      STUB_KEYSPACE_OUTPUT_LOG="$root/capture/keyspace-output" \
      CONFIRM_VOLUME_RESTORE=yes CONFIRM_DOCKER_VOLUME_CAPACITY=yes \
      TMPDIR="$root/capture" "$@" \
      bash "$script_dir/restore-volumes.sh" "${selection_args[@]}"
  )
}

assert_staged_inputs_cleaned() {
  local root="$1" staged_env staged_compose staging_dir
  if [[ -f "$root/capture/compose-inputs" ]]; then
    IFS='|' read -r staged_env staged_compose < "$root/capture/compose-inputs"
    staging_dir="$(dirname -- "$staged_env")"
    assert test "$staged_env" != "$root/project/recovery.env"
    assert test "$staged_compose" != "$root/project/recovery.yml"
    assert test ! -e "$staging_dir"
  fi
  assert test -z "$(find "$root/capture" -maxdepth 1 -name 'whatsapp-ip-volume-restore.*' -print)"
}

test_isolated_meta_restore_and_only_redis_service_start() {
  local root
  root="$(make_fixture meta)"
  if ! run_restore "$root" > "$root/capture/output" 2>&1; then
    cat "$root/capture/output" >&2; cat "$root/capture/docker.log" >&2; fail "Meta fixture failed"
  fi
  assert grep -q 'attestation, not an automated capacity measurement' "$root/capture/output"
  assert grep -q 'No application consumers were started' "$root/capture/output"
  assert test -f "$root/volumes/${project_name}_caddy_data/fixture"
  assert test -f "$root/volumes/${project_name}_caddy_config/fixture"
  assert grep -q 'CONFIG SET appendonly yes' "$root/capture/docker.log"
  assert grep -q 'compose .* up -d --no-deps --pull never app-redis' "$root/capture/docker.log"
  if grep -Eq 'compose .* up .* (backend|caddy|n8n|evolution)' "$root/capture/docker.log"; then
    fail "a non-Redis service was started"
  fi
  assert test -f "$root/capture/compose-started"
  assert_staged_inputs_cleaned "$root"
}

test_redis_keyspace_normalization_and_integrity_checks() {
  local root scenario
  root="$(make_fixture keyspace-avg-ttl)"
  run_restore "$root" STUB_KEYSPACE_SCENARIO=avg-ttl-diff > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "avg_ttl-only change failed keyspace verification"
  }
  assert grep -q 'Redis logical dataset verification passed.' "$root/capture/output"
  assert_staged_inputs_cleaned "$root"

  root="$(make_fixture keyspace-counts-decrease)"
  run_restore "$root" STUB_KEYSPACE_SCENARIO=counts-decrease > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "natural key and expiration count decreases failed recovery"
  }
  assert grep -qx 'before|3|2' "$root/capture/keyspace-output"
  assert grep -qx 'after|2|1' "$root/capture/keyspace-output"
  assert grep -qx 'compose|1|0' "$root/capture/keyspace-output"
  assert grep -q 'Redis logical dataset verification passed.' "$root/capture/output"
  assert_staged_inputs_cleaned "$root"

  for scenario in malformed missing; do
    root="$(make_fixture "keyspace-$scenario")"
    if run_restore "$root" STUB_KEYSPACE_SCENARIO="$scenario" > "$root/capture/output" 2>&1; then
      fail "$scenario keyspace output was accepted"
    fi
    assert grep -q 'Redis returned malformed keyspace verification output.' "$root/capture/output"
  done

  root="$(make_fixture keyspace-aof-disabled)"
  if run_restore "$root" STUB_COMPOSE_AOF_DISABLED=true > "$root/capture/output" 2>&1; then
    fail "AOF-disabled Compose Redis was accepted"
  fi
  assert grep -q 'AOF-enabled recovery Compose Redis did not report AOF enabled.' \
    "$root/capture/output"

  root="$(make_fixture keyspace-logical-digest-mismatch)"
  if run_restore "$root" STUB_LOGICAL_DIGEST_MISMATCH=true > "$root/capture/output" 2>&1; then
    fail "changed Redis logical dataset was accepted"
  fi
  assert grep -q 'Redis logical dataset changed during AOF recovery.' "$root/capture/output"
}

test_original_inputs_replaced_after_validation() {
  local root expected_inputs compose_calls
  root="$(make_fixture replaced-inputs)"
  run_restore "$root" STUB_REPLACE_INPUTS=true > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "replacement-input fixture failed"
  }
  assert grep -q '^replaced compose$' "$root/project/recovery.yml"
  assert grep -q '^replaced env$' "$root/project/recovery.env"
  expected_inputs="$(head -n 1 "$root/capture/compose-inputs")"
  compose_calls="$(wc -l < "$root/capture/compose-inputs" | tr -d '[:space:]')"
  assert test "$compose_calls" -ge 3
  assert test "$(grep -Fxc "$expected_inputs" "$root/capture/compose-inputs")" -eq "$compose_calls"
  assert_staged_inputs_cleaned "$root"
}

test_staging_capacity_preflight() {
  local root required expected=0 file
  root="$(make_fixture capacity-accounting)"
  run_restore "$root" > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "capacity-accounting fixture failed"
  }
  required="$(sed -n \
    's/^Temporary staging capacity preflight passed: \([0-9][0-9]*\) additional bytes required;.*$/\1/p' \
    "$root/capture/output")"
  for file in app_redis.rdb caddy_data.tar.gz caddy_config.tar.gz; do
    expected=$((expected + $(wc -c < "$root/snapshot/$file" | tr -d '[:space:]')))
  done
  for file in recovery.yml recovery.env; do
    expected=$((expected + $(wc -c < "$root/project/$file" | tr -d '[:space:]')))
  done
  assert test "$required" = "$expected"
  assert grep -q '^Logical regular-file size estimate for caddy_data: ' "$root/capture/output"
  assert grep -q '^Logical regular-file size estimate for caddy_config: ' "$root/capture/output"
  assert_staged_inputs_cleaned "$root"

  for mode in insufficient unavailable invalid; do
    root="$(make_fixture "capacity-$mode")"
    if run_restore "$root" "STUB_CAPACITY_MODE=$mode" > "$root/capture/output" 2>&1; then
      fail "staging capacity check accepted $mode capacity information"
    fi
    assert_not grep -q 'volume create' "$root/capture/docker.log"
    assert test -z "$(find "$root/volumes" -mindepth 1 -print -quit)"
    assert test ! -e "$root/capture/compose-inputs"
    assert_staged_inputs_cleaned "$root"
  done
}

test_docker_capacity_attestation() {
  local root
  for confirmation in unset no; do
    root="$(make_fixture "docker-capacity-attestation-$confirmation")"
    if [[ "$confirmation" == unset ]]; then
      if run_restore "$root" CONFIRM_DOCKER_VOLUME_CAPACITY= \
        > "$root/capture/output" 2>&1; then
        fail "missing Docker storage attestation was accepted"
      fi
    else
      if run_restore "$root" CONFIRM_DOCKER_VOLUME_CAPACITY="$confirmation" \
        > "$root/capture/output" 2>&1; then
        fail "incorrect Docker storage attestation was accepted"
      fi
    fi
    assert_not test -e "$root/capture/restic.log"
    assert_not grep -q '^run ' "$root/capture/docker.log"
    assert_not grep -q 'volume create' "$root/capture/docker.log"
    assert test -z "$(find "$root/volumes" -mindepth 1 -print -quit)"
  done
}

test_restic_snapshot_selection_and_identity() {
  local root
  root="$(make_fixture missing-selection)"
  if run_restore "$root" __MISSING__ > "$root/capture/output" 2>&1; then
    fail "missing snapshot selection was accepted"
  fi
  assert_not test -e "$root/capture/restic.log"

  root="$(make_fixture invalid-selection)"
  if run_restore "$root" invalid-id > "$root/capture/output" 2>&1; then
    fail "invalid snapshot selection was accepted"
  fi
  assert_not test -e "$root/capture/restic.log"

  root="$(make_fixture ambiguous-selection)"
  if run_restore "$root" aaaaaaaa STUB_AMBIGUOUS_SNAPSHOT=true \
    > "$root/capture/output" 2>&1; then
    fail "ambiguous snapshot prefix was accepted"
  fi
  assert_not grep -q '^restore ' "$root/capture/restic.log"

  root="$(make_fixture resolved-selection)"
  run_restore "$root" aaaaaaaa > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "short snapshot prefix did not resolve"
  }
  assert grep -q "^restore $full_snapshot_id --target " "$root/capture/restic.log"
  assert_not grep -q -- '--latest' "$root/capture/restic.log"
  assert_staged_inputs_cleaned "$root"

  root="$(make_fixture full-id-selection)"
  run_restore "$root" "$full_snapshot_id" > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "full snapshot ID was not accepted"
  }
  assert grep -q "^restore $full_snapshot_id --target " "$root/capture/restic.log"
  assert_staged_inputs_cleaned "$root"
}

test_v3_artifact_integrity_and_verified_staging() {
  local root restored mount_file artifact source

  root="$(make_fixture substituted-artifact)"
  printf 'substituted archive with wrong size' > "$root/snapshot/caddy_data.tar.gz"
  if run_restore "$root" > "$root/capture/output" 2>&1; then
    fail "archive with a mismatched size was accepted"
  fi
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  assert_staged_inputs_cleaned "$root"

  root="$(make_fixture modified-same-size)"
  python3 - "$root/snapshot/caddy_data.tar.gz" <<'PY'
import pathlib
import sys
path = pathlib.Path(sys.argv[1])
data = path.read_bytes()
path.write_bytes(bytes([data[0] ^ 1]) + data[1:])
PY
  if run_restore "$root" > "$root/capture/output" 2>&1; then
    fail "same-size archive with a mismatched checksum was accepted"
  fi
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  assert_staged_inputs_cleaned "$root"

  root="$(make_fixture replacement-after-staging)"
  run_restore "$root" STUB_MUTATE_SOURCE=true > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "staged artifacts did not survive source replacement"
  }
  restored="$(cat "$root/capture/restored-dir")"
  assert test -f "$root/capture/source-mutated"
  assert grep -q '^substituted archive$' "$root/capture/source-archive-after-mutation"
  assert grep -q '^mutated RDB after staging$' "$root/capture/source-rdb-after-mutation"
  assert test "$(cat "$root/volumes/${project_name}_caddy_data/fixture")" = caddy_data.tar.gz
  mount_file="$root/capture/artifact-mounts"
  while IFS='|' read -r artifact source; do
    case "$source" in
      */whatsapp-ip-volume-restore.*/verified-artifacts/*) ;;
      *) fail "container mounted an artifact outside private staging: $source" ;;
    esac
    [[ "$source" != "$restored/"* ]] || fail "container mounted the original Restic restore path"
  done < "$mount_file"
  assert test "$(grep -c '^app_redis.rdb|' "$mount_file")" -eq 1
  assert_staged_inputs_cleaned "$root"

  root="$(make_fixture legacy-v2-recovery)"
  sed 's/manifest_version=3/manifest_version=2/; /^archive_/d' \
    "$root/snapshot/manifest.txt" > "$root/snapshot/manifest-v2.txt"
  mv "$root/snapshot/manifest-v2.txt" "$root/snapshot/manifest.txt"
  if run_restore "$root" > "$root/capture/output" 2>&1; then
    fail "version 2 manifest was accepted for named-volume recovery"
  fi
  assert_not grep -q '^run ' "$root/capture/docker.log"
  assert_staged_inputs_cleaned "$root"
}

test_nested_snapshot_root_and_missing_artifact() {
  local root restored_root mount_file artifact source
  root="$(make_fixture nested-snapshot-layout)"
  run_restore "$root" STUB_NESTED_LAYOUT=true > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "nested snapshot manifest layout failed"
  }
  restored_root="$(cat "$root/capture/restored-snapshot-root")"
  assert test "$restored_root" = "$(cat "$root/capture/restored-dir")/var/backups/whatsapp-ip-agent"
  for artifact in manifest.txt caddy_data.tar.gz caddy_config.tar.gz app_redis.rdb; do
    assert grep -qx "$artifact" "$root/capture/restored-snapshot-files"
  done
  assert test "$(cat "$root/volumes/${project_name}_caddy_data/fixture")" = caddy_data.tar.gz
  mount_file="$root/capture/artifact-mounts"
  while IFS='|' read -r artifact source; do
    case "$source" in
      */whatsapp-ip-volume-restore.*/verified-artifacts/*) ;;
      *) fail "nested restore mounted an artifact outside private staging: $source" ;;
    esac
    [[ "$source" != "$restored_root/"* ]] || fail "nested restore mounted original snapshot artifacts"
  done < "$mount_file"
  assert_staged_inputs_cleaned "$root"

  root="$(make_fixture nested-missing-artifact)"
  rm "$root/snapshot/caddy_data.tar.gz"
  if run_restore "$root" STUB_NESTED_LAYOUT=true > "$root/capture/output" 2>&1; then
    fail "nested snapshot missing a required artifact was accepted"
  fi
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  assert_not grep -q '^run ' "$root/capture/docker.log"
  assert test ! -e "$root/capture/compose-inputs"
  assert_staged_inputs_cleaned "$root"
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
  assert_staged_inputs_cleaned "$root"
  root="$(make_fixture unsafe-rendered-compose)"
  if run_restore "$root" STUB_BAD_SERVICE_PROPERTY=true > "$root/capture/output" 2>&1; then
    fail "rendered Compose with an unallowlisted service property was accepted"
  fi
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  assert_not grep -q 'network create' "$root/capture/docker.log"
  assert_not grep -q '^run ' "$root/capture/docker.log"
  assert_not grep -q 'compose .* up ' "$root/capture/docker.log"
  assert_not grep -q 'compose .* create ' "$root/capture/docker.log"
  assert_staged_inputs_cleaned "$root"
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
  assert_staged_inputs_cleaned "$root"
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

test_helper_image_identity_preflight() {
  local root
  root="$(make_fixture daemon-amd64-canonical)"
  run_restore "$root" STUB_DAEMON_PLATFORM=linux/amd64 \
    RESTORE_HELPER_PLATFORM=linux/amd64 \
    STUB_PYTHON_PLATFORM=linux/amd64 STUB_ALPINE_PLATFORM=linux/amd64 \
    > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "canonical amd64 platform was rejected"
  }
  assert grep -q '^helper-exec|sha256:' "$root/capture/docker.log"

  root="$(make_fixture daemon-arm64-canonical)"
  run_restore "$root" STUB_DAEMON_PLATFORM=linux/arm64 \
    RESTORE_HELPER_PLATFORM=linux/arm64 \
    STUB_PYTHON_PLATFORM=linux/arm64 STUB_ALPINE_PLATFORM=linux/arm64 \
    > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "canonical arm64 platform was rejected"
  }
  assert grep -q '^helper-exec|sha256:' "$root/capture/docker.log"

  root="$(make_fixture daemon-aarch64-alias)"
  run_restore "$root" STUB_DAEMON_PLATFORM=linux/aarch64 \
    RESTORE_HELPER_PLATFORM=linux/arm64 \
    STUB_PYTHON_PLATFORM=linux/arm64 STUB_ALPINE_PLATFORM=linux/arm64 \
    > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "aarch64 daemon alias was not normalized"
  }
  assert grep -q '^helper-exec|sha256:' "$root/capture/docker.log"

  root="$(make_fixture image-architecture-aliases)"
  run_restore "$root" STUB_DAEMON_PLATFORM=linux/amd64 \
    RESTORE_HELPER_PLATFORM=linux/x86_64 \
    STUB_PYTHON_PLATFORM=linux/x86_64 STUB_ALPINE_PLATFORM=linux/x86_64 \
    > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "x86_64 configured/image aliases were rejected"
  }
  assert grep -q '^helper-exec|sha256:' "$root/capture/docker.log"

  root="$(make_fixture daemon-x86-64-alias)"
  run_restore "$root" STUB_DAEMON_PLATFORM=linux/x86_64 \
    RESTORE_HELPER_PLATFORM=linux/amd64 \
    STUB_PYTHON_PLATFORM=linux/amd64 STUB_ALPINE_PLATFORM=linux/amd64 \
    > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" >&2; fail "x86_64 daemon alias was not normalized"
  }
  assert grep -q '^helper-exec|sha256:' "$root/capture/docker.log"

  for setting in \
    RESTORE_HELPER_IMAGE= \
    RESTORE_HELPER_IMAGE=python:3.12-alpine \
    RESTORE_ALPINE_IMAGE= \
    RESTORE_ALPINE_IMAGE=alpine:3.20@sha256:$test_alpine_digest \
    RESTORE_ALPINE_IMAGE=alpine:3.24; do
    root="$(make_fixture "missing-or-tag-only-${setting%%=*}")"
    if run_restore "$root" "$setting" > "$root/capture/output" 2>&1; then
      fail "missing or tag-only helper image configuration was accepted"
    fi
    assert_not grep -q 'volume create' "$root/capture/docker.log"
    assert_not grep -q '^run ' "$root/capture/docker.log"
    assert test -z "$(find "$root/volumes" -mindepth 1 -print -quit)"
  done

  for failure in \
    STUB_PYTHON_IMAGE_MISSING=true \
    STUB_PYTHON_REPODIGEST=missing \
    STUB_PYTHON_REPODIGEST=mismatch \
    STUB_PYTHON_IMAGE_ID=invalid-image-id \
    STUB_DAEMON_PLATFORM=linux/arm64 \
    STUB_DAEMON_PLATFORM=linux/armv8 \
    RESTORE_HELPER_PLATFORM=darwin/amd64 \
    STUB_PYTHON_PLATFORM=linux/arm64 \
    STUB_ALPINE_IMAGE_MISSING=true \
    STUB_ALPINE_REPODIGEST=missing \
    STUB_ALPINE_REPODIGEST=mismatch \
    STUB_ALPINE_IMAGE_ID=invalid-image-id \
    STUB_ALPINE_PLATFORM=linux/arm64; do
    root="$(make_fixture "helper-identity-${failure%%=*}")"
    if run_restore "$root" "$failure" > "$root/capture/output" 2>&1; then
      fail "invalid helper image identity or platform was accepted: $failure"
    fi
    assert_not grep -q 'volume create' "$root/capture/docker.log"
    assert_not grep -q '^run ' "$root/capture/docker.log"
    assert test -z "$(find "$root/volumes" -mindepth 1 -print -quit)"
  done

  for unknown_arch in armv8 riscv64; do
    root="$(make_fixture "unknown-platform-$unknown_arch")"
    if run_restore "$root" \
      "STUB_DAEMON_PLATFORM=linux/$unknown_arch" \
      "RESTORE_HELPER_PLATFORM=linux/$unknown_arch" \
      "STUB_PYTHON_PLATFORM=linux/$unknown_arch" \
      "STUB_ALPINE_PLATFORM=linux/$unknown_arch" \
      > "$root/capture/output" 2>&1; then
      fail "unsupported architecture accepted when all platform values matched: $unknown_arch"
    fi
    assert_not grep -q '^helper-exec|' "$root/capture/docker.log"
    assert_not grep -q 'volume create' "$root/capture/docker.log"
    assert_not grep -q '^run ' "$root/capture/docker.log"
    assert test -z "$(find "$root/volumes" -mindepth 1 -print -quit)"
  done
}

test_helper_image_execution_identity() {
  local root helper_runs cidfiles cidfile_count cidfile_invocations volume_check_names
  root="$(make_fixture verified-helper-images)"
  run_restore "$root" STUB_REPLACE_HELPER_TAGS=true > "$root/capture/output" 2>&1 || {
    cat "$root/capture/output" "$root/capture/docker.log" >&2
    fail "verified helper image restore fixture failed"
  }
  helper_runs="$(grep '^helper-exec|' "$root/capture/docker.log")"
  assert test -f "$root/capture/helper-tags-replaced-after-verification"
  assert grep -q "^helper-exec|$test_python_image_id|" <<< "$helper_runs"
  assert grep -q "^helper-exec|$test_alpine_image_id|" <<< "$helper_runs"
  assert grep -Fq \
    "helper-exec|$test_alpine_image_id|run --pull=never" <<< "$helper_runs"
  assert grep -Fq -- \
    "--entrypoint sh $test_alpine_image_id -ec test -z \"\$(find /target -mindepth 1 -print -quit)\"" \
    <<< "$helper_runs"
  assert_not grep -q 'helper-exec|python:3.12-alpine' <<< "$helper_runs"
  assert_not grep -q 'helper-exec|alpine:3.24' <<< "$helper_runs"
  cidfiles="$(grep '^run --pull=never --cidfile ' "$root/capture/docker.log" |
    sed -E 's/^run --pull=never --cidfile ([^ ]+) --name ([^ ]+).*/\1|\2/' |
    sort -u)"
  cidfile_count="$(wc -l <<< "$cidfiles" | tr -d '[:space:]')"
  cidfile_invocations="$(grep -c '^run --pull=never --cidfile ' "$root/capture/docker.log")"
  assert test "$cidfile_count" -gt 3
  assert test "$cidfile_count" -eq "$cidfile_invocations"
  volume_check_names="$(grep '^run --pull=never --cidfile ' "$root/capture/docker.log" |
    sed -E 's/^run --pull=never --cidfile ([^ ]+) --name ([^ ]+).*/\2/' |
    grep 'volume-check-' | sort -u)"
  assert test "$(wc -l <<< "$volume_check_names" | tr -d '[:space:]')" -gt 1
  assert test "$(grep -c '^rm dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd$' \
    "$root/capture/docker.log")" -eq "$(grep -c '^run --pull=never --cidfile ' \
    "$root/capture/docker.log")"
  assert_not grep -Eq '(^| )pull( |$)' "$root/capture/docker.log"
  assert grep -q 'run --pull=never' "$root/capture/docker.log"
  assert grep -q '^rm dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd$' \
    "$root/capture/docker.log"

  root="$(make_fixture helper-container-image-mismatch)"
  if run_restore "$root" STUB_HELPER_CONTAINER_IMAGE_MISMATCH=true \
    > "$root/capture/output" 2>&1; then
    fail "helper container with a mismatched image ID was accepted"
  fi
  assert grep -q '^rm dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd$' \
    "$root/capture/docker.log"
  assert_not grep -q 'volume create' "$root/capture/docker.log"
  assert_not grep -q 'compose .* up -d' "$root/capture/docker.log"
  assert test -z "$(find "$root/volumes" -mindepth 1 -print -quit)"
}

test_repeated_helper_name_uses_distinct_cidfiles() {
  local harness="$test_root/repeated-helper-name.sh"
  sed -n '/^run_verified_helper() {/,/^}/p' "$script_dir/restore-volumes.sh" > "$harness"
  cat >> "$harness" <<'HARNESS'
set -Eeuo pipefail
temp_dir="$1"
cid_log="$2"
removed_log="$3"
operation_id=0123456789abcdef01234567
RECOVERY_PROJECT_NAME="whatsapp-ip-recovery-$operation_id"
helper_invocation_count=0
run_count=0
image_id=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
docker() {
  local action="$1"
  shift
  case "$action" in
    run)
      local cidfile="" name=""
      while (($#)); do
        case "$1" in
          --cidfile) cidfile="$2"; shift 2 ;;
          --name) name="$2"; shift 2 ;;
          *) shift ;;
        esac
      done
      [[ -n "$cidfile" && -n "$name" && ! -e "$cidfile" ]] || return 1
      run_count=$((run_count + 1))
      printf '%064d\n' "$run_count" > "$cidfile"
      printf '%s|%s\n' "$cidfile" "$name" >> "$cid_log"
      ;;
    inspect)
      local id="${*: -1}"
      printf '%s|/same-helper-name|%s|%s|same-role\n' \
        "$image_id" "$operation_id" "$RECOVERY_PROJECT_NAME"
      ;;
    rm)
      printf '%s\n' "${*: -1}" >> "$removed_log"
      ;;
    *) return 1 ;;
  esac
}
run_verified_helper "$image_id" same-role same-helper-name \
  --label "io.whatsapp-ip.restore.operation=$operation_id" -- -c true
run_verified_helper "$image_id" same-role same-helper-name \
  --label "io.whatsapp-ip.restore.operation=$operation_id" -- -c true
[[ "$run_count" == 2 ]]
[[ "$(wc -l < "$removed_log" | tr -d '[:space:]')" == 2 ]]
[[ "$(sort -u "$removed_log" | wc -l | tr -d '[:space:]')" == 2 ]]
read -r first_cid first_name < <(head -n 1 "$cid_log" | tr '|' ' ')
read -r second_cid second_name < <(tail -n 1 "$cid_log" | tr '|' ' ')
[[ "$first_name" == same-helper-name && "$second_name" == same-helper-name ]]
[[ "$first_cid" != "$second_cid" ]]
HARNESS
  if ! bash "$harness" "$test_root" "$test_root/repeated-helper-cids.txt" \
    "$test_root/repeated-helper-removals.txt"; then
    fail "repeated helper name did not receive independent CID files"
  fi
}

test_helper_image_identity_preflight
test_helper_image_execution_identity
test_repeated_helper_name_uses_distinct_cidfiles
test_isolated_meta_restore_and_only_redis_service_start
test_redis_keyspace_normalization_and_integrity_checks
test_original_inputs_replaced_after_validation
test_staging_capacity_preflight
test_docker_capacity_attestation
test_restic_snapshot_selection_and_identity
test_v3_artifact_integrity_and_verified_staging
test_nested_snapshot_root_and_missing_artifact
test_provider_and_n8n_conditioning
test_invalid_identity_nonempty_and_failures_are_safe
printf 'All volume restoration orchestration tests passed.\n'
