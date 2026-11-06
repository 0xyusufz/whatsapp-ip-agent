#!/usr/bin/env python3

import importlib.util
import os
import stat
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path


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
                info.uid = os.getuid()
                info.gid = os.getgid()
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
                "labels": labels,
                "networks": {"recovery_internal": {}},
                "volumes": [
                    {"type": "volume", "source": key, "target": target}
                    for key, target in mounts
                ],
            }
            if service == "app-redis":
                service_config.update({
                    "image": "redis:7-alpine",
                    "command": ["redis-server", "--appendonly", "yes"],
                })
            services[service] = service_config
            for key, _ in mounts:
                volumes[key] = {
                    "name": f"{project}_{key}",
                    "driver": "local",
                    "labels": {restore.OPERATION_LABEL: operation},
                }
        config = {
            "name": project,
            "services": services,
            "volumes": volumes,
            "networks": {
                "recovery_internal": {
                    "name": f"{project}_recovery_internal",
                    "internal": True,
                    "labels": {restore.OPERATION_LABEL: operation},
                }
            },
        }
        return config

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
                mutated = __import__("copy").deepcopy(config)
                labels = mutated["services"]["app-redis"]["labels"]
                if value is None:
                    labels.pop(label)
                else:
                    labels[label] = value
                with self.assertRaisesRegex(ValueError, "project or role identity label"):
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
                "unsafe settings",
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
        with self.assertRaisesRegex(ValueError, "image must match"):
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
