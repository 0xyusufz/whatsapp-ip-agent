#!/usr/bin/env bash

load_backup_manifest() {
  local manifest="$1"
  local parsed

  [[ -f "$manifest" && -r "$manifest" ]] || {
    echo "Backup manifest is missing or unreadable." >&2
    return 1
  }

  parsed="$(awk '
    function archive_metadata_valid(key, required, size_key, sha_key, size, sha) {
      size_key = "archive_" key "_size_bytes"
      sha_key = "archive_" key "_sha256"
      if (!required) {
        return !(size_key in values) && !(sha_key in values)
      }
      if (!(size_key in values) || !(sha_key in values)) return 0
      size = values[size_key]
      sha = values[sha_key]
      return size ~ /^[0-9]{1,18}$/ && size !~ /^0+$/ &&
        sha ~ /^[[:xdigit:]]{64}$/
    }

    BEGIN { FS = "=" }
    {
      separator = index($0, "=")
      if (separator < 2) {
        invalid = 1
        next
      }
      key = substr($0, 1, separator - 1)
      value = substr($0, separator + 1)
      if (key !~ /^[a-z][a-z0-9_]*$/ || key in seen) {
        invalid = 1
        next
      }
      seen[key] = 1
      values[key] = value
    }
    END {
      if (invalid ||
          !("created_at_utc" in values) ||
          !("compose_file" in values) ||
          !("git_revision" in values) ||
          !("whatsapp_provider" in values) ||
          !("app_database" in values) ||
          !("evolution_database" in values)) {
        exit 1
      }
      if (values["created_at_utc"] !~ /^[0-9]{8}T[0-9]{6}Z$/ ||
          values["compose_file"] == "" ||
          values["git_revision"] == "") {
        exit 1
      }
      if (values["whatsapp_provider"] != "meta" &&
          values["whatsapp_provider"] != "evolution") {
        exit 1
      }
      if (values["app_database"] !~ /^[A-Za-z0-9_]+$/ ||
          values["evolution_database"] !~ /^[A-Za-z0-9_]+$/) {
        exit 1
      }

      manifest_version = 1
      if ("manifest_version" in values) {
        if (values["manifest_version"] !~ /^[0-9]+$/ ||
            (values["manifest_version"] != "2" &&
             values["manifest_version"] != "3")) {
          exit 1
        }
        manifest_version = values["manifest_version"]
      }
      if (manifest_version >= 2) {
        if (!("redis_artifact" in values) ||
            values["redis_artifact"] != "app_redis.rdb" ||
            !("redis_artifact_format" in values) ||
            values["redis_artifact_format"] != "rdb" ||
            !("redis_version" in values) ||
            values["redis_version"] !~ /^7\.[0-9]+\.[0-9]+$/ ||
            !("redis_image" in values) ||
            values["redis_image"] != "redis:7-alpine" ||
            !("redis_image_id" in values) ||
            values["redis_image_id"] !~ /^sha256:[[:xdigit:]]{64}$/ ||
            !("redis_artifact_size_bytes" in values) ||
            values["redis_artifact_size_bytes"] !~ /^[0-9]{1,18}$/ ||
            values["redis_artifact_size_bytes"] == "0" ||
            !("redis_artifact_sha256" in values) ||
            values["redis_artifact_sha256"] !~ /^[[:xdigit:]]{64}$/) {
          exit 1
        }
      }

      if (!("n8n_backup" in values)) {
        if (!("n8n_database" in values) ||
            values["n8n_database"] !~ /^[A-Za-z0-9_]+$/ ||
            "n8n_exclusion" in values) {
          exit 1
        }
        n8n_mode = "enabled"
      } else if (values["n8n_backup"] == "enabled") {
        if (!("n8n_database" in values) ||
            values["n8n_database"] !~ /^[A-Za-z0-9_]+$/ ||
            "n8n_exclusion" in values) {
          exit 1
        }
        n8n_mode = "enabled"
      } else if (values["n8n_backup"] == "excluded") {
        if ("n8n_database" in values ||
            values["n8n_exclusion"] != "explicitly_disabled_by_configuration") {
          exit 1
        }
        n8n_mode = "excluded"
      } else {
        exit 1
      }

      if (manifest_version == 3) {
        if (!archive_metadata_valid("caddy_data", 1) ||
            !archive_metadata_valid("caddy_config", 1) ||
            !archive_metadata_valid("evolution_redis_data",
              values["whatsapp_provider"] == "evolution") ||
            !archive_metadata_valid("n8n_data", n8n_mode == "enabled")) {
          exit 1
        }
      }

      n8n_database = values["n8n_database"]
      if (n8n_database == "") n8n_database = "-"
      caddy_data_size = values["archive_caddy_data_size_bytes"]
      caddy_data_sha = values["archive_caddy_data_sha256"]
      caddy_config_size = values["archive_caddy_config_size_bytes"]
      caddy_config_sha = values["archive_caddy_config_sha256"]
      evolution_redis_size = values["archive_evolution_redis_data_size_bytes"]
      evolution_redis_sha = values["archive_evolution_redis_data_sha256"]
      n8n_data_size = values["archive_n8n_data_size_bytes"]
      n8n_data_sha = values["archive_n8n_data_sha256"]
      printf "%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s\n", manifest_version, \
        values["redis_artifact"], values["redis_artifact_format"], \
        values["redis_version"], values["redis_image"], \
        values["redis_image_id"], values["redis_artifact_size_bytes"], \
        values["redis_artifact_sha256"], values["whatsapp_provider"], \
        values["app_database"], values["evolution_database"], \
        n8n_mode, n8n_database, caddy_data_size, caddy_data_sha, \
        caddy_config_size, caddy_config_sha, evolution_redis_size, \
        evolution_redis_sha, n8n_data_size, n8n_data_sha
    }
  ' "$manifest")" || {
    echo "Backup manifest is malformed or ambiguous." >&2
    return 1
  }

  IFS='|' read -r backup_manifest_version backup_manifest_redis_artifact \
    backup_manifest_redis_artifact_format backup_manifest_redis_version \
    backup_manifest_redis_image backup_manifest_redis_image_id \
    backup_manifest_redis_size_bytes backup_manifest_redis_sha256 \
    backup_manifest_provider backup_manifest_app_database \
    backup_manifest_evolution_database backup_manifest_n8n_mode \
    backup_manifest_n8n_database backup_manifest_caddy_data_size_bytes \
    backup_manifest_caddy_data_sha256 backup_manifest_caddy_config_size_bytes \
    backup_manifest_caddy_config_sha256 \
    backup_manifest_evolution_redis_data_size_bytes \
    backup_manifest_evolution_redis_data_sha256 \
    backup_manifest_n8n_data_size_bytes backup_manifest_n8n_data_sha256 \
    <<< "$parsed"
}

require_backup_artifacts() {
  local root="$1"
  local scope="$2"
  local n8n_mode="$3"
  local provider="$4"
  local required_file
  local required_files=(globals.sql application.dump)

  if [[ "$provider" == evolution ]]; then
    required_files+=(evolution.dump)
  fi

  case "$scope" in
    database)
      if [[ "$n8n_mode" == enabled ]]; then
        required_files+=(n8n.dump)
      fi
      ;;
    verification)
      required_files+=(caddy_data.tar.gz caddy_config.tar.gz)
      if [[ "${backup_manifest_version:-1}" -ge 2 ]]; then
        required_files+=("$backup_manifest_redis_artifact")
      fi
      if [[ "$n8n_mode" == enabled ]]; then
        required_files+=(n8n.dump n8n_data.tar.gz)
      fi
      if [[ "$provider" == evolution ]]; then
        required_files+=(evolution_redis_data.tar.gz)
      fi
      ;;
    *)
      echo "Unknown backup artifact validation scope." >&2
      return 1
      ;;
  esac

  for required_file in "${required_files[@]}"; do
    if [[ ! -f "$root/$required_file" ]]; then
      echo "Restored snapshot is missing $required_file" >&2
      return 1
    fi
  done
}
