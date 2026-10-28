# WhatsApp IP Agent Backup and Retention — Master Status

**Status date:** 2026-10-20
**Purpose:** Single status record for the backup, recovery, automation, and
application-data retention workstream.
**Environment distinction:** The existing production Compose stack on the
developer's Mac is being used as staging. It is not the client's VPS.
**Safety boundary:** No database contents, production secrets, R2 objects,
backup payloads, or sensitive logs are recorded here.

## 1. Project purpose and scope

Establish encrypted, recoverable backups of the real WhatsApp IP Agent
application, verify recovery using disposable resources, and maintain a
reviewable monthly application-data retention report. Work is staged on the
existing Mac Compose deployment before any separately authorized client-VPS
deployment.

This workstream includes Restic with Cloudflare R2's S3-compatible API, the
application and provider-specific PostgreSQL data, necessary persistent
volumes, backup scheduling and alerting, isolated restore verification, and a
reviewable 90-day application-data retention policy.

It excludes unrelated application changes and n8n development. The backup
The staging backup explicitly sets `BACKUP_N8N_ENABLED=false`; this excludes
n8n from that staging backup and does not authorize changing or operating n8n.

## 2. Final requirements and acceptance criteria

| Requirement | Status | Current evidence and next action |
|---|---|---|
| Read/write the intended staging R2 Restic repository | **CONFIRMED FOR STAGING ACCESS** | Read-only listing confirmed snapshot `32f4f867` in `whatsapp-agent-staging`; a manual staging backup created it successfully. R2 bucket lifecycle settings remain unverified. |
| Automatically back up required application data daily | **SCHEDULED — FIRST OVERNIGHT RUN PENDING** | Per-user Mac LaunchAgents are registered for 02:00 IST backup and 03:00 IST status check. A manual backup succeeded; no overnight scheduled run has yet been confirmed. |
| Verify every backup and retain snapshots indefinitely | **IN PROGRESS** | The staging Restic integrity check passed with no errors. The script has no `forget`/`prune`; R2 lifecycle expiry and external deletion controls remain unverified. |
| Recover the snapshot into disposable resources | **VERIFIED — LIMITED SCOPE** | The isolated verifier passed for snapshot `32f4f867`, which excludes n8n; this is not a complete fresh-host disaster-recovery drill. |
| Automate failure and stale-backup alerts | **CONFIGURED — ISOLATED BEHAVIOR TESTED** | Resend test email delivery succeeded and local alert config has owner-only permissions. Failure/deduplication/recovery behavior passed isolated tests; no real production backup failure was used to test alerts. |
| Maintain a strict 90-day UTC retention report | **IMPLEMENTED** | Shared policy subtracts exactly 90 × 24 hours from report generation time; all candidate predicates use strict `< cutoff`. Boundary and UTC-offset tests exist. |
| Delete only approved eligible application records automatically | **BLOCKED** | No complete Lead-group or destructive deletion policy is approved. Cleanup remains dry-run only, the CLI rejects `--apply`, dependent-record analysis and isolated database tests are pending, and backup/restore readiness is insufficient. Preserve this block pending all safeguards and explicit activation approval. |
| Deploy the verified setup to the client's VPS | **NOT STARTED** | Host identity/access, VPS configuration, and live operation evidence are not established. Deploy only after local acceptance and separate authorization. |

Completion requires real backup evidence, snapshot metadata/content validation,
indefinite-retention verification, a complete fresh-host restore drill, tested
daily scheduling/alerts, an approved category-by-category retention policy,
separately approved cleanup safeguards and isolated tests before any deletion,
and separately verified deployment.

## 3. Current architecture and relevant components

- Production-style Compose project: `whatsapp-ip-agent-prod`.
- Services include PostgreSQL, backend, frontend, Caddy, and the optional
  Evolution API/Redis profile. The backend handles WhatsApp conversations,
  durable inbound processing, outbound delivery, Leads, and the admin CRM.
- PostgreSQL stores application data and the n8n and Evolution databases in the
  current Compose design.
- Named production volumes include `postgres_data`, `n8n_data`,
  `evolution_redis_data`, `caddy_data`, and `caddy_config`.
- The Mac's existing Compose deployment is staging only. The client VPS and
  its configuration are separate operational environments.

## 4. Existing implementation and scripts

### Backup

`ops/backup/backup.sh` loads `BACKUP_ENV_FILE` (default
`/etc/whatsapp-ip-agent/backup.env`) and requires `RESTIC_REPOSITORY` and
`RESTIC_PASSWORD_FILE`. The R2-compatible example uses:

- `RESTIC_REPOSITORY`
- `RESTIC_PASSWORD_FILE`
- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `AWS_DEFAULT_REGION`
- `AWS_ENDPOINT_URL`

The example repository uses the Restic S3 backend URL form
`s3:https://<account-id>.r2.cloudflarestorage.com/<bucket>`. Credentials and
the real repository URL must remain in protected local/host configuration, not
in Git or chat.

The script:

1. Reads provider selection from the configured production env file, falling
   back to the explicit Compose Meta default only when present.
2. Dumps PostgreSQL globals/roles, the `whatsapp_agent` application database,
   and the `n8n` database. It also dumps the `evolution` database when the
   selected provider is Evolution.
3. Archives n8n data and Caddy data/config volumes. For Evolution it also
   archives Evolution Redis data.
4. Stops n8n and Caddy when running, and stops Evolution before Evolution
   Redis for the Evolution provider. Its exit trap attempts to restart services it
   stopped and removes its temporary plaintext workspace.
5. Runs `restic backup` and then `restic check`.

It does not call Restic `forget` or `prune`. Script behavior is not proof that a
backup completed successfully or that R2 objects cannot expire externally.

### Restore

`ops/backup/restore.sh` restores a snapshot into a new target directory and
requires explicit confirmation. With database restoration enabled, it uses the
configured Compose PostgreSQL service, checks dependent-service status and
rejects non-empty target databases. It can mutate PostgreSQL and must not be
pointed at the live staging or client database. It is not a read-only
verification tool.

### Restore verifier

`ops/backup/verify-restore.sh` restores a snapshot to a temporary directory,
creates a disposable PostgreSQL container with `--network none`, restores
database dumps, runs representative SQL queries, and checks archive
extraction. It creates and removes a container and temporary files, so
running it has side effects. It passed the limited staging checks recorded in
§21. It does not prove a complete fresh-host application restore, n8n
credential decryption, service startup, or recovery into actual Docker
volumes.

### Retention

`backend/src/maintenance/applicationDataRetentionPolicy.ts` is the shared
cutoff and candidate policy. The cutoff is the report-generation instant minus
exactly 90 × 24 hours; eligibility is strictly older than the cutoff.

`applicationDataRetentionReport.ts` reports per-model totals, review
candidates, and exclusions. Current candidate categories:

- Admin sessions older by `createdAt` that are revoked or expired.
- Conversations, including incomplete ones, older by `updatedAt` with no linked
Leads may be counted for review; this is the only confirmed candidate-scope
decision and does not approve deletion.
- Outbound messages older by `updatedAt`, status `sent` or `failed`, and no
  stored ambiguous-delivery marker.

Candidate counts are advisory and do not authorize deletion. Leads,
FollowUps, InternalNotes, Activities, all `ProcessedWhatsappMessage` inbound
deduplication records, recent conversations, conversations with Leads,
pending/retryable/sending outbound work, and marked ambiguous outcomes are
excluded from deletion candidacy. Old incomplete Conversations without Leads
are candidates for review using `updatedAt < cutoff`; deletion remains disabled.

The legacy-named `applicationDataRetentionCleanup.ts` only counts candidates
and returns zero deleted counts. The supported CLI rejects all arguments,
including `--apply`; no supported deletion path or monthly scheduler exists.
It still requires database access to produce a report. Do not invoke it against
staging or production as part of this documentation milestone.

## 5. Current verified status

**Current operational status, 2026-10-20 (Mac); Git details below are
historical information from the earlier backup task:**

- Historical Git snapshot: branch `main`, HEAD
  `a7229eb8ad7037786dcdbc266c3af299ad036850`
  (`Update n8n notification tests and Docker configuration`) at that task's
  start. This is not a statement of current HEAD or remote/push status.
- Historical starting-tree state for that task: modifications only in
  `ops/backup/backup.sh` and `ops/backup/verify-restore.sh`; four pre-existing
  untracked zero-byte paths were preserved. This status document was also
  untracked. No changes were staged.
- Backend and PostgreSQL containers were running and reported healthy.
  Evolution and Evolution Redis were also running and healthy; frontend and
  Caddy were running without reported health checks.
- The backend migration one-shot container exited successfully 34 hours
  earlier; Evolution init/check one-shots exited successfully 9 days earlier.
  These are status observations, not a fresh database or migration query.
- n8n was stopped as intended for the current client scope. No n8n operations
  or workflow inspection were performed.
- Earlier 2026-10-19 checks found the expected host backup configuration
  absent; this blocker was later superseded by the successful staging backup
  and verification milestone recorded in §21. No credential values are
  included here.
- Manual staging backup created snapshot `32f4f867` in the intended
  `whatsapp-agent-staging` repository; the read-only listing confirmed it.
- Isolated restore verification of `32f4f867` passed with exit status 0.
  Snapshot `344783dd` remains preserved; its manifest has a blank line and its
  restore verification failed. Do not modify it.
- Both per-user Mac LaunchAgents are registered: backup at 02:00 IST and
  status check at 03:00 IST. An overnight scheduled backup has not yet been
  confirmed. The Mac must be powered on; sleep may delay execution.
- All 12 `ops/backup/macos/test-backup-agent.sh` tests passed. Resend test
  delivery succeeded to the configured Gmail address; local alert
  configuration is owner-only. Alert transitions were tested in isolation,
  not through a real production backup failure.
- No current client-VPS deployment or R2 lifecycle evidence is established.

**Client VPS:** Host identity/access and all live VPS/R2 backup facts remain
**UNKNOWN**.

## 6. Completed milestones

| Date | Milestone | Status and evidence |
|---|---|---|
| 2026-10-01 (repository history) | Backup/restore foundation | **IMPLEMENTED** in `8250547b634e89fa3a1c7e86dfc7c336d6922ffc`; scripts and host-only example exist. This commit does not prove operational success. |
| 2026-10-19 (repository state) | Report-only retention cutoff | **IMPLEMENTED**; policy uses strict 90 × 24-hour UTC age. Report and cleanup unit tests cover boundaries, protected records, pagination, and no mutation. |
| 2026-10-19 (prior validation in this session) | Retention unit/build validation | **Previously reported PASS** for `npm run test:unit` (17 files) and backend build. No production DB operations are claimed from these checks. |
| 2026-10-19 | n8n optional configuration work | **In progress/out of this workstream**; preserve existing changes, do not incorporate or alter them here. |
| 2026-10-19 | Initial Mac R2 local configuration check | **BLOCKED**; required host files absent and expected Restic/R2 names absent from `.env.prod`; later superseded by the successful staging milestone. |

## 7. In-progress work

- This status document is being established as the single progress record for
  the backup/restore/retention workstream.
- The Mac staging environment has a successful manual backup and isolated
  database/archive verification for snapshot `32f4f867`. The prior
  `344783dd` snapshot is preserved but its manifest caused verifier failure.
- LaunchAgents are registered and the Resend test email succeeded; the first
  overnight scheduled backup is still unconfirmed. R2 lifecycle verification
  and a complete fresh-host recovery remain outstanding.
- At the earlier Git observation, the n8n optional-configuration change was
  present in HEAD `a7229eb`; this historical fact is outside this workstream
  and was not changed here.
- Four pre-existing zero-byte untracked paths remain untouched:
  `backend/node`, `backend/npm`, `backend/tsx`, and
  `backend/whatsapp-ip-agent-backend@1.0.0`.

## 8. Pending work and blockers

1. Review actual R2 lifecycle settings and confirm no object-expiry/deletion
   rule or external pruning process can remove snapshots. Keep snapshots
   indefinitely; never run `restic forget` or `restic prune`.
2. Conduct a full fresh-host recovery drill using disposable resources,
   without public traffic or live WhatsApp delivery.
3. Confirm a successful overnight Mac scheduled run; separately verify the
   client's Linux schedule before VPS deployment.
4. Monitor Resend failure/stale/recovery delivery in operation; current
   delivery testing and transition tests are not a production failure test.
5. Schedule the monthly retention report only after approval; keep it
   report-only. No live database cleanup is authorized.
6. Rotate development credentials under an approved procedure and verify
   recovery escrow.
7. Identify/authorize the client VPS, migrate only reviewed configuration,
    and repeat operational verification there.

## 9. Backup configuration and security requirements

- Keep `production.env`, `backup.env`, and `restic-password` outside Git with
  restrictive host ownership and permissions. The Linux guide specifies
  root-owned mode `0600`; Mac permissions/ownership must be selected for the
  authorized staging operator.
- Keep a separate approved recovery-escrow copy of the Restic password and
  required application secrets. Escrow access/recovery has not been verified.
- R2 credentials should be restricted to the intended bucket. Never display
  credentials or environment-file values in logs, screenshots, tickets, or
  chat.
- Restic provides encrypted repository data when correctly configured with
  the password file; manual staging backup and isolated verification succeeded
  for snapshot `32f4f867`, but R2 lifecycle behavior has not been verified.
- The repository's intended snapshot policy is indefinite retention. Do not
  add Restic pruning, snapshot deletion, or R2 lifecycle expiry.
- Backup artifacts are plaintext in a temporary local workspace before
  Restic encryption/upload. The script uses `umask 077` and removes the
  workspace on exit; temporary-disk protection and secure deletion are not
  independently verified.
- Preserve the exact `N8N_ENCRYPTION_KEY` only if n8n remains part of a
  recovery scope. n8n is currently excluded from the client offering; decide
  whether its database/volume should remain in future backup scope before
  changing scripts.

## 10. Daily backup workflow

**Implemented design:** daily encrypted Restic backup, PostgreSQL dumps and
globals, volume archives, integrity check, and indefinite snapshots. The
systemd timer template specifies 02:00 UTC and persistent missed-run handling.

**Actual operation:** a manual staging backup completed successfully for
snapshot `32f4f867`, and its isolated verifier passed. A prior snapshot
`344783dd` has a blank-line manifest and failed verifier validation; it remains
unchanged. The Mac LaunchAgents are registered and the local alert test
email was delivered, but no overnight scheduled run is yet confirmed. The
Mac must be powered on for jobs to run; sleep may delay execution.

**Before future operations:** retain all snapshots and review R2 lifecycle
settings; never run `restic forget`, `restic prune`, or any object
expiry/deletion operation. Review service pause/restart effects, local disk
capacity, permissions, and an approved maintenance window before operational
changes.

## 11. Restore and disaster recovery workflow

`restore.sh` is a potentially database-mutating recovery tool and must only be
used with a separately confirmed disposable target. The verifier creates
temporary files and a disposable container. It has passed a limited staging
restore check using a PostgreSQL container with `--network none`; this does not
constitute a full fresh-host or service-level drill.

Minimum isolated drill should verify:

- Snapshot decryption and expected manifest/dump/archive names.
- Globals and database restore into disposable PostgreSQL.
- Representative application queries and required volume archive integrity.
- Application startup and representative health/admin behavior with public
  traffic and real WhatsApp delivery disabled.
- Provider-specific Evolution data when applicable.
- Recovery duration and limitations.

The verifier does not establish all of these service-level outcomes. No
complete fresh-host restore has been demonstrated, and RTO remains an
unmeasured target.

## 12. Monthly 90-day cleanup workflow

Current policy calculation is exactly 90 × 24 hours before the report's UTC
generation instant. Candidate comparisons are strict `< cutoff`; exactly-at
cutoff records are not older than 90 days.

Proposed design target only (not approved): the 1st of each month at 04:00 in
`Asia/Kolkata`, initially on Mac staging, independent of daily backup. No
retention schedule is approved, installed, or active. The report-only service
counts candidates; the CLI rejects `--apply`; destructive cleanup remains
disabled.

Do not implement or enable automatic deletion until:

- An application backup and integrity/snapshot-content checks pass.
- An isolated restore succeeds.
- Each category's timestamp, relational dependencies, business need, and
  recovery requirements are explicitly approved.
- Synthetic isolated-database tests verify eligible deletion and preservation
  of recent/protected records.
- Failure handling, idempotence, reporting, and alerting are reviewed.
- The Mac staging host timezone and scheduler behavior are verified.

## 13. Database table/category retention policy

| Category | Current report behavior | Destructive policy |
|---|---|---|
| `AdminSession` | Counts only records older than cutoff that are revoked or expired. | Not approved; no deletion. |
| `Conversation` | Conversations, including incomplete ones, older by `updatedAt` with no linked Leads may be counted for review. | This limited review-candidacy rule does not approve deletion; dependent-record analysis, isolated database tests, backup/restore readiness, and explicit activation approval are required. |
| `Lead` | Existing count-only report excludes Leads; a dry-run group preview exists but is not an approved retention policy. | No Lead-group or CRM deletion policy is approved. |
| `FollowUp`, `InternalNote`, `Activity` | Counted as excluded. | No deletion approval. These are CRM history. |
| `ProcessedWhatsappMessage` | Counted as excluded; inbound dedup/idempotency state. | Preserve until safe idempotency horizon is explicitly established. |
| `WhatsappOutboundMessage` | Counts old `sent`/`failed` rows except rows containing the ambiguous-delivery marker. | Not approved; retry, reconciliation, and reference behavior require review. |
| Incomplete conversations | Old conversations with no Leads are candidates for review using `updatedAt < cutoff`; recent or Lead-linked conversations are excluded. | Destructive cleanup remains disabled pending recovery checks and explicit approval. |
| Active/retryable/sending WhatsApp work | Excluded by candidate rules/statuses. | Preserve; do not purge under current policy. |

The report's candidate status is not authorization to delete. No complete
Lead-group or destructive deletion policy is approved for implementation.
Other candidate categories remain report behavior only and are not deletion
approval.

## 14. Scheduler and alerting design

- **Linux client VPS template:** `ops/backup/systemd/whatsapp-ip-agent-backup.timer`
  runs daily at 02:00 UTC with `Persistent=true`; its oneshot service runs as
  root with `UMask=0077`.
- **Installed/active status:** unknown on any VPS. Templates alone do not
  install or enable a schedule.
- **Mac staging:** both per-user LaunchAgents are registered on this Mac:
  backup at 02:00 IST and status check at 03:00 IST. The repository plists are
  templates; registered jobs use local copies. `systemctl` is unavailable on
  this Mac; launchd sleep/power-off behavior is not equivalent to systemd
  `Persistent=true`. The Mac must be powered on; sleep may delay execution.
- **Failure alerts:** Resend is configured locally outside Git. A test email
  was delivered to the configured Gmail address, and the local alert
  configuration has owner-only permissions. Failure/recovery transitions
  passed isolated tests, but no real production failure was induced.
- **Monthly retention:** proposed design target only is the 1st at 04:00 `Asia/Kolkata`; it is not approved, and no scheduler exists or is active. Destructive execution remains disabled.

## 15. Testing and validation evidence

| Check | Evidence/status | Safety/result |
|---|---|---|
| Retention boundary and UTC tests | Present in `applicationDataRetentionReport.test.ts`; previous session validation reported the unit suite passed. | Mocked/database-independent fixtures; not a production-data test. |
| Cleanup report-only/`--apply` rejection tests | Present in `applicationDataRetentionCleanup.test.ts`; previous focused unit validation reported pass. | Mocks and CLI argument validation; no deletion approved. |
| n8n notifier focused tests/build | Previously reported in the separate n8n configuration task. | Unrelated to backup correctness; no DB-backed test was run for this milestone. |
| `git diff --check` | Passed during this documentation milestone. | Read-only. |
| Compose status and configuration-file presence | Refreshed on Mac 2026-10-19; backend/PostgreSQL/Evolution/Redis healthy, frontend/Caddy running. | Read-only metadata; no database query. |
| Restic repository access/integrity | **Staging access confirmed** for `whatsapp-agent-staging`; snapshot `32f4f867` was listed after the successful backup. | R2 lifecycle behavior remains unverified. Earlier snapshot `344783dd` is preserved but has a blank-line manifest and failed isolated verification. |
| Backup script | **Manual staging backup passed** for snapshot `32f4f867`. | A real staging backup was run by the operator; no overnight scheduled backup is yet confirmed. |
| Isolated restore verifier | **Passed for snapshot `32f4f867`**, limited scope. | Isolated verifier completed with exit status 0. It used a disposable PostgreSQL container with `--network none`; production data and volumes were not modified. |
| Post-backup services | **Staging milestone reported** | All six core Compose services were running; PostgreSQL, backend, Evolution, and Redis reported healthy. This is point-in-time status, not ongoing monitoring. |
| Bash syntax and diff checks | **Passed** for both backup scripts and `git diff --check`. | Commands run during this documentation task; no backup, restore, Docker, or database operation was run here. |
| Mac backup-agent tests | **All 12 passed** in `ops/backup/macos/test-backup-agent.sh`. | Isolated fixtures/stubs; failure/recovery alert transitions tested without inducing a production backup failure. |
| Restore script / cleanup / migrations | Not run. | Database mutation prohibited. |

Do not run database-backed integration tests until an isolated test database is
independently verified. Never use the real staging database for destructive
cleanup tests.

## 16. Known risks and safeguards

1. **R2 retention is unverified:** the staging snapshot and Restic integrity
   check passed, but R2 lifecycle rules and external deletion controls have
   not been verified.
2. **Recovery evidence is limited:** snapshot `32f4f867` passed isolated
   verification, but this is not a complete fresh-host recovery or full
   application service restore. Snapshot `344783dd` remains preserved; its
   manifest contains a blank line and its isolated verification failed.
3. **Service interruption:** backup may stop Caddy and, for Evolution,
   Evolution/Redis; an unsuccessful restart makes the script fail.
4. **Verifier scope:** its disposable PostgreSQL container runs with
   `--network none`, but the verifier does not constitute a fresh-host
   disaster-recovery or complete service-level drill.
5. **Plaintext temporary artifacts:** database dumps and archives exist in the
   local temporary workspace before Restic encryption.
6. **External deletion:** no pruning appears in the backup script, but R2
   lifecycle rules and manual/external deletion remain unknown. Indefinite
   retention is not proven until those are checked.
7. **Alert coverage and measured RPO/RTO:** email/tested transitions are
   configured, but a real production failure has not exercised the alert path;
   documented RPO/RTO objectives remain targets only.
8. **Backup scope:** the verified staging configuration explicitly excludes
   n8n. Confirm scope separately before changing backup configuration for
   another deployment.
9. **Retention policy not destructive-ready:** report candidate rules are
   narrow but do not constitute approved deletion categories or recovery
   safeguards.
10. **Staging is not client VPS:** no local finding proves VPS installation,
    scheduling, access, R2 lifecycle, or recovery readiness.

Safeguards: keep all snapshot deletion/pruning disabled; do not run backup or
restore until target identity and effects are reviewed; keep cleanup
report-only; preserve all Git changes and secrets.

## 17. Client-VPS deployment plan

1. Confirm intended VPS identity, approved access route, owner, and change
   window. Do not infer host details.
2. Verify recovery escrow access and host-only production/backup configuration
   without exposing values.
3. Verify R2 bucket/prefix, restricted credentials, Restic password, and
   indefinite object retention. Do not initialize or overwrite an existing
   repository.
4. Prove the repository readable and identify a known-good application
   snapshot using metadata only.
5. Complete an isolated restore drill and document duration/results.
6. Install and verify the Linux timer and tested alerts. Confirm no pruning or
   bucket expiry policy exists.
7. Deploy only reviewed backup configuration after explicit authorization;
   verify a successful run and service restart behavior.
8. Keep monthly database cleanup disabled/report-only until its separate
   approval gates pass.

## 18. Change and milestone history

| Date | Change/evidence | Git/operational status |
|---|---|---|
| 2026-10-01 | Backup/restore scripts, example config, and recovery docs introduced in commit `8250547b634e89fa3a1c7e86dfc7c336d6922ffc`. | Repository implementation only; no live success implied. |
| 2026-10-19 | Shared retention cutoff aligned to strict UTC 90 × 24 hours; report remains read-only. | Existing uncommitted source/tests/docs preserved. |
| 2026-10-19 | n8n became opt-in and notifier tests were added. | Present in observed commit `a7229eb`; outside this workstream. |
| 2026-10-19 | Current R2 config check found required host files absent and no inspected Restic/R2 variable names in `.env.prod`. | Read-only; R2 access not attempted. |
| 2026-10-19 | Master status document created from source, docs, current Git state, and read-only Mac container/config metadata. | Documentation only; no operational change. |
| 2026-10-19 | Phase 1 local configuration inspection | Initially **BLOCKED** because required configuration/password files were absent. This was later superseded by the staging milestone below. |
| 2026-10-20 | Earlier staging backup and verifier attempt | Snapshot `344783dd` remains preserved. Its manifest contains a blank line and isolated restore verification failed; it is not the verified snapshot. |
| 2026-10-20 | Manual staging backup and isolated restore verification | Snapshot `32f4f867` was created in `whatsapp-agent-staging`; backup succeeded and isolated verification passed with exit 0. |
| 2026-10-20 | Mac daily automation and email alert setup | Both per-user LaunchAgents are registered for 02:00/03:00 IST. Resend test email delivery succeeded; all 12 isolated backup-agent tests passed. No overnight scheduled run or real production-failure alert has yet been confirmed. |
| 2026-10-20 | Backup script hardening | `backup.sh` now stops Evolution before Evolution Redis and leaves Compose restart errors visible. `verify-restore.sh` avoids the Bash `mapfile` dependency and uses `--network none` for its disposable PostgreSQL container. Bash syntax and diff checks passed. |

## 19. Phase 1 — existing R2/Restic access (historical attempts)

The checks below describe the initial Mac configuration inspections at
2026-10-19 22:01 and 22:03 (+05:30). At those times, repository access was
blocked because the expected files were absent. This historical blocker was
subsequently superseded by staging access and backup/isolated restore
verification for snapshot `32f4f867`, documented in §21.

### Findings

| Item | Status | Evidence |
|---|---|---|
| Local backup config `/etc/whatsapp-ip-agent/backup.env` | **BLOCKED** | Path absent. |
| Local Restic password `/etc/whatsapp-ip-agent/restic-password` | **BLOCKED** | Path absent. A password for an existing repository must be recovered from approved escrow; generating a replacement does not grant access. |
| Linux production env `/etc/whatsapp-ip-agent/production.env` | **BLOCKED** | Path absent; not required merely to list a Restic repository. |
| Repository-local config `ops/backup/backup.env` | **BLOCKED** | Path absent. |
| `.env.prod` Restic/R2 settings | **BLOCKED** | File exists, mode `0644`; key-name-only inspection found none of `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_DEFAULT_REGION`, or `AWS_ENDPOINT_URL`. No values were read or printed. |
| Restic executable | **CONFIRMED** | `/opt/homebrew/bin/restic`, version `0.19.1` (macOS arm64). |
| Cloudflare account endpoint/account ID | **UNKNOWN** | Not established in repository configuration or by R2 access. |
| Bucket `whatsapp-ip-agent-backups` | **UNKNOWN** | Name supplied by the user, but existence/ownership and access have not been independently verified. |
| Existing repository prefix | **UNKNOWN** | `development-restic-test/` is only an observed/user-provided prefix; it is not confirmed as the application repository. |
| Repository readable / snapshots listable | **BLOCKED** | No Restic command was run because repository identity and credentials are missing. |

### Checks and side effects

Commands/checks performed:

- `git status --short`, `git diff --check`, `git rev-parse HEAD`.
- `stat -f` on the listed config/password paths and the `.env.prod` file
  (metadata only).
- A key-name-only `grep` against `.env.prod`; no right-hand-side values were
  emitted or inspected.
- `command -v restic` and `restic version`.
- Read `docs/BACKUP_MASTER_PROJECT_STATUS.md`,
  `ops/backup/backup.sh`, `ops/backup/backup.env.example`,
  `docs/backup-restore.md`, and `docs/vps-phase10-pending.md`.

There were no Restic repository calls, Cloudflare/R2 requests, container
operations, database accesses, backup/restore/cleanup actions, migrations, or
credential reads. The only file change for this phase is this documentation
update. Existing untracked files were preserved.

### Secure local provisioning — do not send credentials in chat

First obtain explicit confirmation from the authorized Cloudflare account
owner of the account ID/endpoint, the existing bucket, and the exact Restic
repository prefix. Ask them to confirm whether
`development-restic-test/` is disposable test data or the intended existing
repository; do not point at it by assumption. For an existing repository,
recover the exact Restic password from the approved recovery escrow. Do not
initialize a repository or generate a new password for this task.

Obtain an R2 API token restricted to the confirmed bucket and **read-only**
object access for this listing phase. On the Mac, keep files in a
user-owned directory outside the repository:

```bash
install -d -m 700 "$HOME/.config/whatsapp-ip-agent"
umask 077
touch "$HOME/.config/whatsapp-ip-agent/backup.env"
touch "$HOME/.config/whatsapp-ip-agent/restic-password"
chmod 600 "$HOME/.config/whatsapp-ip-agent/backup.env"
chmod 600 "$HOME/.config/whatsapp-ip-agent/restic-password"
```

Use a local editor (not chat, shell arguments, or command history) to enter
these shell assignments in `backup.env`, replacing placeholders only with
owner-confirmed values:

```text
RESTIC_REPOSITORY=s3:https://<confirmed-account-id>.r2.cloudflarestorage.com/whatsapp-ip-agent-backups/<confirmed-existing-prefix>
RESTIC_PASSWORD_FILE=<absolute-path-to-user-config>/restic-password
AWS_ACCESS_KEY_ID=<read-only-token-access-key-id>
AWS_SECRET_ACCESS_KEY=<read-only-token-secret>
AWS_DEFAULT_REGION=auto
AWS_ENDPOINT_URL=https://<confirmed-account-id>.r2.cloudflarestorage.com
```

Put the existing repository password alone in `restic-password` using the
local editor. Preserve restrictive permissions and verify only metadata, for
example `stat -f '%Sp %Su:%Sg %N' "$HOME/.config/whatsapp-ip-agent/"*`;
never `cat`, `echo`, or otherwise print either file. Keep the recovery escrow
copy separate. Do not reuse `.env.prod` for backup credentials.

After the operator has confirmed the exact repository URL/prefix and the
read-only files are in place, the next approved check can source that local
file and run only `restic snapshots` (and, if needed, `restic ls` for snapshot
filenames). Do not use `restic init`, `backup`, `restore`, `forget`, `prune`,
or repository integrity-changing commands. Limit review to snapshot metadata
and filenames; do not read file contents. If configuration is still missing,
credentials fail, or the repository is locked, stop and report the blocker
without repair attempts.

The setup guidance above remains applicable to future operators. It is not
evidence of current file contents, credential scope, or R2 lifecycle policy.

## 20. Phase 1 retry — configuration recheck

**Historical result: BLOCKED.** At 2026-10-19 22:03 (+05:30), the two files
specified for Mac-local provisioning were still absent:

| Item | Status | Evidence |
|---|---|---|
| `~/.config/whatsapp-ip-agent/backup.env` | **BLOCKED** | `test -e` reported absent. |
| `~/.config/whatsapp-ip-agent/restic-password` | **BLOCKED** | `test -e` reported absent. |
| Restic `check` and snapshot listing | **BLOCKED / NOT RUN** | Required files are unavailable; no config was sourced and no Restic repository command was run. |
| Restic no-lock option | **CONFIRMED** | Local `restic help check` and `restic help snapshots` show `--no-lock`, which avoids repository locking for read-only repositories. This was help output only, not a repository operation. |

The user reported that the authorized owner had confirmed the R2 endpoint,
bucket, and prefix and provisioned credentials/password locally. This could
not be corroborated because the specified files do not exist at the expected
paths. No alternate locations were searched. The endpoint, bucket, prefix,
token scope, repository access, snapshot listing, snapshot purpose, and
contents therefore remain **UNKNOWN**. No secret values were read or
displayed.

Checks performed: `stat`/existence checks for the two expected files;
`restic help check` and `restic help snapshots` filtered to usage/read-data/
no-lock flags; `git status --short`, `git diff --check`, and `git rev-parse
HEAD`. No Cloudflare/R2 request, Restic repository call, Docker operation,
database access, backup, restore, cleanup, migration, or service lifecycle
operation occurred. No application or configuration file was changed.
This status document records the blocker; existing untracked paths remain
preserved.

This result was superseded by the later staging backup/restore milestone. It
does not establish the continuing permissions or location of the local
credentials; do not expose their contents. The client VPS remains out of
scope.

## 21. Staging backup and isolated restore milestones — 2026-10-20

### Earlier snapshot `344783dd`

This snapshot remains preserved. Its manifest contains a blank line and its
isolated restore verification failed. Do not modify or delete it.

### Verified snapshot `32f4f867`

- The manual staging backup succeeded and created snapshot `32f4f867` in the
  intended `whatsapp-agent-staging` R2 repository.
- The isolated restore verifier passed for this snapshot with exit status 0.
  Verification used disposable resources and did not modify production
  databases, volumes, or services.
- All 12 tests in `ops/backup/macos/test-backup-agent.sh` passed.
- Both per-user Mac LaunchAgents are registered: backup at 02:00 IST and
  status check at 03:00 IST. Registration does not establish a successful
  scheduled run; no overnight run has yet been confirmed.
- The Resend test email was delivered to the configured Gmail recipient, and
  the local alert configuration has owner-only permissions. Failure/recovery
  alert transitions passed isolated tests only, not an actual production
  backup failure.
- The Mac must be powered on and able to run the jobs. Sleep may delay
  execution.

This does **not** prove a complete fresh-host disaster-recovery drill, R2
lifecycle/indefinite-retention settings, monthly report scheduling, client-VPS
deployment, or measured RPO/RTO. Retain all Restic snapshots indefinitely:
never use `restic forget`, `restic prune`, or any snapshot/object deletion or
lifecycle operation. The 90-day application-data report remains report-only
and does not authorize live database cleanup.

## 22. Mac staging automation status — 2026-10-20

The automation code is present in the working tree, and both per-user
LaunchAgents are registered on this Mac. The repository plist files are
templates; the registered jobs use local copies under
`~/Library/LaunchAgents/`.

- `ops/backup/macos/backup-agent.sh` runs the existing backup script only
  after explicit staging/config/path/permission checks. It uses a stable
  allowlisted PATH, enforces an atomic lock directory, suppresses child output,
  rotates private logs, records last-run state, and updates the success marker
  only after the backup script (including Restic integrity check) exits zero.
- The same script provides a local marker-only check for failed/interrupted
  runs and a configurable stale-success threshold (default 30 hours).
- Two per-user LaunchAgent plists schedule backup at 02:00 and status check at
  03:00 local Mac time. Their absolute paths target the current checkout/user
  and require review if either changes. Both define an explicit PATH containing
  `/opt/homebrew/bin` and macOS system directories; the runner prepends the
  separately configured Docker executable directory only after validating it.
- `test-backup-agent.sh` uses isolated temporary fixtures and a stub backup
  script, including a fake failing `restic check`. It does not read live
  configuration, invoke Docker, or contact Restic/R2.

The staging configuration and Docker CLI path were subsequently configured
and locally verified. The Resend test email was delivered successfully, and
the local alert configuration has owner-only permissions. All 12 isolated
backup-agent tests passed. Failure/recovery alert transitions were tested in
isolation, not through a real production backup failure. No overnight
scheduled backup has yet been confirmed. Launchd uses local machine time; the
Mac must be powered on, sleep may delay a job until wake, and systemd
`Persistent=true` is not available through this LaunchAgent design.
The runner never removes a held lock automatically. A genuinely stale lock
must be confirmed by checking runner/backup child processes and manually
removing only the exact empty lock directory.

Safe validation: `bash -n` on the automation and backup shell scripts,
isolated temporary-directory tests, `plutil -lint` on both plist files, and
`git diff --check`. The runner was invoked only by isolated tests with
temporary configurations and stubs; no live-configured backup wrapper was
invoked. No containers, databases, services, R2, LaunchAgents, or retention
settings were touched.

**Next operational verification:** confirm a successful overnight scheduled
backup and continue monitoring status/alert delivery. Do not infer client-VPS
deployment from the Mac staging setup.
