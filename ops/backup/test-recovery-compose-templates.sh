#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

ci_required=false
case "${CI:-}" in
  ""|0|false|FALSE) ;;
  *) ci_required=true ;;
esac

compose_version=""
if command -v docker >/dev/null 2>&1; then
  compose_version="$(docker compose version 2>/dev/null || true)"
fi

if [[ -z "$compose_version" ]]; then
  if [[ "$ci_required" == true ]]; then
    echo "Docker Compose v5.1.3 is required in CI but is unavailable." >&2
    exit 1
  fi
  echo "SKIP: Docker Compose v5.1.3 is unavailable; recovery template rendering was not tested."
  exit 0
fi

if [[ ! "$compose_version" =~ v5\.1\.3([[:space:]]|$) ]]; then
  echo "Unsupported Docker Compose version; expected v5.1.3, got: $compose_version" >&2
  exit 1
fi

umask 077
temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/recovery-compose-templates.XXXXXXXX")"
chmod 700 "$temp_dir"
trap 'rm -rf -- "$temp_dir"' EXIT

cases=(
  "recovery-compose-meta-excluded.yml meta excluded"
  "recovery-compose-meta-n8n.yml meta enabled"
  "recovery-compose-evolution-excluded.yml evolution excluded"
  "recovery-compose-evolution-n8n.yml evolution enabled"
)

for test_case in "${cases[@]}"; do
  read -r template provider n8n_mode <<< "$test_case"
  operation_id="$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
  project="whatsapp-ip-recovery-$operation_id"
  env_file="$temp_dir/recovery.env"
  rendered="$temp_dir/$template.json"

  printf 'RECOVERY_PROJECT_NAME=%s\nRECOVERY_OPERATION_ID=%s\n' \
    "$project" "$operation_id" > "$env_file"
  chmod 600 "$env_file"
  : > "$rendered"
  chmod 600 "$rendered"

  env -i "PATH=$PATH" "HOME=$HOME" \
    docker compose --env-file "$env_file" \
      -f "$script_dir/$template" \
      --project-directory "$temp_dir" \
      -p "$project" config --format json > "$rendered"

  python3 "$script_dir/restore-volume-archive.py" validate-compose \
    "$rendered" "$project" "$operation_id" "$provider" "$n8n_mode" \
    "redis:7-alpine" >/dev/null
  echo "PASS: $template ($provider, n8n $n8n_mode)"
done

echo "Recovery Compose template rendering passed with Docker Compose v5.1.3."
