#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
source "$script_dir/backup-manifest.sh"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/whatsapp-ip-restore-manifest.XXXXXX")"
trap 'rm -rf -- "$test_root"' EXIT

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

assert() {
  "$@" || fail "assertion failed: $*"
}

write_common_manifest() {
  cat > "$1" <<'EOF'
created_at_utc=20261020T030000Z
compose_file=docker-compose.prod.yml
whatsapp_provider=meta
git_revision=0123456789abcdef
app_database=whatsapp_agent
evolution_database=evolution
EOF
}

make_database_artifacts() {
  local root="$1"
  mkdir -p "$root"
  : > "$root/globals.sql"
  : > "$root/application.dump"
}

make_verification_artifacts() {
  local root="$1"
  make_database_artifacts "$root"
  : > "$root/caddy_data.tar.gz"
  : > "$root/caddy_config.tar.gz"
}

write_v2_redis_metadata() {
  local manifest="$1" rdb="$2"
  printf 'redis_artifact=app_redis.rdb\nredis_artifact_format=rdb\n' >> "$manifest"
  printf 'redis_version=7.4.2\nredis_image=redis:7-alpine\n' >> "$manifest"
  printf 'redis_image_id=sha256:%064d\n' 0 >> "$manifest"
  printf 'redis_artifact_size_bytes=%s\n' "$(wc -c < "$rdb" | tr -d '[:space:]')" >> "$manifest"
  printf 'redis_artifact_sha256=%s\n' "$(openssl dgst -sha256 "$rdb" | awk '{print $NF}')" >> "$manifest"
}

write_v3_archive_metadata() {
  local manifest="$1" key="$2" file="$3"
  printf 'archive_%s_size_bytes=%s\n' "$key" "$(wc -c < "$file" | tr -d '[:space:]')" >> "$manifest"
  printf 'archive_%s_sha256=%s\n' "$key" "$(openssl dgst -sha256 "$file" | awk '{print $NF}')" >> "$manifest"
}

test_included_manifest_and_artifacts() {
  local root="$test_root/included"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  printf 'n8n_backup=enabled\nn8n_database=n8n\n' >> "$root/manifest.txt"
  make_verification_artifacts "$root"
  : > "$root/n8n.dump"
  : > "$root/n8n_data.tar.gz"

  load_backup_manifest "$root/manifest.txt"
  assert test "$backup_manifest_n8n_mode" = enabled
  assert test "$backup_manifest_n8n_database" = n8n
  require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"
  require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"
  rm "$root/n8n_data.tar.gz"
  if require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"; then
    fail "included snapshot accepted a missing n8n volume archive"
  fi
}

test_excluded_manifest_and_artifacts() {
  local root="$test_root/excluded"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  printf 'n8n_backup=excluded\nn8n_exclusion=explicitly_disabled_by_configuration\n' >> "$root/manifest.txt"
  make_verification_artifacts "$root"

  load_backup_manifest "$root/manifest.txt"
  assert test "$backup_manifest_n8n_mode" = excluded
  assert test "$backup_manifest_n8n_database" = -
  require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"
  require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"
}

test_legacy_manifest_is_included() {
  local root="$test_root/legacy"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  printf 'n8n_database=n8n\n' >> "$root/manifest.txt"
  make_database_artifacts "$root"
  : > "$root/n8n.dump"

  load_backup_manifest "$root/manifest.txt"
  assert test "$backup_manifest_n8n_mode" = enabled
  assert test "$backup_manifest_n8n_database" = n8n
  require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"

  rm "$root/n8n.dump"
  if require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"; then
    fail "legacy included snapshot accepted a missing n8n dump"
  fi
}

test_missing_non_n8n_artifacts_still_fail() {
  local root="$test_root/missing-common"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  printf 'n8n_backup=excluded\nn8n_exclusion=explicitly_disabled_by_configuration\n' >> "$root/manifest.txt"
  make_database_artifacts "$root"
  : > "$root/caddy_config.tar.gz"
  load_backup_manifest "$root/manifest.txt"

  if require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"; then
    fail "excluded snapshot accepted a missing required Caddy archive"
  fi
  rm "$root/application.dump"
  if require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"; then
    fail "excluded snapshot accepted a missing application dump"
  fi
}

test_evolution_artifacts_remain_required() {
  local root="$test_root/evolution"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  sed 's/whatsapp_provider=meta/whatsapp_provider=evolution/' "$root/manifest.txt" > "$root/manifest.new"
  mv "$root/manifest.new" "$root/manifest.txt"
  printf 'n8n_backup=excluded\nn8n_exclusion=explicitly_disabled_by_configuration\n' >> "$root/manifest.txt"
  make_verification_artifacts "$root"
  load_backup_manifest "$root/manifest.txt"

  if require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"; then
    fail "Evolution snapshot accepted a missing Evolution dump"
  fi
  : > "$root/evolution.dump"
  if require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"; then
    fail "Evolution snapshot accepted a missing Evolution Redis archive"
  fi
}

test_missing_and_ambiguous_manifests_fail() {
  local root="$test_root/invalid"
  mkdir -p "$root"
  if load_backup_manifest "$root/missing.txt"; then
    fail "missing manifest was accepted"
  fi

  write_common_manifest "$root/manifest.txt"
  printf 'n8n_backup=excluded\nn8n_exclusion=explicitly_disabled_by_configuration\nn8n_database=n8n\n' >> "$root/manifest.txt"
  if load_backup_manifest "$root/manifest.txt"; then
    fail "conflicting n8n exclusion manifest was accepted"
  fi

  write_common_manifest "$root/manifest.txt"
  printf 'n8n_database=n8n\nn8n_database=other\n' >> "$root/manifest.txt"
  if load_backup_manifest "$root/manifest.txt"; then
    fail "duplicate legacy n8n database entry was accepted"
  fi

  printf 'not-a-manifest-line\n' >> "$root/manifest.txt"
  if load_backup_manifest "$root/manifest.txt"; then
    fail "malformed manifest line was accepted"
  fi
}

test_version_two_remains_supported_for_existing_workflows() {
  local root="$test_root/version-two"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  printf 'n8n_backup=excluded\nn8n_exclusion=explicitly_disabled_by_configuration\n' >> "$root/manifest.txt"
  make_verification_artifacts "$root"
  printf 'REDIS0009fixture\n' > "$root/app_redis.rdb"
  printf 'manifest_version=2\n' >> "$root/manifest.txt"
  write_v2_redis_metadata "$root/manifest.txt" "$root/app_redis.rdb"

  load_backup_manifest "$root/manifest.txt"
  assert test "$backup_manifest_version" = 2
  require_backup_artifacts "$root" database "$backup_manifest_n8n_mode" "$backup_manifest_provider"
  require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"
}

test_version_three_archive_integrity_metadata() {
  local root="$test_root/version-three"
  mkdir -p "$root"
  write_common_manifest "$root/manifest.txt"
  printf 'manifest_version=3\n' >> "$root/manifest.txt"
  printf 'n8n_backup=excluded\nn8n_exclusion=explicitly_disabled_by_configuration\n' >> "$root/manifest.txt"
  make_verification_artifacts "$root"
  printf 'REDIS0009fixture\n' > "$root/app_redis.rdb"
  write_v2_redis_metadata "$root/manifest.txt" "$root/app_redis.rdb"
  printf 'archive-data' > "$root/caddy_data.tar.gz"
  printf 'archive-config' > "$root/caddy_config.tar.gz"
  write_v3_archive_metadata "$root/manifest.txt" caddy_data "$root/caddy_data.tar.gz"
  write_v3_archive_metadata "$root/manifest.txt" caddy_config "$root/caddy_config.tar.gz"

  load_backup_manifest "$root/manifest.txt"
  assert test "$backup_manifest_version" = 3
  assert test "$backup_manifest_caddy_data_size_bytes" = 12
  require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"

  cp "$root/manifest.txt" "$root/missing-metadata.txt"
  sed '/archive_caddy_data_sha256=/d' "$root/missing-metadata.txt" > "$root/invalid.txt"
  if load_backup_manifest "$root/invalid.txt"; then
    fail "version 3 manifest without required archive metadata was accepted"
  fi
  sed 's/archive_caddy_config_size_bytes=14/archive_caddy_config_size_bytes=0/' \
    "$root/manifest.txt" > "$root/invalid.txt"
  if load_backup_manifest "$root/invalid.txt"; then
    fail "version 3 manifest with an empty archive size was accepted"
  fi
  sed 's/archive_caddy_config_sha256=.*/archive_caddy_config_sha256=invalid/' \
    "$root/manifest.txt" > "$root/invalid.txt"
  if load_backup_manifest "$root/invalid.txt"; then
    fail "version 3 manifest with an invalid archive checksum was accepted"
  fi

  sed 's/whatsapp_provider=meta/whatsapp_provider=evolution/' \
    "$root/manifest.txt" | sed 's/n8n_backup=excluded/n8n_backup=enabled/; /n8n_exclusion=/d' \
    > "$root/conditional.txt"
  printf 'n8n_database=n8n\n' >> "$root/conditional.txt"
  for artifact in evolution_redis_data.tar.gz n8n_data.tar.gz; do
    printf 'conditional-%s' "$artifact" > "$root/$artifact"
    case "$artifact" in
      evolution_redis_data.tar.gz) key=evolution_redis_data ;;
      n8n_data.tar.gz) key=n8n_data ;;
    esac
    write_v3_archive_metadata "$root/conditional.txt" "$key" "$root/$artifact"
  done
  : > "$root/evolution.dump"
  : > "$root/n8n.dump"
  load_backup_manifest "$root/conditional.txt"
  assert test "$backup_manifest_provider" = evolution
  assert test "$backup_manifest_n8n_mode" = enabled
  require_backup_artifacts "$root" verification "$backup_manifest_n8n_mode" "$backup_manifest_provider"

  sed '/archive_n8n_data_sha256=/d' "$root/conditional.txt" > "$root/invalid.txt"
  if load_backup_manifest "$root/invalid.txt"; then
    fail "enabled n8n manifest without n8n archive metadata was accepted"
  fi
}

test_included_manifest_and_artifacts
test_excluded_manifest_and_artifacts
test_legacy_manifest_is_included
test_missing_non_n8n_artifacts_still_fail
test_evolution_artifacts_remain_required
test_missing_and_ambiguous_manifests_fail
test_version_two_remains_supported_for_existing_workflows
test_version_three_archive_integrity_metadata
printf 'All restore manifest compatibility tests passed.\n'
