#!/usr/bin/env python3

import argparse
import ctypes
import json
import os
import re
import shutil
import stat
import sys
import tarfile
import tempfile
from pathlib import PurePosixPath


ARCHIVE_MAPPINGS = {
    "caddy_data.tar.gz": ("caddy_data", "caddy", "/data", "always"),
    "caddy_config.tar.gz": ("caddy_config", "caddy", "/config", "always"),
    "evolution_redis_data.tar.gz": (
        "evolution_redis_data",
        "evolution-redis",
        "/data",
        "evolution",
    ),
    "n8n_data.tar.gz": ("n8n_data", "n8n", "/home/node/.n8n", "n8n"),
}
OPERATION_LABEL = "io.whatsapp-ip.restore.operation"
VOLUME_SERVICES = {
    "app_redis_data": ("app-redis", "/data", "always"),
    "caddy_data": ("caddy", "/data", "always"),
    "caddy_config": ("caddy", "/config", "always"),
    "evolution_redis_data": ("evolution-redis", "/data", "evolution"),
    "n8n_data": ("n8n", "/home/node/.n8n", "n8n"),
}
SERVICE_VOLUMES = {
    "app-redis": ("app_redis_data",),
    "caddy": ("caddy_data", "caddy_config"),
    "evolution-redis": ("evolution_redis_data",),
    "n8n": ("n8n_data",),
}
COMPOSE_SERVICE_KEYS = {
    "image",
    "command",
    "entrypoint",
    "labels",
    "networks",
    "volumes",
}
SERVICE_IMAGES = {
    "caddy": "caddy:2-alpine",
    "evolution-redis": "redis:7-alpine",
    "n8n": "docker.n8n.io/n8nio/n8n:2.44.7",
}
REDIS_AOF_COMMAND = ["redis-server", "--appendonly", "yes"]
# The recovery helper runs on POSIX Linux/macOS, where uid_t and gid_t use
# the platform C unsigned-int width accepted by os.chown.
UID_GID_MAX = (1 << (ctypes.sizeof(ctypes.c_uint) * 8)) - 1


def fail(message):
    raise ValueError(message)


def _validate_numeric_ownership(member):
    for label, value in (("UID", member.uid), ("GID", member.gid)):
        if type(value) is not int or value < 0 or value >= UID_GID_MAX:
            fail(f"Volume archive contains invalid numeric {label} metadata.")


def _validate_open_archive(archive):
    seen = set()
    root = None
    regular_files = 0
    member_types = {}
    members = archive.getmembers()
    if not members:
        fail("Volume archive is empty.")
    for member in members:
        name = member.name
        if not name or "\x00" in name:
            fail("Volume archive contains an invalid path.")
        path_object = PurePosixPath(name)
        if path_object.is_absolute() or any(part == ".." for part in path_object.parts):
            fail("Volume archive contains an absolute or traversing path.")
        normalized = str(path_object)
        if member.issym() or member.islnk():
            fail("Volume archive links are not accepted.")
        if not (member.isdir() or member.isreg()):
            fail("Volume archive contains a special file.")
        _validate_numeric_ownership(member)
        if member.isreg() and (type(member.size) is not int or member.size < 0):
            fail("Volume archive contains an invalid regular-file size.")
        if member.mode & 0o6000:
            fail("Volume archive contains setuid or setgid permission bits.")
        if member.mode & stat.S_ISVTX and (
            not member.isdir() or not member.mode & stat.S_IWOTH
        ):
            fail("Volume archive contains an unsafe sticky permission bit.")
        if normalized in ("", "."):
            if not member.isdir() or root is not None:
                fail("Volume archive has an invalid root entry.")
            root = member
            continue
        if normalized in seen:
            fail("Volume archive contains duplicate paths.")
        seen.add(normalized)
        parts = PurePosixPath(normalized).parts
        for index in range(1, len(parts)):
            ancestor = "/".join(parts[:index])
            if member_types.get(ancestor) != "dir":
                fail("Volume archive has a missing or non-directory parent.")
        member_types[normalized] = "dir" if member.isdir() else "file"
        if member.isreg():
            regular_files += 1
    if root is None or regular_files == 0:
        fail("Volume archive must contain a root directory and regular files.")
    return members, root


def validate_archive(path):
    try:
        with open(path, "rb") as archive_file:
            with tarfile.open(fileobj=archive_file, mode="r:gz") as archive:
                return _validate_open_archive(archive)
    except (OSError, tarfile.TarError) as error:
        fail(f"Cannot read volume archive: {error}")


def archive_logical_size(path):
    members, _ = validate_archive(path)
    total = 0
    for member in members:
        if member.isreg():
            if type(member.size) is not int or member.size < 0:
                fail("Volume archive contains an invalid regular-file size.")
            total += member.size
    return total


def check_staging_capacity(destination, copies):
    try:
        destination_stat = os.stat(destination, follow_symlinks=False)
        if not stat.S_ISDIR(destination_stat.st_mode):
            fail("Staging destination is not a directory.")
        if os.listdir(destination):
            fail("Staging destination is not empty before capacity preflight.")
        capacity = os.statvfs(destination)
        available_blocks = capacity.f_bavail
        fragment_size = capacity.f_frsize
    except (AttributeError, OSError, TypeError, ValueError) as error:
        fail(f"Cannot inspect staging destination capacity: {error}")
    if (
        type(available_blocks) is not int
        or type(fragment_size) is not int
        or available_blocks < 0
        or fragment_size <= 0
    ):
        fail("Staging destination capacity information is invalid.")
    available_bytes = available_blocks * fragment_size
    required_bytes = 0
    for source, expected_size in copies:
        if type(expected_size) is not int or expected_size < 0:
            fail("Staging copy size is invalid.")
        try:
            source_stat = os.stat(source, follow_symlinks=False)
        except OSError as error:
            fail(f"Cannot inspect staging copy source: {error}")
        if not stat.S_ISREG(source_stat.st_mode):
            fail("Staging copy source is not a regular file.")
        if source_stat.st_size != expected_size:
            fail("Staging copy source size changed before capacity preflight.")
        required_bytes += expected_size
    if available_bytes < required_bytes:
        fail(
            "Insufficient staging filesystem capacity: "
            f"{available_bytes} bytes available, {required_bytes} bytes required."
        )
    return required_bytes, available_bytes


def apply_metadata(path, member):
    os.chown(path, member.uid, member.gid, follow_symlinks=False)
    if member.isdir():
        os.chmod(path, stat.S_IMODE(member.mode), follow_symlinks=False)
    os.utime(path, (member.mtime, member.mtime), follow_symlinks=False)


def extract_archive(archive_path, target):
    if not os.path.isdir(target) or os.path.islink(target):
        fail("Target volume mount must be a real directory.")
    target_fd = os.open(target, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    stage = None
    committed = False
    try:
        if os.listdir(target_fd):
            fail("Target volume is not empty.")
        stage = tempfile.mkdtemp(prefix=".volume-restore-", dir=target)
        stage_name = os.path.basename(stage)
        try:
            archive_file = open(archive_path, "rb")
        except OSError as error:
            fail(f"Cannot read volume archive: {error}")
        with archive_file:
            try:
                with tarfile.open(fileobj=archive_file, mode="r:gz") as archive:
                    members, root = _validate_open_archive(archive)
                    archive.extractall(path=stage, members=members, numeric_owner=True)
            except tarfile.TarError as error:
                fail(f"Cannot read volume archive: {error}")

        directories = []
        for member in members:
            normalized = str(PurePosixPath(member.name))
            if normalized in ("", "."):
                continue
            extracted = os.path.join(stage, *PurePosixPath(normalized).parts)
            if not os.path.exists(extracted):
                fail("Extracted archive member is missing.")
            if member.isreg():
                os.chown(extracted, member.uid, member.gid, follow_symlinks=False)
                os.chmod(extracted, stat.S_IMODE(member.mode), follow_symlinks=False)
                os.utime(extracted, (member.mtime, member.mtime), follow_symlinks=False)
            elif member.isdir():
                directories.append((extracted, member))

        for directory, member in reversed(directories):
            apply_metadata(directory, member)

        expected = set(os.listdir(stage))
        actual = set(os.listdir(target_fd))
        if actual != {stage_name}:
            fail(f"Target changed during extraction; refusing commit into {target}.")
        for name in sorted(expected):
            _commit_entry(os.path.join(stage, name), target_fd, name)
        os.rmdir(stage, dir_fd=target_fd)
        os.fchown(target_fd, root.uid, root.gid)
        os.fchmod(target_fd, stat.S_IMODE(root.mode))
        os.utime(target_fd, (root.mtime, root.mtime))
        committed = True
    finally:
        if stage and not committed and os.path.isdir(stage) and not os.path.islink(stage):
            shutil.rmtree(stage)
        os.close(target_fd)


def _commit_entry(source, destination_fd, name):
    if os.path.isdir(source) and not os.path.islink(source):
        source_stat = os.stat(source, follow_symlinks=False)
        os.mkdir(name, 0o700, dir_fd=destination_fd)
        child_fd = os.open(
            name,
            os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
            dir_fd=destination_fd,
        )
        try:
            for name in sorted(os.listdir(source)):
                _commit_entry(os.path.join(source, name), child_fd, name)
            os.fchown(child_fd, source_stat.st_uid, source_stat.st_gid)
            os.fchmod(child_fd, stat.S_IMODE(source_stat.st_mode))
            os.utime(child_fd, (source_stat.st_atime, source_stat.st_mtime))
        finally:
            os.close(child_fd)
        os.rmdir(source)
        return
    try:
        os.link(source, name, dst_dir_fd=destination_fd, follow_symlinks=False)
    except FileExistsError:
        fail(f"Refusing to overwrite an existing target path: {name}.")
    os.unlink(source)


def validate_project(project, operation_id):
    if project == "whatsapp-ip-agent-prod":
        fail("The permanent production Compose project is forbidden as a recovery target.")
    if not re.fullmatch(r"whatsapp-ip-recovery-[0-9a-f]{24}", project):
        fail("Recovery project must be whatsapp-ip-recovery- followed by 24 lowercase hex characters.")
    if operation_id != project.rsplit("-", 1)[1]:
        fail("Recovery operation ID must match the unique project suffix.")


def require_exact_keys(value, expected, description):
    if not isinstance(value, dict) or set(value) != expected:
        fail(f"{description} has missing or unsupported properties.")


def require_exact_labels(value, expected, description):
    if not isinstance(value, dict) or any(
        not isinstance(key, str) or not isinstance(label, str)
        for key, label in value.items()
    ) or value != expected:
        fail(f"{description} labels do not match the expected identity.")


def validate_recovery_compose(config_path, project, operation_id, provider, n8n_mode, redis_image):
    validate_project(project, operation_id)
    if provider not in ("meta", "evolution") or n8n_mode not in ("enabled", "excluded"):
        fail("Provider or optional-service state is invalid.")
    with open(config_path, encoding="utf-8") as file:
        config = json.load(file)
    if not isinstance(config, dict) or set(config) != {"name", "services", "volumes", "networks"}:
        fail("Recovery Compose contains unsupported top-level resources.")
    if config.get("name") != project:
        fail("Rendered recovery Compose project does not match the requested project.")

    expected_services = {"app-redis", "caddy"}
    expected_volumes = {"app_redis_data", "caddy_data", "caddy_config"}
    if provider == "evolution":
        expected_services.add("evolution-redis")
        expected_volumes.add("evolution_redis_data")
    if n8n_mode == "enabled":
        expected_services.add("n8n")
        expected_volumes.add("n8n_data")
    services = config.get("services", {})
    if not isinstance(services, dict) or set(services) != expected_services:
        fail("Recovery Compose file must contain only the selected isolated data services.")

    networks = config.get("networks", {})
    if not isinstance(networks, dict) or set(networks) != {"recovery_internal"}:
        fail("Recovery Compose must declare only the private internal recovery network.")
    network_name = "recovery_internal"
    network = networks[network_name]
    require_exact_keys(
        network,
        {"driver", "internal", "ipam", "labels", "name"},
        f"Recovery network {network_name}",
    )
    if network.get("internal") is not True:
        fail(f"Recovery network must be internal: {network_name}.")
    if network.get("name") != f"{project}_{network_name}" or \
            network.get("driver") != "bridge" or network.get("ipam") != {}:
        fail(f"Recovery network identity is not project-scoped: {network_name}.")
    require_exact_labels(
        network.get("labels"),
        {OPERATION_LABEL: operation_id},
        f"Recovery network {network_name}",
    )

    for service_name, service in services.items():
        require_exact_keys(
            service,
            COMPOSE_SERVICE_KEYS,
            f"Recovery service {service_name}",
        )
        expected_image = redis_image if service_name == "app-redis" else SERVICE_IMAGES[service_name]
        if service.get("image") != expected_image:
            fail(f"Recovery service image does not match the allowlist: {service_name}.")
        expected_command = REDIS_AOF_COMMAND if service_name in (
            "app-redis",
            "evolution-redis",
        ) else None
        if service.get("command") != expected_command or service.get("entrypoint") is not None:
            fail(f"Recovery service command or entrypoint does not match the allowlist: {service_name}.")
        service_networks = service.get("networks", {})
        if service_networks != {"recovery_internal": {}}:
            fail(f"Recovery service network attachment is not allowlisted: {service_name}.")
        expected_labels = {OPERATION_LABEL: operation_id}
        if service_name == "app-redis":
            expected_labels.update({
                "io.whatsapp-ip.restore.project": project,
                "io.whatsapp-ip.restore.role": "compose-app-redis",
            })
        require_exact_labels(
            service.get("labels"),
            expected_labels,
            f"Recovery service {service_name}",
        )
        mounts = service.get("volumes", [])
        expected_for_service = SERVICE_VOLUMES[service_name]
        expected_mounts = [
            {
                "source": volume_key,
                "target": VOLUME_SERVICES[volume_key][1],
                "type": "volume",
            }
            for volume_key in expected_for_service
        ]
        if mounts != expected_mounts:
            fail(f"Unexpected volume mounts on recovery service: {service_name}.")
        for volume_key in expected_for_service:
            condition = VOLUME_SERVICES[volume_key][2]
            if condition == "evolution" and provider != "evolution":
                fail("Evolution recovery service is not selected by the manifest.")
            if condition == "n8n" and n8n_mode != "enabled":
                fail("n8n recovery service is not selected by the manifest.")

    volumes = config.get("volumes", {})
    if not isinstance(volumes, dict) or set(volumes) != expected_volumes:
        fail("Recovery Compose volumes do not match the manifest-selected allowlist.")
    for key in expected_volumes:
        volume = volumes.get(key)
        if not isinstance(volume, dict) or set(volume) != {"labels", "name"} or \
                volume.get("name") != f"{project}_{key}":
            fail(f"Recovery volume identity is not uniquely project-scoped: {key}.")
        require_exact_labels(
            volume.get("labels"),
            {OPERATION_LABEL: operation_id},
            f"Recovery volume {key}",
        )
    return config


def authorize_extraction(artifact, volume_key, service, mount_target, provider, n8n_mode, target):
    mapping = ARCHIVE_MAPPINGS.get(artifact)
    if mapping is None or mapping[:3] != (volume_key, service, mount_target):
        fail("Archive-to-volume mapping is not allowlisted.")
    if provider not in ("meta", "evolution") or n8n_mode not in ("enabled", "excluded"):
        fail("Provider or optional-service state is invalid.")
    condition = mapping[3]
    if condition == "evolution" and provider != "evolution":
        fail("Evolution archive is not enabled for the selected provider.")
    if condition == "n8n" and n8n_mode != "enabled":
        fail("n8n archive is not enabled by the recovery manifest.")
    if target != "/target":
        fail("Archive extraction target must be the validated volume mount.")


def compose_volume(config_path, project, volume_key, service, mount_target):
    with open(config_path, encoding="utf-8") as file:
        config = json.load(file)
    validate_project(project, project.rsplit("-", 1)[-1])
    if config.get("name") != project:
        fail("Rendered recovery Compose project does not match the requested project.")
    volumes = config.get("volumes", {})
    volume = volumes.get(volume_key)
    if not isinstance(volume, dict):
        fail("Expected named volume is not declared in rendered Compose configuration.")
    expected_name = volume.get("name")
    if expected_name != f"{project}_{volume_key}" or volume_key not in VOLUME_SERVICES:
        fail("Rendered Compose volume name is not the expected project-scoped name.")
    expected_service, expected_target, _ = VOLUME_SERVICES[volume_key]
    if (service, mount_target) != (expected_service, expected_target):
        fail("Requested mapping is not in the fixed volume allowlist.")

    service_config = config.get("services", {}).get(service)
    if not isinstance(service_config, dict):
        fail("Expected volume service is not present in rendered Compose configuration.")
    matches = [
        mount
        for mount in service_config.get("volumes", [])
        if isinstance(mount, dict)
        and mount.get("type") == "volume"
        and mount.get("source") == volume_key
        and mount.get("target") == mount_target
    ]
    if len(matches) != 1:
        fail("Compose service mount does not match the allowlisted volume destination.")
    print(expected_name)


def compose_image(config_path, project, service):
    with open(config_path, encoding="utf-8") as file:
        config = json.load(file)
    if project == "whatsapp-ip-agent-prod":
        fail("The permanent production Compose project is forbidden as a recovery target.")
    if config.get("name") != project:
        fail("Rendered recovery Compose project does not match the requested project.")
    service_config = config.get("services", {}).get(service)
    if not isinstance(service_config, dict) or not isinstance(service_config.get("image"), str):
        fail("Expected image service is not present in rendered Compose configuration.")
    print(service_config["image"])


def main():
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="action", required=True)
    validate_parser = subparsers.add_parser("validate")
    validate_parser.add_argument("archive")
    logical_size_parser = subparsers.add_parser("logical-size")
    logical_size_parser.add_argument("archive")
    capacity_parser = subparsers.add_parser("capacity-check")
    capacity_parser.add_argument("--destination", required=True)
    capacity_parser.add_argument(
        "--copy", action="append", nargs=2, metavar=("SOURCE", "EXPECTED_SIZE"),
        required=True,
    )
    extract_parser = subparsers.add_parser("extract")
    extract_parser.add_argument("--artifact", required=True)
    extract_parser.add_argument("--volume-key", required=True)
    extract_parser.add_argument("--service", required=True)
    extract_parser.add_argument("--mount-target", required=True)
    extract_parser.add_argument("--provider", required=True)
    extract_parser.add_argument("--n8n-mode", required=True)
    extract_parser.add_argument("archive")
    extract_parser.add_argument("target")
    compose_parser = subparsers.add_parser("compose-volume")
    compose_parser.add_argument("config")
    compose_parser.add_argument("project")
    compose_parser.add_argument("volume_key")
    compose_parser.add_argument("service")
    compose_parser.add_argument("mount_target")
    image_parser = subparsers.add_parser("compose-image")
    image_parser.add_argument("config")
    image_parser.add_argument("project")
    image_parser.add_argument("service")
    recovery_parser = subparsers.add_parser("validate-compose")
    recovery_parser.add_argument("config")
    recovery_parser.add_argument("project")
    recovery_parser.add_argument("operation_id")
    recovery_parser.add_argument("provider")
    recovery_parser.add_argument("n8n_mode")
    recovery_parser.add_argument("redis_image")
    args = parser.parse_args()

    try:
        if args.action == "validate":
            validate_archive(args.archive)
            print("Volume archive validation passed.")
        elif args.action == "logical-size":
            print(archive_logical_size(args.archive))
        elif args.action == "capacity-check":
            copies = []
            for source, expected_size in args.copy:
                if not expected_size.isdecimal():
                    fail("Staging copy size is invalid.")
                copies.append((source, int(expected_size)))
            required, available = check_staging_capacity(args.destination, copies)
            print(f"{required} {available}")
        elif args.action == "extract":
            authorize_extraction(
                args.artifact,
                args.volume_key,
                args.service,
                args.mount_target,
                args.provider,
                args.n8n_mode,
                args.target,
            )
            if os.path.basename(args.archive) != args.artifact:
                fail("Mounted archive filename does not match the allowlisted artifact.")
            extract_archive(args.archive, args.target)
            print("Volume archive extraction passed.")
        elif args.action == "compose-volume":
            compose_volume(
                args.config, args.project, args.volume_key, args.service, args.mount_target
            )
        elif args.action == "compose-image":
            compose_image(args.config, args.project, args.service)
        else:
            validate_recovery_compose(
                args.config, args.project, args.operation_id, args.provider,
                args.n8n_mode, args.redis_image
            )
    except (OSError, ValueError, tarfile.TarError, json.JSONDecodeError) as error:
        print(f"Volume restore validation failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
