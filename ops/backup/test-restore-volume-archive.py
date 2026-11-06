#!/usr/bin/env python3

import importlib.util
import copy
import gzip
import io
import os
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from types import SimpleNamespace


SCRIPT = Path(__file__).with_name("restore-volume-archive.py")
sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location("restore_volume_archive", SCRIPT)
restore = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(restore)


class RestoreVolumeArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.archive = self.root / "volume.tar.gz"
        self.target = self.root / "target"
        self.target.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def write_archive(self, members):
        with tarfile.open(self.archive, "w:gz") as archive:
            for entry in members:
                name, kind, value = entry[:3]
                info = tarfile.TarInfo(name)
                info.uid = entry[4] if len(entry) > 4 else os.getuid()
                info.gid = entry[5] if len(entry) > 5 else os.getgid()
                info.mode = entry[3] if len(entry) > 3 else (
                    0o750 if kind == "dir" else 0o640
                )
                info.mtime = 1_700_000_000
                if kind == "dir":
                    info.type = tarfile.DIRTYPE
                    archive.addfile(info)
                elif kind == "file":
                    data = value
                    info.size = len(data)
                    import io
                    archive.addfile(info, io.BytesIO(data))
                elif kind == "symlink":
                    info.type = tarfile.SYMTYPE
                    info.linkname = value
                    archive.addfile(info)
                elif kind == "hardlink":
                    info.type = tarfile.LNKTYPE
                    info.linkname = value
                    archive.addfile(info)
                elif kind == "fifo":
                    info.type = tarfile.FIFOTYPE
                    archive.addfile(info)
                elif kind == "char":
                    info.type = tarfile.CHRTYPE
                    info.devmajor = 1
                    info.devminor = 3
                    archive.addfile(info)
                elif kind == "block":
                    info.type = tarfile.BLKTYPE
                    info.devmajor = 1
                    info.devminor = 3
                    archive.addfile(info)

    def assert_rejected_without_target_changes(self, message):
        with self.assertRaisesRegex(ValueError, message):
            restore.extract_archive(str(self.archive), str(self.target))
        self.assertEqual(list(self.target.iterdir()), [])

    def write_truncated_archive(self):
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as archive:
            root = tarfile.TarInfo(".")
            root.type = tarfile.DIRTYPE
            archive.addfile(root)
            member = tarfile.TarInfo("state")
            member.size = 128
            archive.addfile(member, io.BytesIO(b"x" * member.size))
        self.archive.write_bytes(gzip.compress(raw.getvalue()[: 2 * tarfile.BLOCKSIZE + 20]))

    def write_malformed_header_archive(self):
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as archive:
            root = tarfile.TarInfo(".")
            root.type = tarfile.DIRTYPE
            archive.addfile(root)
            member = tarfile.TarInfo("state")
            member.size = 1
            archive.addfile(member, io.BytesIO(b"x"))
        malformed = bytearray(raw.getvalue())
        malformed[148:156] = b"badcheck"
        self.archive.write_bytes(gzip.compress(bytes(malformed)))

    def test_logical_size_sums_regular_files_and_excludes_directories(self):
        self.write_archive([
            (".", "dir", None),
            ("nested", "dir", None),
            ("nested/first", "file", b"12345"),
            ("second", "file", b"678"),
        ])
        self.assertEqual(restore.archive_logical_size(str(self.archive)), 8)
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "logical-size", str(self.archive)],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertRegex(result.stdout, r"^[0-9]+\n$")
        self.assertEqual(result.stdout.strip(), "8")

    def test_logical_size_rejects_malformed_and_truncated_archives(self):
        for writer in (self.write_malformed_header_archive, self.write_truncated_archive):
            with self.subTest(writer=writer.__name__):
                writer()
                with self.assertRaisesRegex(ValueError, "Cannot read volume archive"):
                    restore.archive_logical_size(str(self.archive))

    def test_logical_size_rejects_unsupported_archive_entries(self):
        self.write_archive([
            (".", "dir", None),
            ("special", "fifo", None),
            ("state", "file", b"fixture"),
        ])
        with self.assertRaisesRegex(ValueError, "special file"):
            restore.archive_logical_size(str(self.archive))

    def test_logical_size_rejects_malformed_regular_file_size(self):
        root = tarfile.TarInfo(".")
        root.type = tarfile.DIRTYPE
        member = tarfile.TarInfo("state")
        member.size = "not-an-integer"

        class Archive:
            def getmembers(self):
                return [root, member]

        with self.assertRaisesRegex(ValueError, "invalid regular-file size"):
            restore._validate_open_archive(Archive())

    def test_staging_capacity_calculates_only_new_copy_bytes(self):
        destination = self.root / "staging"
        destination.mkdir()
        source_one = self.root / "one"
        source_two = self.root / "two"
        source_one.write_bytes(b"12345")
        source_two.write_bytes(b"678")
        capacity = SimpleNamespace(f_bavail=20, f_frsize=1)
        with patch.object(restore.os, "statvfs", return_value=capacity):
            required, available = restore.check_staging_capacity(
                str(destination),
                [(str(source_one), 5), (str(source_two), 3)],
            )
        self.assertEqual(required, 8)
        self.assertEqual(available, 20)

    def test_staging_capacity_rejects_insufficient_space(self):
        destination = self.root / "staging"
        destination.mkdir()
        source = self.root / "source"
        source.write_bytes(b"12345")
        with patch.object(
            restore.os, "statvfs", return_value=SimpleNamespace(f_bavail=4, f_frsize=1)
        ):
            with self.assertRaisesRegex(ValueError, "Insufficient staging filesystem capacity"):
                restore.check_staging_capacity(str(destination), [(str(source), 5)])

    def test_staging_capacity_fails_closed_on_unavailable_or_invalid_information(self):
        destination = self.root / "staging"
        destination.mkdir()
        source = self.root / "source"
        source.write_bytes(b"x")
        cases = (
            (OSError("statvfs unavailable"), "Cannot inspect staging destination capacity"),
            (SimpleNamespace(f_bavail=-1, f_frsize=1), "capacity information is invalid"),
            (SimpleNamespace(f_bavail=1, f_frsize=0), "capacity information is invalid"),
            (SimpleNamespace(f_bavail="1", f_frsize=1), "capacity information is invalid"),
        )
        for capacity, message in cases:
            with self.subTest(capacity=capacity):
                mock_args = (
                    {"side_effect": capacity}
                    if isinstance(capacity, BaseException)
                    else {"return_value": capacity}
                )
                with patch.object(restore.os, "statvfs", **mock_args):
                    with self.assertRaisesRegex(ValueError, message):
                        restore.check_staging_capacity(str(destination), [(str(source), 1)])

    def test_staging_capacity_rejects_source_size_changes_and_nonregular_sources(self):
        destination = self.root / "staging"
        destination.mkdir()
        source = self.root / "source"
        source.write_bytes(b"123")
        capacity = SimpleNamespace(f_bavail=100, f_frsize=1)
        with patch.object(restore.os, "statvfs", return_value=capacity):
            with self.assertRaisesRegex(ValueError, "size changed"):
                restore.check_staging_capacity(str(destination), [(str(source), 2)])
            with self.assertRaisesRegex(ValueError, "size is invalid"):
                restore.check_staging_capacity(str(destination), [(str(source), -1)])
            with self.assertRaisesRegex(ValueError, "size is invalid"):
                restore.check_staging_capacity(str(destination), [(str(source), True)])
            with self.assertRaisesRegex(ValueError, "not a regular file"):
                restore.check_staging_capacity(
                    str(destination), [(str(self.root), 0)]
                )

    def test_staging_capacity_rejects_unexpected_existing_destination_files(self):
        destination = self.root / "staging"
        destination.mkdir()
        (destination / "unexpected").write_text("do not overwrite", encoding="utf-8")
        source = self.root / "source"
        source.write_bytes(b"x")
        with patch.object(
            restore.os, "statvfs", return_value=SimpleNamespace(f_bavail=100, f_frsize=1)
        ):
            with self.assertRaisesRegex(ValueError, "destination is not empty"):
                restore.check_staging_capacity(str(destination), [(str(source), 1)])

    def test_rejects_negative_uid_and_gid_before_target_changes(self):
        for owner_index, label in ((4, "UID"), (5, "GID")):
            with self.subTest(owner=label):
                uid, gid = os.getuid(), os.getgid()
                if owner_index == 4:
                    uid = -1
                else:
                    gid = -1
                self.write_archive([
                    (".", "dir", None),
                    ("state", "file", b"fixture", 0o640, uid, gid),
                ])
                with self.assertRaisesRegex(ValueError, "invalid numeric"):
                    restore.extract_archive(str(self.archive), str(self.target))
                self.assertEqual(list(self.target.iterdir()), [])

    def test_rejects_malformed_uid_and_gid(self):
        for label, field in (("UID", "uid"), ("GID", "gid")):
            with self.subTest(owner=label):
                root = tarfile.TarInfo(".")
                root.type = tarfile.DIRTYPE
                root.uid = os.getuid()
                root.gid = os.getgid()
                file_member = tarfile.TarInfo("state")
                file_member.size = 0
                file_member.uid = os.getuid()
                file_member.gid = os.getgid()
                setattr(file_member, field, "not-an-integer")

                class Archive:
                    def getmembers(self):
                        return [root, file_member]

                with self.assertRaisesRegex(ValueError, "invalid numeric"):
                    restore._validate_open_archive(Archive())

    def test_rejects_uid_and_gid_outside_platform_supported_range(self):
        for owner_index, label, invalid in (
            (4, "UID", restore.UID_GID_MAX + 1),
            (5, "GID", restore.UID_GID_MAX + 1),
            (4, "UID sentinel", restore.UID_GID_MAX),
            (5, "GID sentinel", restore.UID_GID_MAX),
        ):
            with self.subTest(owner=label):
                uid, gid = os.getuid(), os.getgid()
                if owner_index == 4:
                    uid = invalid
                else:
                    gid = invalid
                self.write_archive([
                    (".", "dir", None),
                    ("state", "file", b"fixture", 0o640, uid, gid),
                ])
                with self.assertRaisesRegex(ValueError, "invalid numeric"):
                    restore.validate_archive(str(self.archive))

    def test_accepts_maximum_chown_safe_uid_and_gid(self):
        maximum_safe = restore.UID_GID_MAX - 1
        member = tarfile.TarInfo("state")
        member.uid = maximum_safe
        member.gid = maximum_safe
        restore._validate_numeric_ownership(member)

    def test_accepts_valid_numeric_uid_and_gid(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"fixture", 0o640, os.getuid(), os.getgid()),
        ])
        members, _ = restore.validate_archive(str(self.archive))
        state = next(member for member in members if member.name == "state")
        self.assertEqual(state.uid, os.getuid())
        self.assertEqual(state.gid, os.getgid())
        restore.extract_archive(str(self.archive), str(self.target))
        restored = self.target / "state"
        self.assertEqual(restored.stat().st_uid, os.getuid())
        self.assertEqual(restored.stat().st_gid, os.getgid())

    def test_extracts_numeric_ownership_modes_and_directory_layout(self):
        self.write_archive([
            (".", "dir", None),
            ("nested", "dir", None),
            ("nested/state", "file", b"fixture"),
        ])
        restore.extract_archive(str(self.archive), str(self.target))
        restored = self.target / "nested" / "state"
        self.assertEqual(restored.read_bytes(), b"fixture")
        self.assertEqual(restored.stat().st_uid, os.getuid())
        self.assertEqual(restored.stat().st_gid, os.getgid())
        self.assertEqual(stat.S_IMODE(restored.stat().st_mode), 0o640)
        self.assertEqual(stat.S_IMODE((self.target / "nested").stat().st_mode), 0o750)
        self.assertEqual(int(restored.stat().st_mtime), 1_700_000_000)

    def test_accepts_and_preserves_world_writable_sticky_directory_mode(self):
        self.write_archive([
            (".", "dir", None),
            ("caddy", "dir", None, 0o1777),
            ("caddy/state", "file", b"fixture"),
        ])
        members, _ = restore.validate_archive(str(self.archive))
        caddy = next(member for member in members if member.name == "caddy")
        self.assertEqual(caddy.mode, 0o1777)

        restore.extract_archive(str(self.archive), str(self.target))

        self.assertEqual(stat.S_IMODE((self.target / "caddy").stat().st_mode), 0o1777)

    def test_rejects_setuid_and_setgid_bits_on_directories_and_files(self):
        for kind, mode in (
            ("dir", 0o4755),
            ("dir", 0o2755),
            ("file", 0o4755),
            ("file", 0o2755),
        ):
            with self.subTest(kind=kind, mode=oct(mode)):
                self.write_archive([
                    (".", "dir", None),
                    ("member", kind, b"fixture" if kind == "file" else None, mode),
                    *([("member/state", "file", b"nested")] if kind == "dir" else []),
                ])
                with self.assertRaisesRegex(ValueError, "setuid or setgid"):
                    restore.validate_archive(str(self.archive))

    def test_rejects_sticky_bit_on_regular_file(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"fixture", 0o1644),
        ])
        with self.assertRaisesRegex(ValueError, "unsafe sticky"):
            restore.validate_archive(str(self.archive))

    def test_rejects_sticky_directory_without_world_write_permission(self):
        self.write_archive([
            (".", "dir", None),
            ("private", "dir", None, 0o1755),
            ("private/state", "file", b"fixture"),
        ])
        with self.assertRaisesRegex(ValueError, "unsafe sticky"):
            restore.validate_archive(str(self.archive))

    def test_rejects_absolute_and_traversing_paths(self):
        for name in ("/outside", "../outside", "nested/../../outside"):
            with self.subTest(name=name):
                self.write_archive([
                    (".", "dir", None),
                    (name, "file", b"no"),
                ])
                with self.assertRaisesRegex(ValueError, "absolute or traversing"):
                    restore.validate_archive(str(self.archive))

    def test_rejects_symlink_and_hardlink_members(self):
        for kind in ("symlink", "hardlink"):
            with self.subTest(kind=kind):
                self.write_archive([
                    (".", "dir", None),
                    ("link", kind, "outside"),
                ])
                with self.assertRaisesRegex(ValueError, "links are not accepted"):
                    restore.validate_archive(str(self.archive))

    def test_rejects_duplicate_normalized_paths_without_changing_target(self):
        self.write_archive([
            (".", "dir", None),
            ("nested", "dir", None),
            ("nested/state", "file", b"first"),
            ("nested/./state", "file", b"second"),
        ])
        self.assert_rejected_without_target_changes("duplicate paths")

    def test_rejects_conflicting_duplicate_entries_without_changing_target(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"first", 0o640),
            ("./state", "file", b"second", 0o600),
        ])
        self.assert_rejected_without_target_changes("duplicate paths")

    def test_rejects_fifo_character_and_block_devices_without_changing_target(self):
        for kind in ("fifo", "char", "block"):
            with self.subTest(kind=kind):
                self.write_archive([
                    (".", "dir", None),
                    ("special", kind, None),
                    ("state", "file", b"fixture"),
                ])
                self.assert_rejected_without_target_changes("special file")

    def test_rejects_truncated_tar_without_changing_target(self):
        self.write_truncated_archive()
        self.assert_rejected_without_target_changes("Cannot read volume archive")

    def test_rejects_malformed_tar_header_without_changing_target(self):
        self.write_malformed_header_archive()
        self.assert_rejected_without_target_changes("Cannot read volume archive")

    def test_rejects_nonempty_target_without_overwriting(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"new"),
        ])
        existing = self.target / "keep"
        existing.write_bytes(b"existing")
        with self.assertRaisesRegex(ValueError, "not empty"):
            restore.extract_archive(str(self.archive), str(self.target))
        self.assertEqual(existing.read_bytes(), b"existing")

    def test_extraction_failure_removes_only_its_staging_directory(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"fixture"),
        ])
        with patch.object(tarfile.TarFile, "extractall", side_effect=OSError("test failure")):
            with self.assertRaisesRegex(OSError, "test failure"):
                restore.extract_archive(str(self.archive), str(self.target))
        self.assertEqual(list(self.target.iterdir()), [])

    def test_commit_failure_preserves_moved_files_and_removes_staging(self):
        self.write_archive([
            (".", "dir", None),
            ("first", "file", b"first"),
            ("second", "file", b"second"),
        ])
        real_link = os.link

        def fail_second(source, destination, **kwargs):
            if destination == "second":
                raise OSError("commit failure")
            return real_link(source, destination, **kwargs)

        with patch("os.link", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "commit failure"):
                restore.extract_archive(str(self.archive), str(self.target))
        self.assertEqual((self.target / "first").read_bytes(), b"first")
        self.assertEqual(
            [path.name for path in self.target.iterdir()],
            ["first"],
        )

    def test_rejects_wrong_project_and_wrong_service_mount(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        config = self.root / "compose.json"
        config.write_text(
            '{"name":"' + project + '","volumes":{"app_redis_data":{"name":"' + project +
            '_app_redis_data"}},'
            '"services":{"app-redis":{"volumes":[{"type":"volume",'
            '"source":"app_redis_data","target":"/data"}]}}}',
            encoding="utf-8",
        )
        with self.assertRaisesRegex(ValueError, "project does not match"):
            restore.compose_volume(str(config), "whatsapp-ip-recovery-aaaaaaaaaaaaaaaaaaaaaaaa",
                                  "app_redis_data", "app-redis", "/data")
        with self.assertRaisesRegex(ValueError, "fixed volume allowlist"):
            restore.compose_volume(str(config), project, "app_redis_data", "app-redis", "/wrong")
        with self.assertRaisesRegex(ValueError, "project"):
            restore.compose_image(str(config), "whatsapp-ip-recovery-aaaaaaaaaaaaaaaaaaaaaaaa", "app-redis")

    def recovery_compose(self, project, operation, provider="meta", n8n="excluded"):
        services = {}
        volumes = {}
        mappings = {
            "app-redis": [("app_redis_data", "/data")],
            "caddy": [("caddy_data", "/data"), ("caddy_config", "/config")],
        }
        if provider == "evolution":
            mappings["evolution-redis"] = [("evolution_redis_data", "/data")]
        if n8n == "enabled":
            mappings["n8n"] = [("n8n_data", "/home/node/.n8n")]
        for service, mounts in mappings.items():
            labels = {restore.OPERATION_LABEL: operation}
            if service == "app-redis":
                labels.update({
                    "io.whatsapp-ip.restore.project": project,
                    "io.whatsapp-ip.restore.role": "compose-app-redis",
                })
            service_config = {
                "image": {
                    "app-redis": "redis:7-alpine",
                    "caddy": "caddy:2-alpine",
                    "evolution-redis": "redis:7-alpine",
                    "n8n": "docker.n8n.io/n8nio/n8n:2.44.7",
                }[service],
                "command": (
                    ["redis-server", "--appendonly", "yes"]
                    if service in ("app-redis", "evolution-redis")
                    else None
                ),
                "entrypoint": None,
                "labels": labels,
                "networks": {"recovery_internal": {}},
                "volumes": [
                    {"type": "volume", "source": key, "target": target}
                    for key, target in mounts
                ],
            }
            services[service] = service_config
            for key, _ in mounts:
                volumes[key] = {
                    "name": f"{project}_{key}",
                    "labels": {restore.OPERATION_LABEL: operation},
                }
        config = {
            "name": project,
            "services": services,
            "volumes": volumes,
            "networks": {
                "recovery_internal": {
                    "name": f"{project}_recovery_internal",
                    "driver": "bridge",
                    "internal": True,
                    "ipam": {},
                    "labels": {restore.OPERATION_LABEL: operation},
                }
            },
        }
        return config

    def test_recovery_compose_accepts_all_four_selected_variants(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        path = self.root / "safe-compose.json"
        for provider, n8n in (
            ("meta", "excluded"),
            ("meta", "enabled"),
            ("evolution", "excluded"),
            ("evolution", "enabled"),
        ):
            with self.subTest(provider=provider, n8n=n8n):
                config = self.recovery_compose(project, operation, provider, n8n)
                restore.validate_recovery_compose(
                    self.write_compose_config(path, config),
                    project,
                    operation,
                    provider,
                    n8n,
                    "redis:7-alpine",
                )

    def assert_invalid_recovery_compose(self, config, provider="evolution", n8n="enabled"):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        path = self.root / "invalid-compose.json"
        with self.assertRaises(ValueError):
            restore.validate_recovery_compose(
                self.write_compose_config(path, config),
                project,
                operation,
                provider,
                n8n,
                "redis:7-alpine",
            )

    def test_recovery_compose_rejects_unallowlisted_service_keys_even_when_falsey(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        base = self.recovery_compose(project, operation, "evolution", "enabled")
        for key, value in (
            ("pid", None),
            ("ipc", None),
            ("security_opt", []),
            ("post_start", []),
            ("pre_stop", []),
            ("devices", []),
            ("volumes_from", []),
            ("userns_mode", None),
            ("cap_add", []),
            ("privileged", False),
            ("network_mode", None),
            ("links", []),
            ("ports", []),
            ("environment", {}),
            ("build", None),
            ("restart", "no"),
            ("unknown_option", False),
        ):
            with self.subTest(key=key, value=value):
                mutated = copy.deepcopy(base)
                mutated["services"]["app-redis"][key] = value
                self.assert_invalid_recovery_compose(mutated)

    def test_recovery_compose_requires_exact_service_values_and_normalized_keys(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        base = self.recovery_compose(project, operation, "evolution", "enabled")
        cases = []
        for service, image in (
            ("caddy", "wrong/caddy"),
            ("evolution-redis", "redis:latest"),
            ("n8n", "wrong/n8n"),
        ):
            mutated = copy.deepcopy(base)
            mutated["services"][service]["image"] = image
            cases.append((f"{service}-image", mutated))
        for service in ("app-redis", "evolution-redis"):
            mutated = copy.deepcopy(base)
            mutated["services"][service]["command"] = ["sh", "-c", "unexpected"]
            cases.append((f"{service}-command", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["caddy"]["command"] = ["unexpected"]
        cases.append(("caddy-command", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["n8n"]["command"] = ["unexpected"]
        cases.append(("n8n-command", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["entrypoint"] = ["sh"]
        cases.append(("entrypoint", mutated))
        for key in restore.COMPOSE_SERVICE_KEYS:
            mutated = copy.deepcopy(base)
            del mutated["services"]["app-redis"][key]
            cases.append((f"app-redis-missing-{key}", mutated))
        for name, config in cases:
            with self.subTest(case=name):
                self.assert_invalid_recovery_compose(config)

    def test_recovery_compose_requires_exact_string_identity_labels(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        base = self.recovery_compose(project, operation, "evolution", "enabled")
        cases = []
        mutated = copy.deepcopy(base)
        mutated["services"]["caddy"]["labels"]["extra"] = "value"
        cases.append(("extra-service-label", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["labels"][restore.OPERATION_LABEL] = 123
        cases.append(("non-string-service-label-value", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["labels"][restore.OPERATION_LABEL] = "wrong"
        cases.append(("wrong-operation-label", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["labels"]["io.whatsapp-ip.restore.project"] = "wrong"
        cases.append(("wrong-project-label", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["labels"]["io.whatsapp-ip.restore.role"] = "wrong"
        cases.append(("wrong-role-label", mutated))
        mutated = copy.deepcopy(base)
        mutated["networks"]["recovery_internal"]["labels"]["extra"] = "value"
        cases.append(("extra-network-label", mutated))
        mutated = copy.deepcopy(base)
        mutated["networks"]["recovery_internal"]["labels"][restore.OPERATION_LABEL] = "wrong"
        cases.append(("wrong-network-operation-label", mutated))
        mutated = copy.deepcopy(base)
        mutated["volumes"]["caddy_data"]["labels"]["extra"] = "value"
        cases.append(("extra-volume-label", mutated))
        for name, config in cases:
            with self.subTest(case=name):
                self.assert_invalid_recovery_compose(config)

        with self.assertRaisesRegex(ValueError, "labels do not match"):
            restore.require_exact_labels(
                {1: operation},
                {restore.OPERATION_LABEL: operation},
                "test object",
            )

    def test_recovery_compose_rejects_unexpected_network_definitions_and_options(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        base = self.recovery_compose(project, operation, "evolution", "enabled")
        cases = []
        for option, value in (
            ("aliases", ["unexpected"]),
            ("ipv4_address", "192.0.2.10"),
            ("ipv6_address", "2001:db8::10"),
            ("mac_address", "02:42:ac:11:00:02"),
            ("priority", 10),
            ("unknown_option", "value"),
        ):
            mutated = copy.deepcopy(base)
            mutated["services"]["app-redis"]["networks"]["recovery_internal"][option] = value
            cases.append((f"service-network-{option}", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["networks"]["other"] = {}
        cases.append(("extra-service-network", mutated))
        for option, value in (
            ("internal", False),
            ("driver", "host"),
            ("ipam", {"config": [{"subnet": "192.0.2.0/24"}]}),
            ("unknown_option", "value"),
        ):
            mutated = copy.deepcopy(base)
            mutated["networks"]["recovery_internal"][option] = value
            cases.append((f"network-{option}", mutated))
        mutated = copy.deepcopy(base)
        del mutated["networks"]["recovery_internal"]
        cases.append(("missing-network-key", mutated))
        mutated = copy.deepcopy(base)
        mutated["networks"]["unexpected"] = copy.deepcopy(
            mutated["networks"]["recovery_internal"]
        )
        cases.append(("extra-network-definition", mutated))
        for name, config in cases:
            with self.subTest(case=name):
                self.assert_invalid_recovery_compose(config)

    def test_recovery_compose_rejects_unexpected_mount_and_volume_options(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        base = self.recovery_compose(project, operation, "evolution", "enabled")
        cases = []
        for key, value in (
            ("read_only", False),
            ("bind", {}),
            ("volume", {}),
            ("tmpfs", {}),
            ("consistency", "cached"),
            ("unknown_option", None),
        ):
            mutated = copy.deepcopy(base)
            mutated["services"]["app-redis"]["volumes"][0][key] = value
            cases.append((f"mount-{key}", mutated))
        for key, value in (
            ("source", "caddy_data"),
            ("target", "/unexpected"),
            ("type", "bind"),
        ):
            mutated = copy.deepcopy(base)
            mutated["services"]["app-redis"]["volumes"][0][key] = value
            cases.append((f"mount-wrong-{key}", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["app-redis"]["volumes"].append(
            {"source": "caddy_data", "target": "/extra", "type": "volume"}
        )
        cases.append(("extra-mount", mutated))
        for key, value in (
            ("driver_opts", {}),
            ("driver", "local"),
            ("external", True),
            ("unknown_option", None),
        ):
            mutated = copy.deepcopy(base)
            mutated["volumes"]["caddy_data"][key] = value
            cases.append((f"volume-{key}", mutated))
        mutated = copy.deepcopy(base)
        mutated["volumes"]["caddy_data"]["name"] = "wrong-name"
        cases.append(("wrong-volume-name", mutated))
        mutated = copy.deepcopy(base)
        mutated["volumes"]["caddy_data"]["labels"][restore.OPERATION_LABEL] = "wrong"
        cases.append(("wrong-volume-label", mutated))
        for name, config in cases:
            with self.subTest(case=name):
                self.assert_invalid_recovery_compose(config)

    def test_recovery_compose_rejects_root_and_selected_resource_mismatches(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        base = self.recovery_compose(project, operation, "evolution", "enabled")
        cases = []
        mutated = copy.deepcopy(base)
        mutated["unexpected"] = {}
        cases.append(("unknown-root-property", mutated))
        mutated = copy.deepcopy(base)
        del mutated["services"]["caddy"]
        cases.append(("missing-service", mutated))
        mutated = copy.deepcopy(base)
        mutated["services"]["unexpected"] = {}
        cases.append(("unexpected-service", mutated))
        mutated = copy.deepcopy(base)
        del mutated["volumes"]["n8n_data"]
        cases.append(("missing-volume", mutated))
        mutated = copy.deepcopy(base)
        mutated["volumes"]["unexpected"] = {}
        cases.append(("unexpected-volume", mutated))
        for name, config in cases:
            with self.subTest(case=name):
                self.assert_invalid_recovery_compose(config)

    def test_recovery_compose_requires_app_redis_identity_labels(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        path = self.root / "safe-compose.json"
        config = self.recovery_compose(project, operation)

        restore.validate_recovery_compose(
            self.write_compose_config(path, config),
            project,
            operation,
            "meta",
            "excluded",
            "redis:7-alpine",
        )

        for label, value in (
            ("io.whatsapp-ip.restore.project", None),
            ("io.whatsapp-ip.restore.role", None),
            ("io.whatsapp-ip.restore.project", "wrong-project"),
            ("io.whatsapp-ip.restore.role", "wrong-role"),
        ):
            with self.subTest(label=label, value=value):
                mutated = copy.deepcopy(config)
                labels = mutated["services"]["app-redis"]["labels"]
                if value is None:
                    labels.pop(label)
                else:
                    labels[label] = value
                with self.assertRaisesRegex(ValueError, "labels do not match"):
                    restore.validate_recovery_compose(
                        self.write_compose_config(path, mutated),
                        project,
                        operation,
                        "meta",
                        "excluded",
                        "redis:7-alpine",
                    )

    @staticmethod
    def write_compose_config(path, config):
        path.write_text(__import__("json").dumps(config), encoding="utf-8")
        return str(path)

    def test_recovery_compose_allows_only_isolated_selected_services_and_volumes(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        config = self.recovery_compose(project, operation, "evolution", "enabled")
        path = self.root / "safe-compose.json"
        path.write_text(__import__("json").dumps(config), encoding="utf-8")
        restore.validate_recovery_compose(
            str(path), project, operation, "evolution", "enabled", "redis:7-alpine"
        )
        for mutated, error in (
            ({**config, "name": "whatsapp-ip-agent-prod"}, "project"),
            ({**config, "services": {**config["services"], "backend": {}}}, "only the selected"),
            (
                {
                    **config,
                    "networks": {
                        "recovery_internal": {
                            **config["networks"]["recovery_internal"],
                            "internal": False,
                        }
                    },
                },
                "must be internal",
            ),
            (
                {
                    **config,
                    "services": {
                        **config["services"],
                        "app-redis": {**config["services"]["app-redis"], "ports": ["6379:6379"]},
                    },
                },
                "missing or unsupported properties",
            ),
        ):
            with self.subTest(error=error):
                path.write_text(__import__("json").dumps(mutated), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, error):
                    restore.validate_recovery_compose(
                        str(path), project, operation, "evolution", "enabled", "redis:7-alpine"
                    )

    def test_recovery_compose_rejects_wrong_redis_image_mount_and_optional_branches(self):
        project = "whatsapp-ip-recovery-0123456789abcdef01234567"
        operation = project.rsplit("-", 1)[1]
        path = self.root / "safe-compose.json"
        for config, provider, n8n, error in (
            (
                self.recovery_compose(project, operation),
                "evolution",
                "excluded",
                "only the selected",
            ),
            (
                self.recovery_compose(project, operation),
                "meta",
                "enabled",
                "only the selected",
            ),
        ):
            path.write_text(__import__("json").dumps(config), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, error):
                restore.validate_recovery_compose(
                    str(path), project, operation, provider, n8n, "redis:7-alpine"
                )
        config = self.recovery_compose(project, operation)
        config["services"]["app-redis"]["image"] = "redis:latest"
        path.write_text(__import__("json").dumps(config), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "image does not match"):
            restore.validate_recovery_compose(
                str(path), project, operation, "meta", "excluded", "redis:7-alpine"
            )

    def test_commit_refuses_a_path_created_after_staging_without_overwrite(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"archive"),
        ])
        real_link = os.link

        def race_create(source, destination, **kwargs):
            fd = os.open(
                destination,
                os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                0o600,
                dir_fd=kwargs["dst_dir_fd"],
            )
            os.write(fd, b"concurrent")
            os.close(fd)
            return real_link(source, destination, **kwargs)

        with patch("os.link", side_effect=race_create):
            with self.assertRaisesRegex(ValueError, "overwrite"):
                restore.extract_archive(str(self.archive), str(self.target))
        self.assertEqual((self.target / "state").read_bytes(), b"concurrent")

    def test_archive_replacement_after_validation_does_not_change_extracted_bytes(self):
        self.write_archive([
            (".", "dir", None),
            ("state", "file", b"verified archive"),
        ])
        replacement = self.root / "replacement.tar.gz"
        with tarfile.open(replacement, "w:gz") as archive:
            root = tarfile.TarInfo(".")
            root.type = tarfile.DIRTYPE
            archive.addfile(root)
            member = tarfile.TarInfo("state")
            member.size = len(b"replacement archive")
            archive.addfile(member, __import__("io").BytesIO(b"replacement archive"))

        validate = restore._validate_open_archive

        def replace_path_after_validation(archive):
            result = validate(archive)
            os.replace(replacement, self.archive)
            return result

        with patch.object(
            restore, "_validate_open_archive", side_effect=replace_path_after_validation
        ):
            restore.extract_archive(str(self.archive), str(self.target))

        self.assertEqual((self.target / "state").read_bytes(), b"verified archive")
        with tarfile.open(self.archive, "r:gz") as archive:
            self.assertEqual(archive.extractfile("state").read(), b"replacement archive")

    def test_extraction_requires_an_allowlisted_conditional_mapping(self):
        restore.authorize_extraction(
            "caddy_data.tar.gz", "caddy_data", "caddy", "/data", "meta", "excluded", "/target"
        )
        for args, message in (
            (
                ("caddy_data.tar.gz", "other_volume", "caddy", "/data", "meta", "excluded", "/target"),
                "not allowlisted",
            ),
            (
                (
                    "evolution_redis_data.tar.gz",
                    "evolution_redis_data",
                    "evolution-redis",
                    "/data",
                    "meta",
                    "excluded",
                    "/target",
                ),
                "not enabled",
            ),
            (
                ("n8n_data.tar.gz", "n8n_data", "n8n", "/home/node/.n8n", "meta", "excluded", "/target"),
                "not enabled",
            ),
            (
                ("caddy_data.tar.gz", "caddy_data", "caddy", "/data", "meta", "excluded", "/arbitrary"),
                "target must",
            ),
        ):
            with self.subTest(args=args):
                with self.assertRaisesRegex(ValueError, message):
                    restore.authorize_extraction(*args)


if __name__ == "__main__":
    unittest.main()
