#!/usr/bin/env python3

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("redis-logical-digest.py")


def hex_bytes(value: bytes) -> str:
    return value.hex()


def zset(key: bytes, entries, expires_at=-1):
    return {
        "key": hex_bytes(key),
        "type": "zset",
        "expires_at": expires_at,
        "members": [
            {"member": hex_bytes(member), "score": str(score)}
            for member, score in entries
        ],
    }


def dataset(dbs=None, now_ms=1_000, database_count=4, expire_on_zscan=None):
    return {
        "now_ms": now_ms,
        "database_count": database_count,
        "dbs": {str(db): rows for db, rows in (dbs or {}).items()},
        "expire_on_zscan": expire_on_zscan or [],
    }


FAKE_DOCKER = r"""#!/usr/bin/env python3
import json
import os
import sys

args = sys.argv[1:]
with open(os.environ["FAKE_REDIS_LOG"], "a", encoding="utf-8") as file:
    file.write(repr(args) + "\n")
if len(args) < 7 or args[0] != "exec" or args[2] != "redis-cli":
    raise SystemExit(90)
container = args[1]
fixture_path = os.environ["FAKE_REDIS_DATASETS"]
with open(fixture_path, encoding="utf-8") as file:
    fixtures = json.load(file)
data = fixtures[container]
db = int(args[args.index("-n") + 1])
command_index = args.index("INFO") if "INFO" in args else args.index("EVAL")
def now():
    return data["now_ms"]
if args[command_index] == "INFO":
    if args[command_index + 1] != "keyspace":
        raise SystemExit(91)
    print("# Keyspace")
    for database, rows in sorted(data["dbs"].items(), key=lambda item: int(item[0])):
        active = [row for row in rows
                  if row["expires_at"] == -1 or row["expires_at"] > now()]
        if active:
            print(f"db{database}:keys={len(active)},expires=0,avg_ttl=0")
    raise SystemExit(0)

script = args[command_index + 1]
eval_args = args[command_index + 3:]
def time_lines():
    milliseconds = now()
    print(milliseconds // 1000)
    print((milliseconds % 1000) * 1000)
if "whatsapp-ip-time" in script:
    time_lines()
elif "whatsapp-ip-key-scan" in script:
    cursor, count = eval_args
    rows = sorted(data["dbs"].get(str(db), []), key=lambda row: row["key"])
    rows = [row for row in rows
            if row["expires_at"] == -1 or row["expires_at"] > now()]
    start = int(cursor)
    page_size = min(int(count), 256)
    page = rows[start:start + page_size]
    next_cursor = start + page_size if start + page_size < len(rows) else 0
    output = [str(next_cursor)]
    for row in page:
        expiry = row["expires_at"]
        if expiry != -1 and expiry <= now():
            output.append(row["key"] + "|none|-2")
        else:
            output.append(row["key"] + "|" + row["type"] + "|" + str(expiry))
    print("\n".join(output))
elif "whatsapp-ip-zset-scan" in script:
    key, cursor, count = eval_args
    if key in data["expire_on_zscan"]:
        row = next((row for row in data["dbs"].get(str(db), [])
                    if row["key"] == key), None)
        if row and row["expires_at"] != -1:
            data["now_ms"] = max(data["now_ms"], row["expires_at"] + 1)
            row["members"] = []
            with open(fixture_path, "w", encoding="utf-8") as file:
                json.dump(fixtures, file)
    row = next((row for row in data["dbs"].get(str(db), [])
                if row["key"] == key), None)
    if row is None or (row["expires_at"] != -1 and row["expires_at"] <= now()):
        print("0")
    else:
        members = sorted(row["members"], key=lambda item: item["member"])
        start = int(cursor)
        page_size = min(int(count), 256)
        page = members[start:start + page_size]
        next_cursor = start + page_size if start + page_size < len(members) else 0
        output = [str(next_cursor)]
        for item in page:
            output.append(item["member"] + "|" + item["score"])
        print("\n".join(output))
elif "whatsapp-ip-key-status" in script:
    key = eval_args[0]
    row = next((row for row in data["dbs"].get(str(db), [])
                if row["key"] == key), None)
    if row is None or (row["expires_at"] != -1 and row["expires_at"] <= now()):
        print("none")
        print("-2")
    else:
        print(row["type"])
        print(row["expires_at"])
else:
    raise SystemExit(92)
"""


class RedisLogicalDigestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.docker = self.root / "docker"
        self.docker.write_text(FAKE_DOCKER, encoding="utf-8")
        self.docker.chmod(0o700)
        self.fixtures = self.root / "datasets.json"
        self.fake_log = self.root / "docker.log"
        self.environment = {
            **os.environ,
            "FAKE_REDIS_DATASETS": str(self.fixtures),
            "FAKE_REDIS_LOG": str(self.fake_log),
        }

    def tearDown(self):
        self.temp.cleanup()

    def write_fixtures(self, before, after):
        self.fixtures.write_text(
            json.dumps({"before": before, "after": after}), encoding="utf-8"
        )

    def invoke(self, *args, check=True):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *map(str, args)],
            text=True,
            capture_output=True,
            env=self.environment,
            check=check,
        )

    def capture(self, container, path):
        result = self.invoke(
            "capture",
            "--docker",
            self.docker,
            "--container",
            container,
            "--output",
            path,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr + self.fake_log.read_text())
        return result

    def compare_pair(self, before, after, expect_match):
        self.write_fixtures(before, after)
        before_path, after_path = self.root / "before.records", self.root / "after.records"
        self.capture("before", before_path)
        self.capture("after", after_path)
        result = self.invoke(
            "compare", "--before", before_path, "--after", after_path, check=False
        )
        self.assertEqual(result.returncode == 0, expect_match, result.stderr)
        return result

    def test_identical_datasets_pass(self):
        source = dataset({1: [zset(b"quota:key", [(b"a", 1), (b"b", 2)])]})
        self.compare_pair(source, source, True)

    def test_same_key_count_with_different_members_fails(self):
        before = dataset({1: [zset(b"quota:key", [(b"a", 1), (b"b", 2)])]})
        after = dataset({1: [zset(b"quota:key", [(b"a", 1), (b"c", 2)])]})
        self.compare_pair(before, after, False)

    def test_same_members_with_different_scores_fails(self):
        before = dataset({1: [zset(b"quota:key", [(b"a", 1), (b"b", 2)])]})
        after = dataset({1: [zset(b"quota:key", [(b"a", 1), (b"b", 3)])]})
        self.compare_pair(before, after, False)

    def test_missing_non_expired_key_fails(self):
        before = dataset({1: [zset(b"key", [(b"member", 1)])]})
        self.compare_pair(before, dataset(), False)

    def test_extra_key_fails(self):
        before = dataset()
        after = dataset({1: [zset(b"extra", [(b"member", 1)])]})
        self.compare_pair(before, after, False)

    def test_wrong_database_placement_fails(self):
        before = dataset({1: [zset(b"key", [(b"member", 1)])]})
        after = dataset({2: [zset(b"key", [(b"member", 1)])]})
        self.compare_pair(before, after, False)

    def test_key_expired_by_final_verification_may_be_absent(self):
        before = dataset({1: [zset(b"temporary", [(b"member", 1)], 1_500)]})
        after = dataset(now_ms=1_600)
        self.compare_pair(before, after, True)

    def test_key_expiring_during_scan_is_safely_ignored_after_expiry(self):
        before = dataset(
            {1: [zset(b"expiring", [(b"one", 1), (b"two", 2)], 1_010)]},
            now_ms=1_000,
            expire_on_zscan=[hex_bytes(b"expiring")],
        )
        after = dataset(now_ms=1_020)
        self.compare_pair(before, after, True)

    def test_persistent_key_is_never_treated_as_expired(self):
        before = dataset({1: [zset(b"persistent", [(b"member", 1)])]})
        self.compare_pair(before, dataset(now_ms=99_000_000), False)

    def test_unexpected_redis_type_fails_closed(self):
        before = dataset(
            {1: [{"key": hex_bytes(b"private-key"), "type": "string",
                  "expires_at": -1, "members": []}]}
        )
        self.write_fixtures(before, dataset())
        result = self.invoke(
            "capture", "--docker", self.docker, "--container", "before",
            "--output", self.root / "bad.records", check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("private-key", result.stderr)

    def test_empty_redis_passes(self):
        self.compare_pair(dataset(), dataset(), True)

    def test_multiple_populated_databases_are_covered(self):
        before = dataset(
            {
                0: [zset(b"db0", [(b"a", 1)])],
                3: [zset(b"db3", [(b"b", 2)])],
            },
            database_count=5,
        )
        self.write_fixtures(before, before)
        path = self.root / "all-dbs.records"
        self.capture("before", path)
        content = path.read_text(encoding="ascii")
        self.assertIn("0000000000|646230|K|zset|P", content)
        self.assertIn("0000000003|646233|K|zset|P", content)
        altered = dataset({0: [zset(b"db0", [(b"a", 1)])]}, database_count=5)
        self.compare_pair(before, altered, False)

    def test_binary_keys_members_and_empty_member_are_safe(self):
        before = dataset(
            {2: [zset(b"\x00key\xff", [(b"\x00member\xff", 1), (b"", 2)])]}
        )
        self.compare_pair(before, before, True)

    def test_failure_messages_do_not_expose_key_or_member_bytes(self):
        secret_key = b"private-key-should-not-be-logged"
        secret_member = b"private-member-should-not-be-logged"
        before = dataset({1: [zset(secret_key, [(secret_member, 1)])]})
        after = dataset()
        result = self.compare_pair(before, after, False)
        self.assertNotIn(secret_key.decode(), result.stderr)
        self.assertNotIn(secret_member.decode(), result.stderr)

    def test_large_sorted_set_is_read_in_pages_and_written_to_disk(self):
        values = [(f"member-{index:04}".encode(), index) for index in range(700)]
        before = dataset({1: [zset(b"large", values)]})
        self.write_fixtures(before, before)
        path = self.root / "large.records"
        self.capture("before", path)
        records = path.read_text(encoding="ascii").splitlines()
        self.assertEqual(sum("|Z|" in record for record in records), 700)
        self.assertEqual(
            self.fake_log.read_text(encoding="utf-8").count("whatsapp-ip-zset-scan"),
            3,
        )
        self.assertEqual((path.stat().st_mode & 0o777), 0o600)
        self.assertFalse(list(self.root.glob(".redis-records-*")))

    def test_expiration_metadata_changes_are_detected(self):
        before = dataset({1: [zset(b"key", [(b"member", 1)], 2_000)]})
        after = dataset({1: [zset(b"key", [(b"member", 1)], 2_500)]})
        self.compare_pair(before, after, False)


if __name__ == "__main__":
    unittest.main()
