# Backup and VPS recovery

This document describes the repository-side backup foundation for the
single-VPS deployment. Restic encrypts backups before storing them in a
private Cloudflare R2 bucket. Real credentials remain on the VPS and in the
operator's separate recovery escrow; they must never be committed to GitHub or
stored in the Restic repository.

## Scope

The backup job covers:

- The application PostgreSQL database (`whatsapp_agent` by default).
- An online Redis-generated RDB snapshot of the full app Redis dataset,
  including the application database 1 (`app_redis.rdb`).
- The n8n PostgreSQL database (`n8n`) and `n8n_data` volume when
  `BACKUP_N8N_ENABLED=true`.
- The Evolution PostgreSQL database and Redis volume when
  `WHATSAPP_PROVIDER=evolution` is set in `production.env`.
- The Caddy data and Caddy config Docker volumes; `n8n_data` when explicitly
  enabled.
- A non-secret manifest containing the UTC timestamp and Git revision.

The approved example configuration explicitly sets
`BACKUP_N8N_ENABLED=false`; this feature does not add n8n artifacts or alter its
existing conditional support.

The Caddyfile and Compose files are recovered from GitHub. Runtime environment
files, Restic credentials, R2 credentials, SSH keys, and the n8n encryption key
are not backed up by Restic and must be recovered separately.

## VPS secret layout

Create these files outside the repository, owned by root with mode `0600`:

```text
/etc/whatsapp-ip-agent/production.env
/etc/whatsapp-ip-agent/backup.env
/etc/whatsapp-ip-agent/restic-password
```

`production.env` is consumed by Docker Compose. It contains the application,
database, n8n, Meta/Evolution, and other deployment values.

`backup.env` is based on `ops/backup/backup.env.example` and contains the
Restic/R2 settings and host/Compose paths. It must not be passed to application
containers.

`BACKUP_N8N_ENABLED` is required and accepts only the exact values `true` or
`false`. Set `true` when n8n belongs to the deployment and backup scope. The
backup then requires the n8n Compose service/container to be configured and
running, the n8n database to be connectable, and the configured n8n volume to
exist. Any missing resource fails the backup before service quiescing. Set
`false` only for an intentional n8n exclusion; the manifest records that
exclusion. A missing or invalid setting fails closed and never implies
exclusion.

`restic-password` contains the Restic repository password. Keep a separate
copy in the recovery escrow. Do not put it in `backup.sh`.

The original `N8N_ENCRYPTION_KEY` must be preserved in the recovery escrow and
in `production.env`. Restored n8n credentials depend on that exact value.

## R2 and Restic setup

Create a private R2 bucket and a token restricted to that bucket. Put the
endpoint, repository, access key, secret key, and Restic password file path in
the host-only `backup.env`. Initialize the repository once on the VPS using
the operator's approved Restic command. Do not paste credentials into shell
history or commit them.

The repository scripts use the standard Restic S3 environment variables:

```text
RESTIC_REPOSITORY
RESTIC_PASSWORD_FILE
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
AWS_DEFAULT_REGION
AWS_ENDPOINT_URL
```

## Backup operation

Before the first run:

1. Ensure the production stack is running and the PostgreSQL container is
   healthy.
2. Confirm `backup.env` points to the correct Compose project and environment.
3. Set `WHATSAPP_PROVIDER` to the active provider in `production.env`. If it is
   absent, the script accepts only the repository's explicit Compose default of
   `meta`; otherwise it fails closed.
4. Confirm the Restic repository has been initialized and is reachable.

Run:

```bash
sudo /opt/whatsapp-ip-agent/ops/backup/backup.sh
```

The script creates custom-format PostgreSQL dumps and a globals/roles dump
through the running PostgreSQL container. Before stopping any service, it
checks that the app Redis, Caddy data, and Caddy config volumes exist, plus the
Evolution Redis volume when `WHATSAPP_PROVIDER=evolution`. When n8n is enabled,
it also validates the n8n service, database, and volume. Missing required
volumes fail the run before service interruption. Archive containers use
explicit read-only Docker volume mounts, which fail rather than creating a
missing named volume.

The app Redis `app_redis_data` volume identity is checked against the running
`app-redis` container's `/data` mount and Compose volume labels. The service
must be running and respond to `PING`; it is not stopped or restarted. The
script captures `redis-cli --rdb -` to a new private partial file, rejects
failed or empty transfers, and loads the RDB in a disposable `redis:7-alpine`
container on `--network none` with no volume mounts. Only after isolated
verification succeeds does it atomically rename the file to `app_redis.rdb`.
The version 2 manifest records the Redis version, configured image reference,
image ID, artifact size, and SHA-256 checksum. Restic includes that file with
the other artifacts and the existing `restic check` remains required.

Before creating any dump files or stopping services, the script checks free
space on the filesystem containing its actual temporary work directory. It
estimates required space as:

```text
2 × included PostgreSQL database sizes
+ 2 × streamed PostgreSQL globals-dump bytes
+ 2 × streamed uncompressed tar bytes for each included volume
+ BACKUP_APP_REDIS_RDB_RESERVE_BYTES
+ BACKUP_DISK_SPACE_RESERVE_BYTES
```

The database multiplier is a conservative fallback because the custom-format
dump size is not reliably derivable from physical database size alone; it
avoids streaming every database a second time. Volume sizing streams the
uncompressed tar output directly into a byte counter through a read-only mount;
it creates no archive file and does not assume compression will reduce size.
The multiplier allows for compressed output and size changes between
measurement and backup. These read-only measurements read the selected volume
contents once before the actual archive pass, and can add I/O load. Globals
output is streamed only to a byte counter, never displayed or saved as a
preflight file. Any failed or malformed size/free-space measurement aborts
before service interruption.

The default reserve is 5 GiB (`5368709120` bytes). Set
`BACKUP_DISK_SPACE_RESERVE_BYTES` in the protected backup configuration to a
non-negative integer byte count to change it. The estimate is deliberately
conservative, not a hard upper bound; retain sufficient additional free space
for filesystem and concurrent workload changes. No files or backups are
deleted to satisfy the check.

Redis RDB generation has a separate additional 5 GiB reserve by default,
configurable through `BACKUP_APP_REDIS_RDB_RESERVE_BYTES`. This is a
conservative reserve, not a size guarantee; retain sufficient free space for
the actual Redis dataset and other concurrent filesystem use. Snapshot
generation keeps Redis available but can temporarily increase CPU use, memory
pressure, and request latency.

PostgreSQL logical dumps and the Redis RDB are each individually consistent,
but are captured at different times and are not a transactionally synchronized
cross-database snapshot. Redis writes after its snapshot point are not included.

The script stops only services that were running when checked: n8n when
enabled, Caddy, then Evolution followed by Evolution Redis for the Evolution
provider. It does not stop or restart app Redis. When n8n is explicitly
disabled, it skips the n8n dump and volume
archive and records the intentional exclusion in the manifest. Services
stopped by the backup are restarted after archiving, including on ordinary
backup failures. Recovery starts Evolution Redis before Evolution, and does
not start services that were already stopped before the backup. Caddy is
restarted by its recorded container ID, independently of Compose dependency
processing, then checked for a running state. Each service restart is attempted
at most once; EXIT cleanup can resume recovery for services not yet attempted,
but will not retry a failed or interrupted start. If Evolution Redis cannot be
restarted, Evolution is left stopped rather than started without its Redis
dependency. Docker state-query errors abort instead of being treated as
evidence that a service was stopped.

SIGINT and SIGTERM trigger the same guarded EXIT cleanup path, with exit
statuses 130 and 143 respectively. Cleanup preserves the original backup or
signal failure status if recovery also fails. No shell cleanup can run after
SIGKILL, a host crash or power loss, or a Docker daemon failure; in those cases
service state may require operator inspection and recovery.
Nonzero backup results include a safe stage label and exit status; they do not
include raw command output or configuration values.

Restic uploads an encrypted snapshot and verifies repository integrity. The
scheduled workflow does not forget or prune snapshots; it preserves existing
and future snapshots indefinitely. Confirm that no R2 bucket lifecycle rule or
other external retention process deletes repository objects.

The script fails if a dump, archive, upload, or integrity check fails.
It does not use shell tracing and removes its temporary plaintext files on exit.
Do not redirect its environment or Docker inspection output into tickets or
logs.

## Retention and target objectives

The intended client-VPS schedule is once daily at 02:00 UTC, using the
host-installable templates in `ops/backup/systemd/`. They are not installed or
enabled on a VPS by this repository. The timer is persistent, so a missed run
may be started after the host comes back online. The service writes output to
the systemd journal; a failure notification channel for the client VPS must
be selected during rollout. This Linux target is separate from the registered
Mac staging LaunchAgents and is independent of the proposed monthly
application-data cleanup.

- Target schedule: one backup per day.
- Target RPO: approximately 24 hours plus backup duration and any delay in
  detecting or recovering from a failed/missed run. This is a target, not a
  guarantee; actual RPO is unknown until scheduled production backups are
  verified.
- Initial target RTO: four hours, subject to a measured restore drill.

Configure monitoring for nonzero service results and stale successful backups.
Alerts must not include environment contents, database URLs, backup passwords,
R2 credentials, or customer data.

## Application data retention report

The backend provides `npm run retention:report` after a successful build. It is
a strictly read-only, count-only report: it returns per-model counts of records
excluded or marked as an **eligible candidate for review**. Its cutoff is the
report generation instant minus exactly 90 days (90 × 24 hours), calculated
from the UTC instant without calendar rounding. Only records strictly older
than that cutoff qualify; a record exactly at the cutoff does not. The current
report is not a cleanup job and does not delete or update application records.

Proposed design target only (not approved): monthly processing on the 1st at
04:00 in `Asia/Kolkata`, initially on Mac staging and independently of the
daily backup. No retention schedule is approved or active. Host timezone,
backup/restore readiness, and runtime operation remain unverified prerequisites.
The rolling 90-day threshold is separate from this proposed monthly cadence.
The report remains read-only; destructive cleanup is not enabled.

The existing count-only report excludes all Leads, FollowUps, InternalNotes,
and Activities; recent conversations and conversations with Leads; all
ProcessedWhatsappMessage inbound deduplication records; pending, retryable, or
sending outbound messages; and outbound records with ambiguous delivery
outcomes. A separate dry-run preview evaluates whole Lead groups by
Conversation ID using verified `closedAt` values and pending FollowUps; it
reports IDs, dependent counts, and skip reasons without personal data.
Candidate status is not approval to delete. The only confirmed candidate-scope
decision is that Conversations, including incomplete ones, may qualify for
review when `updatedAt < cutoff` and they have no linked Leads. This does not
authorize deletion. Do not remove CRM history, inbound deduplication records,
active conversations, or WhatsApp reliability records. The supported cleanup
CLI remains dry-run only and rejects `--apply`.

Do not enable destructive cleanup until dependent-record analysis is complete,
isolated database tests pass, and backup/restore readiness is verified,
including a successful backup and isolated restore verification. Any future
cleanup must record a non-sensitive summary of its outcome and per-model
counts. Monthly cleanup scheduling and completion summaries are not
implemented or verified. No complete Lead-group or destructive deletion policy
is approved. Explicit activation approval is also required before enabling
execution.

The existing backup email alert's Authorization-header construction remains an
unresolved, separately scoped issue. It has not been changed as part of
retention work; alert delivery for retention reports or failures must not rely
on it until independently corrected and verified.

The report reads multiple pages and calculates each model's counts separately.
Concurrent application writes during a report can therefore make its counts
inconsistent with a single point-in-time snapshot. Treat all results as
advisory only.

## Restore procedure

The restore script is deliberately conservative: it restores a Restic
snapshot into a target directory and does not overwrite live Docker volumes.
The target directory must not already exist. Restore PostgreSQL into a
stopped-target stack with only PostgreSQL running. The single invocation below
creates the isolated directory, validates the manifest and required dumps, and
then performs the explicitly confirmed database restore:

```bash
sudo env \
  RESTORE_SNAPSHOT=<snapshot-id> \
  RESTORE_TARGET_DIR=/var/tmp/whatsapp-ip-restore \
  CONFIRM_RESTORE=yes \
  RESTORE_DATABASES=yes \
  CONFIRM_DATABASE_RESTORE=yes \
  /opt/whatsapp-ip-agent/ops/backup/restore.sh
```

This restores `globals.sql` first, then the application and n8n databases, and
Evolution when the snapshot manifest records `WHATSAPP_PROVIDER=evolution`.
Use this only against a fresh/disposable target or after deliberately stopping
dependent services; the command mutates PostgreSQL.

The restore and verification scripts use the backup manifest to distinguish
snapshots that include n8n from those where `BACKUP_N8N_ENABLED=false`
explicitly excluded it. The verified staging snapshot `32f4f867` excludes
n8n and passed the isolated restore verifier.

Manifests without `manifest_version` are treated as legacy version 1 and remain
supported by the separate logical-database restore and verification workflows;
the verifier reports Redis verification as skipped for those snapshots.
Version 2 adds the app Redis RDB with size and SHA-256 metadata, and remains
supported by those existing workflows. New named-volume recovery requires
version 3, which retains the Redis metadata and adds size and SHA-256 values
for every volume archive selected by the provider and n8n settings.
Version 1 and 2 manifests do not contain volume-archive integrity metadata and
are therefore not accepted by the named-volume recovery helper.
The manifest does not contain the Restic snapshot ID; the helper obtains the
operator-selected ID from Restic and restores that exact full ID.

For a full VPS recovery:

1. Install Docker, Compose, Restic, PostgreSQL client tools, and the
   `alpine:3.24`, `postgres:16-alpine`, and `redis:7-alpine` images on VPS B.
2. Clone the intended release from GitHub.
3. Recover `production.env`, `backup.env`, `restic-password`, and the exact
   `N8N_ENCRYPTION_KEY` from the separate secret escrow.
4. Stop public traffic and start only PostgreSQL.
5. Recreate the application, n8n, and Evolution databases as applicable.
6. Restore `globals.sql` and PostgreSQL roles first, then application, n8n, and
   Evolution dumps. The disposable verifier exercises the application and n8n
   database restores.
7. Restore the manifest-selected persistent volumes with
   `ops/backup/restore-volumes.sh` as described below. The helper resolves the
   explicitly selected Restic snapshot, restores that full snapshot ID into a
   private workspace, and verifies its v3 archive metadata before writing
   volumes. This includes the app Redis RDB-to-AOF conversion and only the
   Evolution/n8n artifacts included by the manifest. The helper does not
   restore PostgreSQL physical data and never starts application services.
8. Review the restored PostgreSQL migration state, then separately run the
   migration service only after the database and code release are verified.
9. Start application services under controlled ingress; start the selected
   provider only after the old VPS is fenced. Start Caddy only at the approved
   traffic cutover.

Do not regenerate `N8N_ENCRYPTION_KEY` during recovery. Do not reconnect or
mutate a live Evolution WhatsApp instance as part of restore verification.

## Verification

The repository-side verification script restores the snapshot into a disposable
PostgreSQL container, restores the application/n8n/Evolution databases as
applicable, runs representative application queries, and validates persistent
volume archive extraction. For version 2 it also checks the app Redis RDB
checksum and size, loads it into a disposable Redis container, waits for
readiness, and runs `PING`, `SELECT 1`, `INFO keyspace`, and `DBSIZE` without
printing key names or values. An empty Redis database is valid. Both
disposable containers use `--network none` and no production volume mounts.

For both manifest versions 2 and 3, the verifier checks the app Redis RDB's
actual size and SHA-256 against manifest metadata, verifies that the recorded
Redis image ID is available locally, and loads the RDB in a disposable Redis
container. It waits for Redis readiness and runs `PING`, `SELECT 1`,
`INFO keyspace`, and `DBSIZE`. Version 3 additionally records volume-archive
integrity metadata; the verifier's Redis RDB check does not perform the
named-volume helper's AOF conversion or logical-digest comparison.

The separate `restore-volumes.sh` workflow performs those recovery checks:
it compares expiration-aware logical Redis digests before conversion and after
the AOF-enabled Compose Redis restart, and requires `aof_enabled:1`. It also
validates Redis keyspace output and persistence files during recovery.

```bash
sudo env VERIFY_SNAPSHOT=<snapshot-id> \
  /opt/whatsapp-ip-agent/ops/backup/verify-restore.sh
```

On the Mac staging host, run the verifier as the account that owns the staging
configuration and set `VERIFY_CONFIG_FILE` to
`$HOME/.config/whatsapp-ip-agent/backup-staging.env`. The verifier loads that
file, its referenced shared configuration, then the staging file again. Always
set `VERIFY_SNAPSHOT` to the intended hexadecimal snapshot ID; `latest` is not
accepted.

Do not treat placing an RDB into an existing AOF-enabled volume as a safe
general restore procedure. `restore-volumes.sh` requires a v3 manifest, checks
the recorded size and SHA-256 for the app Redis RDB and every selected volume
archive, validates exact Compose service mounts and operation/project volume
labels, and refuses existing target volumes, nonempty targets, or volumes
attached to any container. It resolves the supplied snapshot ID or prefix to
exactly one full ID from the tagged Restic snapshots, then restores that ID
into a new private workspace. It validates the manifest in place, then stages
the selected data artifacts and recovery Compose/env inputs privately and
verifies staged bytes before use; it does not place
the snapshot ID in the manifest or trust a separate editable receipt as proof
of provenance. It loads the staged RDB into a new app Redis volume with AOF
disabled, enables AOF through Redis, waits for Redis 7 multipart AOF files,
strictly validates Redis keyspace output and file ownership without printing
key names or values, then starts only the `app-redis` service from the
validated recovery Compose file with `redis-server --appendonly yes`. An
expiration-aware logical-digest comparison before conversion and after the
AOF-enabled restart verifies the recovered Redis data; the helper also
requires `aof_enabled:1` after that restart.
The helper stops and removes only its positively identified Redis helper
container; it does not clear the recovered volumes, delete the private recovery
network, or start backend, frontend, Caddy, n8n, Evolution, or migration
services. The recovery Compose app-redis image and command are checked against
the selected manifest; this isolated check is not a production-stack startup
test. The isolated Docker/Compose behavior for snapshot `eb27b643` was
subsequently exercised in the rehearsal recorded below; that result is specific
to the tested environment and does not establish compatibility with every VPS.

Before making staging copies, recovery verifies the source RDB and selected
volume archives against their manifest sizes and SHA-256 values, validates the
archives, and reports a logical regular-file byte estimate for each selected
volume. It also checks the recovery Compose/env source files and includes those
copies in the staging estimate. The available temporary-workspace space is
measured on the actual staging destination directory with Python
`os.statvfs()`: available bytes are `f_bavail × f_frsize`; required additional
bytes are the sum of the verified source sizes of the RDB, selected archives,
and Compose/env files that will be copied. The fresh staging directory must be
empty, and its existing contents are not counted as new copies. The check has
no added safety margin and is a point-in-time comparison, not a guarantee
against concurrent disk use or later writes.

This temporary-filesystem check runs only after Restic has retrieved the
snapshot into the temporary workspace. It cannot protect the earlier Restic
retrieval from exhausting that filesystem. Archive logical size sums validated
TAR regular-file member sizes and excludes directories; it does not extract
files. Logical size is not guaranteed physical allocation because filesystem
block rounding, metadata, sparse-file behavior, and later writes can differ.

Before any recovery volume is created, the operator must set
`CONFIRM_DOCKER_VOLUME_CAPACITY=yes` after independently verifying adequate
capacity for the Docker daemon's volume-storage backend. This is an explicit
operator attestation, not an automated capacity measurement. The CLI
machine's `df` output is not proof of Docker storage capacity: Linux Docker
storage, Docker Desktop's VM, remote Docker daemons, and other volume backends
may use different filesystems or capacity controls. The attestation does not
guarantee sufficient space, and the script does not create test volumes or
perform write-based capacity probes.

Redis restore seeds an RDB and converts it to AOF in the same Docker volume.
The RDB and generated AOF files may coexist during conversion. Manifest
metadata cannot reliably bound the generated AOF size, and RDB size does not
predict final AOF size. The operator must account for this uncertainty when
verifying Docker storage capacity; no AOF reserve or general safety margin is
invented. Capacity failures do not trigger deletion of backups, Docker pruning,
or cleanup of unrelated files/resources.

The helper validates volume archives before extraction using the same open
archive file object it later extracts, avoiding a second open of a mutable
archive path. It rejects absolute
and traversing paths, duplicate entries, symlinks, hardlinks and special
files; rejects setuid and setgid bits on all archive members; and permits the
sticky bit only on directories that also have world-write permission. Sticky
bits on regular files or directories without world-write permission are
rejected. Accepted directory permission bits, including mode `1777`, are
preserved during extraction. The helper extracts numeric UID/GID, file modes,
directory modes and timestamps using a root Python helper container. This
deliberately fails closed on any archive containing links. Archive entries are
committed without replacing existing paths, using directory-relative no-follow
operations. If a commit fails after some entries were installed, the already
committed paths remain; the helper removes only its private staging directory
and reports failure.
Never reuse or clear an affected volume without inspecting it. Validate on a
disposable recovery volume first.
The archive-extraction and volume-check helper images must be configured as
immutable references in the backup environment:
`RESTORE_HELPER_IMAGE=python:3.12-alpine@sha256:<approved-digest>` and
`RESTORE_ALPINE_IMAGE=alpine:3.24@sha256:<approved-digest>`. There are no
mutable-tag defaults. `RESTORE_HELPER_PLATFORM` must be set to the
operator-approved Docker daemon platform in `os/architecture` form. No image
digests or supported-platform list have been approved by this repository yet;
named-volume recovery therefore remains blocked until operators establish
these values through their trusted release and platform-approval process.

Obtain each digest from trusted publisher release metadata or another
organization-approved provenance/signature process, review and approve it,
then provision the corresponding digest-pinned image locally before recovery.
Do not treat a locally reported RepoDigest by itself as proof that the digest
is trusted. Recovery inspects each configured image and requires the exact
approved digest in its RepoDigests, a valid Docker image ID, and an OS and
architecture matching both the configured platform and Docker daemon platform.
It then executes the helper by the inspected image ID with pulls disabled and
checks the completed container's image ID and recovery-operation labels before
removing that container. The disposable Alpine volume check uses the same
verification and execution procedure. Redis retains its separate manifest
image-ID verification.

The configured platform is the Docker daemon's platform, not necessarily the
host OS: macOS Docker Desktop typically runs a Linux daemon. Operators must
approve a platform supported by their daemon and provision both helper images
for it. The script compares the configured value exactly with Docker's daemon
platform and each image's inspected OS/architecture; it does not infer a
project-wide supported-platform list. To update an approved image, repeat the
trusted provenance review, provision the new digest-pinned image for the
approved platform, update the corresponding configuration value, and rerun
the recovery safety tests/rehearsal. Recovery never pulls helper images from a
registry; missing or mismatched local images fail closed before volumes or
networks are created.

The exact Redis image ID recorded in the manifest must also be available
locally. Redis version/image compatibility and volume extraction were exercised
in the isolated Docker rehearsal recorded below. A rehearsal on one Docker
environment does not prove compatibility with every Linux VPS or replace a
complete disaster-recovery test.

The volume helper supports only version 3 manifests. A version 1 or 2 snapshot
may still be used by the separate logical-database restore and verification
workflows, but lacks volume archive hashes and cannot be used for this
named-volume recovery procedure. A version 2 manifest still contains the app
Redis RDB integrity metadata, but that alone does not establish archive
integrity.

After `restore.sh` retrieves and verifies the selected snapshot, prepare a
**separate recovery-only Compose file and credential-free env file**. Do not
point the helper at `docker-compose.prod.yml` or production environment files.
The recovery Compose project name must be a fresh
`whatsapp-ip-recovery-<24 lowercase hex characters>` value; its suffix is the
operation ID. The Compose file must contain only `app-redis` and `caddy`, plus
`evolution-redis` only for an Evolution snapshot and `n8n` only when the
manifest says n8n was backed up. It must define the exact named-volume service
mounts above, a single project-scoped network marked `internal: true`, no
published ports, environment variables, credentials, external networks,
service dependencies, bind mounts, or unrelated services. Add the operation ID
label `io.whatsapp-ip.restore.operation` to each service, volume, and network.
The helper creates the Docker volumes with matching Compose project/volume
identity labels and verifies them after creation; do not set Docker's reserved
`com.docker.compose.*` labels manually in the Compose file.
`app-redis` must use the manifest's Redis image and command
`redis-server --appendonly yes`, and its service labels must include
`io.whatsapp-ip.restore.operation` set to the operation ID,
`io.whatsapp-ip.restore.project` set to the recovery project name, and
`io.whatsapp-ip.restore.role` set exactly to `compose-app-redis`. These labels
are validated before any recovery Docker resources are created. The other
data-only service definitions are never started by the helper. The env file is
used only for Compose interpolation and must contain no production secrets.

Ready-to-copy templates are provided in `ops/backup/`:
`recovery-compose-meta-excluded.yml`, `recovery-compose-meta-n8n.yml`,
`recovery-compose-evolution-excluded.yml`, and
`recovery-compose-evolution-n8n.yml`. Select exactly one by reading
`whatsapp_provider` and `n8n_backup` in the selected snapshot's `manifest.txt`;
do not infer the branch from a snapshot ID or the current production
configuration. Copy the chosen template and `recovery.env.example` into the
private recovery directory, then replace the example project and operation
IDs with a fresh matching pair. The example environment file contains no
service credentials.

The helper creates fresh, uniquely named target volumes only after confirming
that none exists, then checks Docker labels, attachment state, and emptiness.
An interrupted or failed run can leave operation-labelled volumes and network
behind. It never deletes those volumes or clears their contents; a repeated
run using the same project will fail closed and requires manual inspection.
Docker does not offer an atomic transaction spanning volume inspection,
creation, and filesystem writes, so a concurrent Docker administrator or
daemon-level actor remains outside the helper's race-safety guarantee.

Run the following only after an operator has verified the snapshot and
recovery-only Compose files. Replace the example project suffix with a newly
generated, unused 24-character lowercase hex value. The invoking account must
have permission to access the intended Docker daemon and Docker Compose, as
well as the Restic repository and recovery files. The helper loads
`BACKUP_ENV_FILE` (default `/etc/whatsapp-ip-agent/backup.env`) for Restic
configuration and resolves the selected ID or prefix against snapshots tagged
`whatsapp-ip-agent`. It refuses invalid or ambiguous selections and passes the
resolved full ID explicitly to `restic restore`; it never substitutes the
latest snapshot. Running without `sudo` worked in the recorded rehearsal, but
is not guaranteed to be possible on every VPS.

Set `CONFIRM_DOCKER_VOLUME_CAPACITY=yes` only after independently verifying
adequate Docker daemon/backend storage capacity. This is an explicit operator
attestation, not an automated measurement of Docker named-volume capacity.

```bash
env CONFIRM_VOLUME_RESTORE=yes \
  CONFIRM_DOCKER_VOLUME_CAPACITY=yes \
  RECOVERY_PROJECT_NAME=whatsapp-ip-recovery-0123456789abcdef01234567 \
  RECOVERY_COMPOSE_FILE=/var/lib/whatsapp-ip-agent/recovery/recovery-compose.yml \
  RECOVERY_ENV_FILE=/var/lib/whatsapp-ip-agent/recovery/recovery.env \
  /opt/whatsapp-ip-agent/ops/backup/restore-volumes.sh \
  01234567
```

This command is **mutating**: it writes the explicitly confirmed, manifest-
selected Docker named volumes and starts then removes only the isolated
recovery app Redis container for the AOF restart check. It requires a v3
snapshot, a new project ID, fresh targets, correct labels/mounts, and locally
available images. It does not restore `postgres_data`, run migrations, start
production services, or connect to live WhatsApp identities. It restores
Caddy data/config unconditionally, Evolution Redis only for the Evolution
provider, and n8n data only when included by the manifest. The Restic
credentials remain in the configured backup environment and are not copied
into the recovery artifact staging directory.

Automated archive tests use local tar fixtures; recovery orchestration safety
tests use fake Docker commands. Separately, an actual isolated Docker/Compose
rehearsal used a retrieved and decrypted Cloudflare R2 snapshot as recorded
below. The automated tests and that rehearsal provide different evidence;
neither alone proves a complete replacement-VPS disaster recovery.

### Isolated recovery rehearsal — 2026-11-06

The named-volume recovery operation was rehearsed with snapshot `eb27b643`.
Its manifest was version 2, recorded provider `evolution`, and explicitly
excluded n8n. The snapshot was retrieved and decrypted from Cloudflare R2 for
this isolated Docker/Compose test.
This historical rehearsal used the previous helper and predates manifest v3;
the v2 snapshot is not accepted by the current named-volume helper because it
does not record archive hashes.

PostgreSQL logical dumps were restored separately and representative queries
were verified. The `caddy_data`, `caddy_config`, and `evolution_redis_data`
archives were restored into isolated named volumes; each restored volume was
recursively compared with its original archive, with no differences. The app
Redis RDB size and checksum matched the manifest. It was converted to multipart
AOF, and the isolated recovery Compose Redis service loaded the converted state
successfully. The Evolution Redis RDB was validated, and its incremental AOF
was validated on a temporary copy. Recovery Redis responded successfully and
passed keyspace and persistence checks.

The temporary recovery Redis container was removed. The four recovery volumes
(app Redis, Caddy data, Caddy config, and Evolution Redis) and the internal
recovery network were intentionally preserved for inspection. Afterward, the
production stack was checked: all seven services were running and all six
services with health checks were healthy.

This was **not** a complete replacement-VPS disaster-recovery test. The VPS
was not rebuilt, the full recovered application stack was not started, WhatsApp
messaging was not tested, and DNS/HTTPS cutover was not performed. The rehearsal
does not prove portability to every Linux VPS. Preserve the recovery volumes
until separately authorized cleanup; the helper does not automatically delete
volumes or roll back. A failed restoration can leave partially populated
recovery volumes, which must be inspected rather than reused or cleared
automatically. PostgreSQL logical restoration remains separate. Do not reconnect
a live WhatsApp identity during isolated verification. Full application
recovery and traffic cutover still require separate verification.

`restore.sh` and `verify-restore.sh` still do not restore named volumes.
PostgreSQL remains a separate logical restore. A failed extraction can leave
successfully restored earlier volumes intact. The helper never deletes
unexpected target contents or operation-labelled volumes; inspect all
recovery resources after any error. Fence the old VPS and keep public ingress
closed until the full PostgreSQL, volume, application and provider recovery
has been separately verified.

### Staging verification milestone — 2026-10-20

The manual staging backup on October 20 succeeded and created snapshot
`32f4f867` in the intended `whatsapp-agent-staging` R2 repository. The isolated
verifier passed for this snapshot with exit status 0; its disposable PostgreSQL container used
`--network none`, and production databases, volumes, and services were not
modified. The earlier snapshot `344783dd` remains preserved; its manifest
contains a blank line and its isolated verification failed. Do not modify that
snapshot.

All 12 tests in `ops/backup/macos/test-backup-agent.sh` passed. Both per-user
macOS LaunchAgents are registered on this Mac: backup at 02:00 IST and status
check at 03:00 IST. These registered jobs are local copies; the repository
plist files below are templates. A Resend test email was delivered to the
configured Gmail address, and the local alert configuration has owner-only
permissions. Failure/recovery alert behavior passed isolated tests, not a
real production backup failure test.

The separate real backup attempt on November 4, 2026, failed with exit status 1
after approximately 46 seconds and left Caddy stopped. Caddy was manually
started afterward and the CRM became accessible. This failure did not produce
a confirmed Restic snapshot and must not be treated as a successful backup.

An overnight scheduled backup has not yet been confirmed. The Mac must be
powered on and able to run the jobs; sleep may delay execution. These results
do **not** establish a complete fresh-host disaster-recovery drill, ongoing
service health, monthly report scheduling, development-credential rotation,
or R2 object retention/lifecycle settings.

This is not a full service-level restore drill. A complete fresh-host drill must
restore into disposable PostgreSQL/Docker volumes and verify:

- Application conversations, leads, and processed-message records.
- n8n workflow loading and credential decryption with the original key.
- Evolution database and Redis state when enabled.
- Backend health and admin login.
- Caddy certificate/state loading.
- No public traffic or real WhatsApp message delivery from the test stack.

Record the restore duration and update the RTO if it exceeds four hours.

Restic snapshots must be retained indefinitely. Never run `restic forget` or
`restic prune`, and do not configure R2 object expiry or deletion. The
application's strict 90-day UTC retention report remains report-only and does
not authorize live database cleanup. Do not deploy to the client VPS until
the remaining local acceptance criteria have been completed and reviewed.

## Failure detection and rotation

The backup command must return nonzero on any failure. The host monitor should
alert on a failed run or when the last-success timestamp is older than the
daily schedule plus an agreed grace period. Alert messages must not include
environment contents, database URLs, backup passwords, R2 credentials, or
customer data.

To rotate a compromised R2 credential:

1. Create a replacement R2 token limited to the backup bucket.
2. Update only the root-owned host `backup.env`.
3. Run a repository read and a test backup.
4. Revoke the old R2 token.
5. Confirm the next scheduled backup and update the recovery escrow.

No application code or Docker image change is required. Restic repository
password rotation is a separate, deliberate operation.

## Mac staging automation

`ops/backup/macos/backup-agent.sh` provides a per-user macOS runner and status
check. The LaunchAgent templates in `ops/backup/macos/` schedule the backup for **02:00
local Mac time** and the stale/failure check for 03:00 local time. launchd
uses the Mac's current local timezone; this Mac is configured for
Asia/Kolkata (IST, UTC+05:30). A sleeping Mac may defer a calendar job until wake. A powered
off Mac can miss it; macOS launchd does not provide the Linux systemd
`Persistent=true` behavior configured by the VPS timer.
Both plists set an explicit PATH containing the verified Homebrew location
`/opt/homebrew/bin` and macOS system directories `/usr/bin`, `/bin`,
`/usr/sbin`, and `/sbin`.

These repository files are templates, distinct from the per-user plist copies
already registered on this Mac under `~/Library/LaunchAgents/`. They contain
this checkout's current absolute project and home paths. Review and adjust
those paths if the checkout or user account changes. A registered schedule
does not prove a scheduled run has succeeded.

### Required local configuration

The runner requires the protected staging file
`~/.config/whatsapp-ip-agent/backup-staging.env`. It must set explicit,
absolute paths for `BACKUP_ENV_FILE` (the protected Restic/R2 configuration),
`PRODUCTION_ENV_FILE` (also owner-only), and `COMPOSE_PROJECT_DIR`; identify
`COMPOSE_FILE` and `COMPOSE_PROJECT_NAME`; and explicitly set the
application/n8n/Evolution database names and the relevant `BACKUP_*_VOLUME`
names. Set `BACKUP_N8N_ENABLED=false` for this staging deployment, which
intentionally does not use n8n; deployments that include n8n must set it to
`true`. It requires a readable `RESTIC_PASSWORD_FILE` with owner-only
permissions and non-empty Restic/R2 configuration. No repository URL,
password path, project path, Docker executable path, or volume name is inferred
by the wrapper.

The protected Restic/R2 config must be an assignment-only shell file, owned by
the current Mac user and inaccessible to group/other users. The staging file
overrides its staging paths after loading the shared Restic/R2 settings. The
staging, Restic/R2, production environment, and password files are checked
without printing their values.
`BACKUP_DOCKER_BIN` must explicitly name the already-installed executable
Docker CLI; the wrapper does not search for or install Docker. The Docker path
is verified locally as
`/Applications/Docker.app/Contents/Resources/bin/docker`. Before a backup, the
runner requires that configured path to be absolute and executable, then
prepends its directory to PATH. If it is missing or invalid, the runner fails
closed before invoking the backup script. `BACKUP_RESTIC_BIN` may specify a
Restic executable; otherwise it uses the documented
`/opt/homebrew/bin/restic` path. The runner confirms both executables exist
but does not run them during a status check.

The checkout's Compose file declares project `whatsapp-ip-agent-prod` and
volumes `n8n_data`, `caddy_data`, `caddy_config`, and `evolution_redis_data`.
The wrapper requires the project name and configured volume names explicitly;
it does not query Docker to verify runtime resources. For the observed staging
configuration, the referenced environment files and Docker CLI path have been
configured and their local paths verified. The runner still fails closed if a
required path or executable later becomes unavailable.

### State, logs, and detection

State is stored under
`~/Library/Application Support/WhatsApp IP Agent Backup/state/`; logs are in
`~/Library/Logs/WhatsApp IP Agent Backup/`. The runner creates these final
directories with mode `0700` and requires current-user ownership. State files
are written atomically with owner-only permissions. `last-success.epoch` is
updated only after `backup.sh` returns success; that script's success includes
the Restic integrity check. A failed backup preserves the prior success
timestamp and records a non-secret failed status. A lock directory prevents
overlapping backup runs; if the process is interrupted and leaves a stale
lock, the runner does not try to clear it. Backup and status operations share
the same atomic lock. If it is held, the second operation exits nonzero
without changing the lock or rotating logs.

To recover a suspected stale lock, first inspect the exact state directory and
lock path without changing it. Check the process list for the runner's `run`
invocation and its backup child process; allow for active Docker/Compose and
Restic children as well. Recheck after a reasonable interval. Do not infer
staleness from lock age or a `running` marker alone. Only after confirming no
matching process remains, use `rmdir` on that exact, empty `backup.lock`
directory. Never use recursive deletion, and stop if ownership or active
process state is ambiguous.

The log is capped at 1 MiB per file with five rotated generations (maximum
approximately 6 MiB). The backup agent suppresses child stdout/stderr so
database output, environment values, command diagnostics, and sensitive command
lines are not persisted. The backup process reports a fixed stage label and
numeric exit status on failure; it does not persist raw command output,
credentials, database URLs, or environment values.

The 03:00 status job exits nonzero and records a generic result if the last run
failed/interrupted, the marker is absent/invalid, or the last success is older
than `BACKUP_STALE_AFTER_HOURS` (default 30 hours). It also exits nonzero if
the shared agent lock is already held; that busy condition is written only to
stderr, not the persistent log. Override the threshold using
`--stale-after-hours N` for the status command. For a separately approved
local state check, run:

```bash
bash ops/backup/macos/backup-agent.sh check --stale-after-hours 30
```

The status check sends a failure or stale-backup email to
`yusuffatah16@gmail.com` through the Resend HTTPS API. It sends the first email
for a continuing incident, suppresses daily duplicates, and sends one recovery
email after a subsequent successful check. The check runs at 03:00, so a
failure from the 02:00 backup is normally reported by the next check. A
delivery failure is logged generically, leaves the incident unacknowledged,
and is retried by a later check. The email contains only a generic status,
UTC timestamp, and fixed failure reason; it never includes environment values
or command output.

The local alert configuration is provisioned outside the repository at
`~/.config/whatsapp-ip-agent/backup-alert.env`. Keep the parent directory
owner-only (`0700`) and the file owner-only (`0600`), owned by the current
user. The assignment-only shell file uses:

```text
BACKUP_ALERT_API_KEY=<Resend send-only API key>
BACKUP_ALERT_FROM=<address verified with Resend>
```

Provision the key locally; never put it in a plist, command argument, Git,
log, or chat. The recipient is fixed to the approved address above. The sender
requires HTTPS to `api.resend.com`; it passes the API key through curl's
standard input configuration, suppresses response details, and records only
generic delivery status. `ops/backup/macos/backup-alert.env.example` contains
names and placeholders only.

To independently test delivery without running a backup or restore, use the
manual `test-alert` operation after the local configuration is provisioned:

```bash
bash ops/backup/macos/backup-agent.sh test-alert
```

This sends one clearly labeled test email and does not change alert incident
state. A test email has been delivered successfully. The isolated test suite
stubs curl and does not contact Resend. Failure/recovery transitions have
been tested in isolation only, not by inducing a real production failure.

The checker cannot email about failures that prevent it from executing or
obtaining its lock; a lock collision returns nonzero to launchd and is not
persisted as an alert. A powered-off Mac, unavailable network/API, invalid
sender configuration, or provider outage can also delay delivery. launchd
does not itself email on nonzero exit, so an independent monitor is still
needed to alert on a Mac that is offline or on a permanently broken checker.

### Safe code validation and future installation

The isolated test suite uses temporary directories and a stub `backup.sh`; it
does not source live configuration, run the real backup, execute Docker, or
contact Restic/R2. A separate fake `restic check` command returns a failing
status to verify the wrapper preserves failure state and exit status:

```bash
bash ops/backup/macos/test-backup-agent.sh
```

The two per-user LaunchAgents are already registered on this Mac. Registration
does not mean a scheduled run has succeeded: confirm a successful overnight
backup separately. Do not manually trigger either job as a test; loading,
unloading, and triggering are operational actions and must follow a separately
approved operations task.
