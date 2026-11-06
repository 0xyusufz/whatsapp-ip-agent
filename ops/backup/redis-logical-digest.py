#!/usr/bin/env python3
"""Capture and compare a binary-safe, expiration-aware Redis dataset digest.

Capture records are externally sorted and hashed incrementally. Each key record
contains its absolute PEXPIRETIME; comparison uses the final Redis server time
and omits a key only when that recorded expiry has passed. Persistent keys are
always compared, including their database, type, sorted-set members, and scores.
"""

from __future__ import annotations

import argparse
import hashlib
import itertools
import math
import os
import re
import struct
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Iterator


class VerificationError(Exception):
    pass


KEY_SCAN_LUA = """-- whatsapp-ip-key-scan
local function hex(value)
  return (string.gsub(value, '.', function(char)
    return string.format('%02x', string.byte(char))
  end))
end
local result = redis.call('SCAN', ARGV[1], 'COUNT', ARGV[2])
local rows = {result[1]}
for _, key in ipairs(result[2]) do
  local key_type = redis.call('TYPE', key).ok
  local expires_at = redis.call('PEXPIRETIME', key)
  rows[#rows + 1] = hex(key) .. '|' .. key_type .. '|' .. string.format('%.0f', expires_at)
end
return rows
"""

ZSET_SCAN_LUA = """-- whatsapp-ip-zset-scan
local function unhex(value)
  return (string.gsub(value, '..', function(pair)
    return string.char(tonumber(pair, 16))
  end))
end
local function hex(value)
  return (string.gsub(value, '.', function(char)
    return string.format('%02x', string.byte(char))
  end))
end
local result = redis.call('ZSCAN', unhex(ARGV[1]), ARGV[2], 'COUNT', ARGV[3])
local rows = {result[1]}
for index = 1, #result[2], 2 do
  rows[#rows + 1] = hex(result[2][index]) .. '|' .. result[2][index + 1]
end
return rows
"""

KEY_STATUS_LUA = """-- whatsapp-ip-key-status
local function unhex(value)
  return (string.gsub(value, '..', function(pair)
    return string.char(tonumber(pair, 16))
  end))
end
local key = unhex(ARGV[1])
return {redis.call('TYPE', key).ok,
  string.format('%.0f', redis.call('PEXPIRETIME', key))}
"""

TIME_LUA = """-- whatsapp-ip-time
local now = redis.call('TIME')
return {now[1], now[2]}
"""


def fail(message: str) -> "NoReturn":
    raise VerificationError(message)


def docker_redis(docker: str, container: str, database: int, *args: str) -> list[str]:
    command = [
        docker,
        "exec",
        container,
        "redis-cli",
        "--raw",
        "-n",
        str(database),
        *args,
    ]
    try:
        result = subprocess.run(
            command,
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="ascii",
        )
    except (OSError, subprocess.CalledProcessError, UnicodeError):
        fail("Could not safely query isolated recovery Redis.")
    return result.stdout.splitlines()


def eval_redis(
    docker: str, container: str, database: int, script: str, *arguments: str
) -> list[str]:
    output = docker_redis(
        docker, container, database, "EVAL", script, "0", *arguments
    )
    if not output:
        fail("Redis returned an incomplete logical dataset response.")
    return output


def redis_time_ms(docker: str, container: str) -> int:
    output = docker_redis(docker, container, 0, "EVAL", TIME_LUA, "0")
    if len(output) != 2 or not all(item.isdigit() for item in output):
        fail("Redis returned invalid verification time metadata.")
    seconds, microseconds = map(int, output)
    if microseconds > 999_999:
        fail("Redis returned invalid verification time metadata.")
    return seconds * 1000 + microseconds // 1000


def populated_databases(docker: str, container: str) -> list[int]:
    output = docker_redis(docker, container, 0, "INFO", "keyspace")
    if not output or output[0] != "# Keyspace":
        fail("Could not determine populated Redis databases.")
    databases = []
    for row in output[1:]:
        if not row:
            continue
        match = re.fullmatch(
            r"db([0-9]+):keys=([0-9]+),expires=([0-9]+),avg_ttl=(-?[0-9]+)",
            row,
        )
        if not match or int(match.group(2)) == 0:
            fail("Redis returned malformed populated-database metadata.")
        databases.append(int(match.group(1)))
    if len(set(databases)) != len(databases):
        fail("Redis returned duplicate populated-database metadata.")
    return sorted(databases)


def expiry_field(value: str) -> str:
    if value == "-1":
        return "P"
    if not value.isdigit():
        fail("Redis returned invalid key expiration metadata.")
    return f"E{int(value)}"


def write_record(file, record: str) -> None:
    file.write(record)
    file.write("\n")


def capture(docker: str, container: str, output_path: Path) -> None:
    output_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        os.chmod(output_path.parent, 0o700)
    except OSError:
        fail("Could not protect logical verification staging.")

    raw_fd, raw_name = tempfile.mkstemp(prefix=".redis-records-", dir=output_path.parent)
    os.fchmod(raw_fd, 0o600)
    raw_path = Path(raw_name)
    sorted_path = output_path.with_name(output_path.name + ".sorted")
    try:
        with os.fdopen(raw_fd, "w", encoding="ascii", newline="\n") as records:
            for database in populated_databases(docker, container):
                cursor = "0"
                while True:
                    page = eval_redis(
                        docker,
                        container,
                        database,
                        KEY_SCAN_LUA,
                        cursor,
                        "256",
                    )
                    cursor = page[0]
                    if not cursor.isdigit():
                        fail("Redis returned an invalid SCAN cursor.")
                    for row in page[1:]:
                        fields = row.split("|")
                        if len(fields) != 3 or not re.fullmatch(r"(?:[0-9a-f]{2})*", fields[0]):
                            fail("Redis returned malformed key metadata.")
                        key_hex, key_type, expires_at = fields
                        if key_type == "none" and expires_at == "-2":
                            continue
                        if key_type != "zset":
                            fail("Redis contains an unsupported key type.")
                        expiration = expiry_field(expires_at)
                        write_record(
                            records,
                            f"{database:010d}|{key_hex}|K|{key_type}|{expiration}",
                        )

                        zcursor = "0"
                        while True:
                            zpage = eval_redis(
                                docker,
                                container,
                                database,
                                ZSET_SCAN_LUA,
                                key_hex,
                                zcursor,
                                "256",
                            )
                            zcursor = zpage[0]
                            if not zcursor.isdigit():
                                fail("Redis returned an invalid ZSCAN cursor.")
                            for member_row in zpage[1:]:
                                parts = member_row.split("|")
                                if len(parts) != 2 or not re.fullmatch(
                                    r"(?:[0-9a-f]{2})*", parts[0]
                                ):
                                    fail("Redis returned malformed sorted-set data.")
                                try:
                                    score = float(parts[1])
                                except ValueError:
                                    fail("Redis returned an invalid sorted-set score.")
                                if not math.isfinite(score):
                                    fail("Redis returned an invalid sorted-set score.")
                                if score == 0:
                                    score = 0.0
                                score_bits = struct.pack(">d", score).hex()
                                write_record(
                                    records,
                                    f"{database:010d}|{key_hex}|Z|{parts[0]}|{score_bits}",
                                )
                            if zcursor == "0":
                                break

                        status = eval_redis(
                            docker,
                            container,
                            database,
                            KEY_STATUS_LUA,
                            key_hex,
                        )
                        if len(status) != 2:
                            fail("Redis returned incomplete key expiration metadata.")
                        status_type, status_expiry = status
                        if status_type == "none" and status_expiry == "-2":
                            current_time = redis_time_ms(docker, container)
                            if expires_at == "-1" or int(expires_at) > current_time:
                                fail("Redis key changed unexpectedly during logical verification.")
                        elif status_type != "zset" or status_expiry != expires_at:
                            fail("Redis key metadata changed during logical verification.")
                    if cursor == "0":
                        break

            verified_at = redis_time_ms(docker, container)

        try:
            subprocess.run(
                ["sort", "-u", str(raw_path), "-o", str(sorted_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                env={**os.environ, "LC_ALL": "C"},
            )
        except (OSError, subprocess.CalledProcessError):
            fail("Could not deterministically order Redis verification records.")
        os.chmod(sorted_path, 0o600)
        with output_path.open("w", encoding="ascii", newline="\n") as destination:
            os.chmod(output_path, 0o600)
            destination.write(f"T|{verified_at}\n")
            with sorted_path.open("r", encoding="ascii", newline="") as source:
                for line in source:
                    destination.write(line)
    finally:
        raw_path.unlink(missing_ok=True)
        sorted_path.unlink(missing_ok=True)


def row_key(line: str) -> tuple[str, str]:
    fields = line.rstrip("\n").split("|")
    if len(fields) < 3 or not fields[0].isdigit():
        fail("Logical verification records are malformed.")
    return fields[0], fields[1]


def active_records(path: Path, verification_time: int) -> Iterator[str]:
    try:
        source = path.open("r", encoding="ascii", newline="")
    except OSError:
        fail("Could not read staged Redis logical verification records.")
    with source:
        time_line = source.readline().rstrip("\n")
        if not re.fullmatch(r"T\|[0-9]+", time_line):
            fail("Logical verification time metadata is malformed.")
        lines = (line for line in source if line.endswith("\n"))
        for _, group in itertools.groupby(lines, key=row_key):
            iterator = iter(group)
            header = next(iterator).rstrip("\n").split("|")
            if len(header) != 5 or header[2] != "K" or header[3] != "zset":
                fail("Logical verification key metadata is malformed.")
            expiration = header[4]
            if expiration == "P":
                expired = False
            elif re.fullmatch(r"E[0-9]+", expiration):
                expired = int(expiration[1:]) <= verification_time
            else:
                fail("Logical verification expiration metadata is malformed.")
            key = row_key("|".join(header) + "\n")
            member_count = 0
            if not expired:
                yield "|".join(header) + "\n"
            for line in iterator:
                fields = line.rstrip("\n").split("|")
                if (
                    len(fields) != 5
                    or fields[2] != "Z"
                    or (fields[0], fields[1]) != key
                    or not re.fullmatch(r"(?:[0-9a-f]{2})*", fields[3])
                    or not re.fullmatch(r"[0-9a-f]{16}", fields[4])
                ):
                    fail("Logical verification sorted-set records are malformed.")
                member_count += 1
                if not expired:
                    yield line
            if member_count == 0 and not expired:
                fail("Redis returned an incomplete sorted-set dataset.")


def digest_records(path: Path, verification_time: int) -> bytes:
    digest = hashlib.sha256()
    for line in active_records(path, verification_time):
        encoded = line.encode("ascii")
        digest.update(len(encoded).to_bytes(8, "big"))
        digest.update(encoded)
    return digest.digest()


def compare(before_path: Path, after_path: Path) -> None:
    try:
        with after_path.open("r", encoding="ascii") as after:
            after_time_line = after.readline().strip()
    except OSError:
        fail("Could not read final Redis logical verification time.")
    if not re.fullmatch(r"T\|[0-9]+", after_time_line):
        fail("Final Redis logical verification time is malformed.")
    final_time = int(after_time_line[2:])
    if digest_records(before_path, final_time) != digest_records(after_path, final_time):
        fail("Redis logical dataset changed during AOF recovery.")


def main() -> int:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="action", required=True)
    capture_parser = subparsers.add_parser("capture")
    capture_parser.add_argument("--docker", default="docker")
    capture_parser.add_argument("--container", required=True)
    capture_parser.add_argument("--output", required=True, type=Path)
    compare_parser = subparsers.add_parser("compare")
    compare_parser.add_argument("--before", required=True, type=Path)
    compare_parser.add_argument("--after", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.action == "capture":
            capture(args.docker, args.container, args.output)
        else:
            compare(args.before, args.after)
    except VerificationError as error:
        print(str(error), file=sys.stderr)
        return 1
    if args.action == "compare":
        print("Redis logical dataset verification passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
