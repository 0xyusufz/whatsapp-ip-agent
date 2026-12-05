# 6. Disaster recovery guide

This guide covers a total VPS loss. It is an operator workflow, not a claim
that a complete replacement-host recovery has been demonstrated.

## Recovery readiness status

- **BLOCKED:** `ops/backup/restore-volumes.sh` requires trusted digest-pinned
  Python/Alpine helper images and an approved Docker daemon platform. The
  repository does not provide approved values. Obtain and record them through
  the organization's image-provenance review before restoring named volumes;
  the exact settings are `RESTORE_HELPER_IMAGE`, `RESTORE_ALPINE_IMAGE`, and
  `RESTORE_HELPER_PLATFORM` in the protected recovery configuration.
- **BLOCKED:** There is no verified handoff from the isolated recovery-project
  volumes created by `restore-volumes.sh` to the volumes used by the
  production Compose project. The recovery templates explicitly name volumes
  with the recovery project prefix, while `docker-compose.prod.yml` declares
  its own project-scoped volumes. Do not start the application expecting it to
  use the isolated recovered volumes. A safe, reviewed and tested handoff or
  separately validated production-volume provisioning implementation is
  required first.
- **NOT IMPLEMENTED:** The company website is planned for the root domain in
  a later, separate implementation. Its absence does not block CRM recovery;
  its source, DNS, and hosting route remain unconfigured.
- **HISTORICAL:** `docs/backup-restore.md` records an isolated rehearsal using
  an older v2 snapshot and previous helper behavior. It is not proof of
  current v3 named-volume recovery or a full new-VPS restore.
- **NOT DEMONSTRATED:** No complete fresh-VPS restore, application startup,
  admin login, WhatsApp cutover, DNS/HTTPS cutover, or measured recovery-time
  exercise is established here.
- The 24-hour RPO and four-hour RTO are goals only.

Do not advertise the system as fully recoverable until these blockers are
resolved and an authorized fresh-host drill succeeds.

## Phase 1: contain the incident

1. Confirm with the VPS provider whether the host is lost, isolated, or
   recoverable. Preserve provider console evidence.
2. If the old host might still run, fence its public ingress and prevent it
   from sending WhatsApp replies before activating a new backend. Avoid two
   active copies of the same WhatsApp identity.
3. Do not delete the old VPS, its volumes, or backups until the incident owner
   approves. Do not change R2 lifecycle or run Restic prune.
4. Notify the incident owner and record the time, selected recovery point, and
   decision maker. Do not include credentials or customer payloads.

## Phase 2: provision the replacement host

Follow [VPS setup](03-vps-purchase-and-setup-guide.md): Ubuntu 24.04, SSH,
firewall, Docker Engine/Compose, DNS plan, and an approved non-overlapping
external Docker network. The production Compose file requires an external
network but does not define its driver or IPAM; verify its subnet, gateway,
and allocation range on the target VPS. App Redis has no static IP in the
committed Compose file.

Keep ports 80/443 closed or filtered until the application is verified. Do not
start the full Compose stack: it can run migrations and initialize services.

## Phase 3: recover code and secrets

Clone the approved repository commit to `/opt/whatsapp-ip-agent` and verify
the commit hash against an independent release record. Recover, through the
organization's approved escrow:

- `production.env`
- `backup.env`
- `/etc/whatsapp-ip-agent/restic-password`
- the exact original `N8N_ENCRYPTION_KEY` if n8n is enabled
- domain/DNS and provider account access as required
- the approved `RESTORE_HELPER_IMAGE`, `RESTORE_ALPINE_IMAGE`, and
  `RESTORE_HELPER_PLATFORM` values plus their image-provenance/platform
  approval records (until then named-volume restore is blocked)

Do not restore secrets from the Restic snapshot; they are not in it. Set file
ownership/modes as described in the credentials guide. The helper settings
belong in the protected `BACKUP_ENV_FILE` (default
`/etc/whatsapp-ip-agent/backup.env`), not in the credential-free recovery
Compose environment. The exact approved images must already be present on the
target Docker daemon; `restore-volumes.sh` does not pull helper images.

## Phase 4: select and verify the snapshot

Use the full snapshot ID from the controlled backup record. Check repository
access and available snapshots without exposing secrets. Then run the
isolated verifier:

```bash
sudo env VERIFY_SNAPSHOT=<snapshot-id> \
  /opt/whatsapp-ip-agent/ops/backup/verify-restore.sh
```

Replace the placeholder with the chosen ID. This contacts Restic/R2, consumes
temporary disk, and creates/removes disposable Docker containers. It does not
restore production volumes. Expected success is exit status 0 and a report
that PostgreSQL, representative queries, and the manifest-appropriate Redis
check passed. A failure is a stop condition; do not proceed with that snapshot
as if it were verified.

The repository verifier uses a TCP PostgreSQL readiness check. Confirm the
approved release contains the expected verifier and exercise it in an
isolated recovery environment before relying on it.

## Phase 5: restore PostgreSQL logical data

The restore script refuses an existing target directory and requires explicit
confirmation. It restores the selected snapshot into a new workspace. With
`RESTORE_DATABASES=yes`, it additionally restores roles/globals and logical
databases into a running target PostgreSQL service, and refuses non-empty
target databases or running dependent services.

First provision only PostgreSQL with the approved Compose file. This starts
the database and creates its persistent volume if absent; on a fresh
data-directory initialization, `postgres/init.sh` also creates the n8n
database. Do not start backend, frontend, Caddy, n8n, or Evolution. Run from
the repository directory on the VPS:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml up -d postgres
```

Confirm PostgreSQL is healthy and no dependent service is running before
proceeding. Then run as root:

```bash
sudo env \
  RESTORE_SNAPSHOT=<snapshot-id> \
  RESTORE_TARGET_DIR=/var/tmp/whatsapp-ip-restore \
  CONFIRM_RESTORE=yes \
  RESTORE_DATABASES=yes \
  CONFIRM_DATABASE_RESTORE=yes \
  /opt/whatsapp-ip-agent/ops/backup/restore.sh
```

The target directory must not exist; choose a fresh path if it does. This
command mutates the selected PostgreSQL database(s)
(`ops/backup/restore.sh:24-70` and the database preflight below that
section). It checks that PostgreSQL
is running and that backend/n8n/Evolution dependent services are stopped.
On an ordinary command failure it attempts to remove the newly created
temporary restore directory; do not assume recovery cleanup after a host
crash. Review the script output and exit code. Never aim it at a live,
non-empty database.

After restore, inspect database identity and migrations with the approved
database procedure. Do not run `prisma db push`, reset, or ad-hoc migration
commands. The production Compose `backend-migrate` service invokes
`prisma migrate deploy` when the backend dependency starts; it mutates schema.
Run it only after release/schema review and an approved backup.

## Phase 6: restore named volumes — blocked until approvals exist

The volume helper is not a substitute for the PostgreSQL restore. It accepts
only manifest v3 and explicitly selected snapshots; v1/v2 snapshots cannot
provide required volume archive hashes. It validates artifacts, helper image
digests/platform, recovery Compose structure/labels, new empty Docker volumes,
and Docker capacity attestation. It creates named volumes and a private
network; it starts an isolated app Redis to convert the RDB to AOF and checks
logical data and `aof_enabled:1`. It does not start backend, frontend, Caddy,
n8n, Evolution, or run migrations.

**Do not run this until helper image digests and platform are approved and
available locally.** Even after that prerequisite is met, recovered volumes
remain isolated; this does not unblock production application startup.
When unblocked:

1. Read the selected manifest's `whatsapp_provider`, `n8n_backup`, and archive
   metadata. Select exactly one matching template from
   `ops/backup/recovery-compose-*.yml`.
2. Copy it and `ops/backup/recovery.env.example` to a private recovery
   directory. Use a fresh project name
   `whatsapp-ip-recovery-<24 lowercase hex>` and matching operation ID.
3. Ensure recovery env is credential-free; use no production Compose file or
   production secret environment.
4. Independently confirm Docker daemon storage capacity. The script's
   `CONFIRM_DOCKER_VOLUME_CAPACITY=yes` is operator attestation, not automatic
   measurement. The RDB and AOF may coexist and AOF size is not predictable
   from RDB size.
5. Have the recovery Compose/environment and full snapshot ID reviewed by a
   second operator before execution.
6. Only then run the reviewed helper with
   `CONFIRM_VOLUME_RESTORE=yes`,
   `CONFIRM_DOCKER_VOLUME_CAPACITY=yes`,
   `RECOVERY_PROJECT_NAME`, `RECOVERY_COMPOSE_FILE`, `RECOVERY_ENV_FILE`, and
   the explicit snapshot ID argument. Set the approved
   `RESTORE_HELPER_IMAGE`, `RESTORE_ALPINE_IMAGE`, and
   `RESTORE_HELPER_PLATFORM` in the protected `BACKUP_ENV_FILE` first. Follow
   current `docs/backup-restore.md` and `ops/backup/restore-volumes.sh`; do not
   copy this note as a substitute for a reviewed exact command.

The helper intentionally does not delete restored volumes/network on success
or failure. Preserve and inspect partial resources; do not clear or reuse them
automatically.

## Phase 7: start services and verify privately

**BLOCKED: do not start the production application stack from this guide.**
The repository currently has no verified procedure to transfer or map the
recovery-project volumes into the production Compose project's volumes. Starting
the application against the isolated recovery-project volumes is not a valid
handoff and may create or use different empty volumes. This remains blocked
even after `restore-volumes.sh` succeeds. Production application startup may
proceed only after a separately reviewed and tested safe handoff or
production-volume provisioning implementation exists and is approved.

After that blocker is resolved, keep public traffic closed and webhook
delivery/callbacks controlled during private verification. Bring up the
Evolution profile and keep n8n disabled. Verify:

- PostgreSQL and app Redis health.
- Backend internal `/ready`, which checks expected Prisma migrations.
- Frontend route and admin login.
- Lead/conversation data and CRM views without exposing records publicly.
- WhatsApp webhook challenge/signature behavior and provider health, using an
  approved test number with no duplicate active sender.
- Caddy certificate state and HTTPS for the chosen domain.
- Company website only after its separate service and routing exist.

Do not send real customer messages during a recovery drill unless the owner
explicitly approves.

## Phase 8: traffic cutover and closeout

Update DNS only after the new system is verified and the old host is fenced.
Confirm DNS and HTTPS, then monitor service health and backup freshness.
Record actual restore duration and chosen snapshot age. The measured values
replace neither target until owner approval.

Keep incident records access-controlled. Do not remove old disks, partial
volumes, or recovery network until an explicit cleanup review.
