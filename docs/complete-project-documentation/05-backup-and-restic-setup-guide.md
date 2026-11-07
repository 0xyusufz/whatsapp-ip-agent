# 5. Backup and Restic setup guide

The repository backup scripts store encrypted Restic snapshots in
Cloudflare R2. The scripts do not install Restic, create an R2 account, or
install the systemd timer. No backup job is proven active merely because the
templates exist.

## What is backed up

**VERIFIED from `ops/backup/backup.sh:17-42,721-795`,
`ops/backup/backup-manifest.sh:66-139`, and
`ops/backup/backup.env.example:1-32`:**

- Application PostgreSQL logical dump and PostgreSQL globals/roles dump.
- App Redis RDB snapshot (`app_redis.rdb`) and manifest metadata.
- Caddy data and config Docker volumes.
- Evolution database and Evolution Redis volume when
  `WHATSAPP_PROVIDER=evolution`.
- n8n database and `n8n_data` only when `BACKUP_N8N_ENABLED=true`.
- A manifest with snapshot details. Current backup writer emits manifest v3.

Production/backup environment files, SSH keys, Restic password, R2 token,
company website (not in this repo), and the n8n encryption key are not
recovered from Restic; retain them in separate escrow.

The databases and Redis RDB are captured at different times and are not a
transactionally synchronized cross-database snapshot. App Redis stays online
while its RDB is generated. The backup script may stop Caddy and, for the
Evolution provider, Evolution and Evolution Redis; n8n is stopped only when
included. The script attempts guarded restart on exit but host crash,
`SIGKILL`, or Docker daemon failure can prevent cleanup.

## Create Cloudflare R2 storage

1. In the organization Cloudflare account, create a private R2 bucket in the
   approved location.
2. Create an R2 API token restricted to that bucket with object access needed
   for Restic. Cloudflare's R2 token instructions warn that the secret access
   key may only be displayed once:
   <https://developers.cloudflare.com/r2/api/tokens/>.
3. Record the account ID, bucket name, Access Key ID, and Secret Access Key in
   the organization's password manager. Never paste the secret key into shell
   commands or this repository.
4. Confirm there is no R2 lifecycle rule or external process that expires or
   deletes repository objects. The intended policy is indefinite retention.

The account ID and bucket form the repository URL and endpoint shown by the
placeholders in `ops/backup/backup.env.example`; use the correct jurisdiction
endpoint if the bucket is jurisdiction-restricted.

## Install private host-side backup configuration

**Run on the VPS** from the clean repository root. This copies only the example
file and opens a private editor; it does not initialize Restic or run a backup.

```bash
sudo install -o root -g root -m 0600 ops/backup/backup.env.example \
  /etc/whatsapp-ip-agent/backup.env
sudoedit /etc/whatsapp-ip-agent/backup.env
```

Replace placeholders and confirm these required values:

- `RESTIC_REPOSITORY`
- `RESTIC_PASSWORD_FILE`
- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `AWS_DEFAULT_REGION`
- `AWS_ENDPOINT_URL`
- `PRODUCTION_ENV_FILE`
- `COMPOSE_PROJECT_DIR`
- `COMPOSE_FILE`
- `COMPOSE_PROJECT_NAME`
- `BACKUP_N8N_ENABLED` — must be exactly `true` or `false`

The example selects `false`; that is an example, not an owner decision.
Confirm the app's actual n8n selection and backup scope. Set the database and
volume names only when the Compose project differs from script defaults.
Keep this host-only file mode 0600 and separate from `production.env`.

The Restic password file is a separate file. To generate it privately before
first repository initialization, run on the VPS:

```bash
sudo sh -c 'umask 077; openssl rand -hex 32 > /etc/whatsapp-ip-agent/restic-password'
sudo chown root:root /etc/whatsapp-ip-agent/restic-password
sudo chmod 0600 /etc/whatsapp-ip-agent/restic-password
```

Expected: no output and exit status 0. Escrow a recovery copy securely. Do not
rerun after repository initialization unless deliberately changing the
repository password with the approved Restic procedure.

## Install and initialize Restic

Restic is a host executable required by the scripts; the repository does not
install or version-pin it. Install a currently approved Restic release using
the organization's trusted package/provenance process. Check `restic version`
and record the version. Do not use an unverified download.

Initialize the R2 repository once. This command loads the assignment-only
backup config without printing its values and runs Restic as root:

```bash
sudo bash -c 'set -a; source /etc/whatsapp-ip-agent/backup.env; set +a; restic init'
```

Run only if the intended bucket/prefix is new and no repository exists there.
It creates the encrypted Restic repository. A successful result states that
the repository was initialized. If Restic says a repository already exists,
stop and verify the repository identity; do not reinitialize or change the
password to bypass the error.

Check repository readability and list snapshots:

```bash
sudo bash -c 'set -a; source /etc/whatsapp-ip-agent/backup.env; set +a; restic check'
sudo bash -c 'set -a; source /etc/whatsapp-ip-agent/backup.env; set +a; restic snapshots --tag whatsapp-ip-agent'
```

Expected: `restic check` exits 0 and snapshots lists repository snapshot IDs
or reports no snapshots yet. These commands contact R2; they are not
production Docker operations. Do not share full command output if it contains
account/bucket identifiers.

## Run and verify the first backup

Before any run, confirm production is healthy, `backup.env` targets the
correct Compose project, the provider value matches `production.env`, R2
credentials work, and enough host temporary space is available. The script
performs its own conservative filesystem space preflight but it is not a hard
capacity guarantee. `BACKUP_N8N_ENABLED` must be explicitly set.

**Mutating operation:** run from any directory on the VPS as root through
`sudo`; it produces database dumps and volume archives in a private temporary
directory, may stop services described above, writes an encrypted snapshot,
and runs `restic check`.

```bash
sudo /opt/whatsapp-ip-agent/ops/backup/backup.sh
```

Success means exit status 0 and a Restic snapshot tagged `whatsapp-ip-agent`
is visible in the correct repository. A nonzero status is a failed backup;
do not infer that a partial Restic upload is usable. Check sanitized
diagnostics and service state. Never run `docker compose down -v`, delete
volumes, or prune images to “fix” a backup failure.

List the snapshot after success using the Restic command above. Record the
full snapshot ID, completion time, repository, release commit, and exit status
in an access-controlled operational log. Do not record credentials, database
URLs, or customer data.

## Verify a selected snapshot

The verifier requires a specific 8–64-character hexadecimal snapshot ID; it
does not accept `latest`. Run as root on the VPS or a prepared isolated
verification host:

```bash
sudo env VERIFY_SNAPSHOT=<snapshot-id> \
  /opt/whatsapp-ip-agent/ops/backup/verify-restore.sh
```

Replace `<snapshot-id>` with the selected full ID or unambiguous prefix. The
script reads `backup.env`, downloads/restores the snapshot to a private
temporary workspace, creates isolated PostgreSQL and (for manifest v2/v3)
Redis verifier containers with `--network none`, validates artifacts, then
attempts to remove its owned containers/workspace. It does not mount
production volumes, but it does use local Docker and temporary disk. Do not
call it a read-only operation.

Manifest behavior:

- v1 (no `manifest_version`): logical database verification; Redis RDB
  verification reports skipped because metadata is absent.
- v2 and v3: Redis RDB size and SHA-256, local image identity, disposable
  Redis load/readiness/commands are checked.
- v3: additionally records volume archive integrity metadata.
- Named-volume recovery accepts v3 only.

The current working-tree verifier change makes PostgreSQL readiness use
`pg_isready -h 127.0.0.1 -U restore_admin -d postgres`. That edit is
uncommitted at the audit snapshot; use only a reviewed release containing the
approved implementation. **HISTORICAL:** Earlier staging verifier results
are recorded in `docs/backup-restore.md` and do not verify a new snapshot.

## Install the Linux systemd template

The repository contains:

- `ops/backup/systemd/whatsapp-ip-agent-backup.service`: root oneshot, private
  umask, runs `/opt/whatsapp-ip-agent/ops/backup/backup.sh`.
- `ops/backup/systemd/whatsapp-ip-agent-backup.timer`: daily at 02:00 UTC,
  persistent after downtime.

These are templates; they are not automatically installed. After verifying
the checkout is at `/opt/whatsapp-ip-agent` and the protected configuration
exists, install on the VPS:

```bash
sudo install -o root -g root -m 0644 \
  /opt/whatsapp-ip-agent/ops/backup/systemd/whatsapp-ip-agent-backup.service \
  /etc/systemd/system/whatsapp-ip-agent-backup.service
sudo install -o root -g root -m 0644 \
  /opt/whatsapp-ip-agent/ops/backup/systemd/whatsapp-ip-agent-backup.timer \
  /etc/systemd/system/whatsapp-ip-agent-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now whatsapp-ip-agent-backup.timer
```

This enables an automatic daily production backup. Before enabling it, owner
approval must cover service interruption, credentials, first-run readiness,
and alert handling. Verify registration:

```bash
systemctl list-timers --all | grep whatsapp-ip-agent-backup
systemctl status whatsapp-ip-agent-backup.timer --no-pager
```

Expected: timer is listed and active. That only verifies scheduling, not a
successful backup. Inspect `systemctl status
whatsapp-ip-agent-backup.service` and journal output through restricted admin
access; sanitize before sharing. An out-of-band alert channel is
**OWNER CONFIRMATION REQUIRED**; no production alert channel is configured by
these templates.

## Retention and monitoring

The backup script does not invoke `restic forget` or `restic prune`. Do not
add either to a timer. Confirm R2 lifecycle settings cannot remove repository
objects. Monitor failed systemd service runs, stale successful snapshots,
host filesystem space, R2 access, and Docker/DB health. The proposed daily
interval yields a target RPO of roughly 24 hours plus backup and detection
delay, not a guarantee.

The production systemd timer is independent of historical macOS staging
LaunchAgents. A Mac schedule does not prove a VPS schedule or vice versa.
