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

test_included_manifest_and_artifacts
test_excluded_manifest_and_artifacts
test_legacy_manifest_is_included
test_missing_non_n8n_artifacts_still_fail
test_evolution_artifacts_remain_required
test_missing_and_ambiguous_manifests_fail
printf 'All restore manifest compatibility tests passed.\n'
