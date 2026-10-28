# Backup and Retention Handoff for a New Chat

Last audited: 2026-10-23
Confidence labels: CONFIRMED = repository evidence or local Git status; DOCUMENTED ONLY = prose in repo docs without fresh operational proof; UNKNOWN = not established by inspected repo evidence or current environment state.

This document is a read-only handoff for the current backup, restoration, automation, and application-data retention work. It is not authorization to deploy, run backups, restore data, change schedules, delete records, stage, commit, push, or run any operational commands.

## 1. Project overview and purpose

The repository is the WhatsApp IP Agent application. The backup and retention workstream is separate from the main product app logic and is focused on:

- encrypted backups of the application and supporting data,
- safe restore verification using disposable resources,
- macOS staging automation and alerting,
- Linux/VPS deployment prerequisites and deferred production rollout,
- a read-only 90-day retention report for application data,
- a later, separately approved destructive cleanup policy,
- no change to the questionnaire engine, product business logic, or application behavior unless a future authorized task clearly requires it.

Important scope boundary: the current repository evidence does not show an approved monthly destructive cleanup. The retained 90-day report is report-only.

## 2. Current verified architecture

### Repository status

- Branch: `main`
- HEAD (local Git status): `c3021bb` (`Document Mac staging backup automation status`)
- Working tree at the time of this audit:
  - modified: `ops/backup/backup.env.example`, `ops/backup/backup.sh`, `ops/backup/restore.sh`, `ops/backup/verify-restore.sh`
  - untracked: `ops/backup/backup-manifest.sh`, `ops/backup/test-backup-restore-manifest.sh`, `ops/backup/macos/`
  - protected untracked paths present in Git status but not read: `backend/node`, `backend/npm`, `backend/tsx`, `backend/whatsapp-ip-agent-backend@1.0.0`
- Git status showed `main...origin/main [ahead 1]` at the time of inspection. This is local evidence only; the user did not authorize fetch/pull or remote verification.

Source: local `git status --short --branch` and `git log --oneline -n 8` in the current repo; no remote action was performed.

### Key files and roles

- `ops/backup/backup.sh`: main encrypted backup orchestration; quiesces services, dumps Postgres, archives volumes, creates the manifest, runs `restic backup` and `restic check`, and then restores services via cleanup trap.
- `ops/backup/restore.sh`: restores a snapshot into a dedicated target directory and expects explicit confirmation.
- `ops/backup/verify-restore.sh`: verifies a snapshot in an isolated disposable environment.
- `ops/backup/backup-manifest.sh`: validates manifest structure and required backup artifacts.
- `ops/backup/test-backup-restore-manifest.sh`: isolated compatibility tests for manifest validation.
- `ops/backup/macos/backup-agent.sh`: macOS runner for local backup and stale-run checks; it manages state, logs, lock semantics, and email alerting.
- `ops/backup/macos/com.0xyusufz.whatsapp-ip-agent-backup.plist`: backup LaunchAgent scheduled for daily 02:00 local time.
- `ops/backup/macos/com.0xyusufz.whatsapp-ip-agent-backup-check.plist`: stale-check LaunchAgent scheduled for 03:00 local time.
- `ops/backup/systemd/whatsapp-ip-agent-backup.service`: Linux service template for the daily backup.
- `ops/backup/systemd/whatsapp-ip-agent-backup.timer`: Linux timer template scheduled for `*-*-* 02:00:00 UTC` with `Persistent=true`.
- `backup.env.example`: example of host-only Restic and R2 configuration.
- `.gitignore`: protects `/ops/backup/backup.env`, `/ops/backup/restic-password`, `/ops/backup/recovery/`, and `/ops/backup/tmp/`.

## 3. Backup flow and recovery flow

### Backup flow

The backup job is documented and implemented as a conservative host-side script. The current evidence shows:

- `ops/backup/backup.sh` reads `BACKUP_ENV_FILE` and requires `RESTIC_REPOSITORY` and `RESTIC_PASSWORD_FILE`.
- It resolves `WHATSAPP_PROVIDER` from `production.env` or else falls back to the repository default when present in Compose.
- It validates `BACKUP_N8N_ENABLED` as exactly `true` or `false`.
- It quiesces services before dump/archives and attempts to restart those services in its `cleanup` trap.
- It creates a manifest with fields including `created_at_utc`, `compose_file`, `whatsapp_provider`, `git_revision`, `app_database`, `evolution_database`, and `n8n_backup`/`n8n_exclusion` values as appropriate.
- It creates PostgreSQL dumps and volume archives; for Evolution it handles the Evolution DB and Redis volume.
- It then runs `restic backup` and `restic check`.
- It does not call `restic forget` or `restic prune`.

Evidence: `ops/backup/backup.sh`, `docs/backup-restore.md`, and `docs/BACKUP_MASTER_PROJECT_STATUS.md`.

### Manifest validation

The manifest parser logic is implemented in `ops/backup/backup-manifest.sh` and tested in `ops/backup/test-backup-restore-manifest.sh`.

The manifest requires:

- `created_at_utc`
- `compose_file`
- `git_revision`
- `whatsapp_provider`
- `app_database`
- `evolution_database`
- valid `n8n_backup` state: either `enabled` or `excluded` with the required exclusion marker

It rejects malformed, duplicated, or missing keys and checks the required restored artifacts for `database` and `verification` scopes.

### Restore flow

`ops/backup/restore.sh` restores a snapshot into a new target directory with explicit confirmation. It is designed to be used with a disposable target and only after careful planning. It is not a read-only script and can mutate PostgreSQL or target storage.

`ops/backup/verify-restore.sh` is the safer validation pattern: it restores to a temporary directory and uses a disposable PostgreSQL container with `--network none` to validate database dumps and archives without touching the live stack.

## 4. Current staging configuration and its verification status

### Staging status

The repository docs describe the current Mac deployment as staging, not the client's VPS. The staging environment is the local production-style Compose stack, but it is intentionally distinct from a hosted production deployment.

- `docs/BACKUP_MASTER_PROJECT_STATUS.md` says: “The existing production Compose stack on the developer's Mac is being used as staging. It is not the client's VPS.”
- `docs/vps-phase10-pending.md` explicitly marks the actual VPS deployment as PENDING.

### Verified historical results (not fresh operational proof during this read-only audit)

The repo contains the following historical validation evidence from prior work:

- manual staging backup succeeded and created snapshot `32f4f867` in the staging R2 repo,
- isolated restore verification passed for `32f4f867`,
- staging Restic integrity check passed,
- all 12 `ops/backup/macos/test-backup-agent.sh` tests passed,
- backup manifest compatibility tests passed,
- n8n toggle tests passed,
- a Resend test email delivery passed,
- `git diff --check` passed,
- shell syntax checks passed.

These are historical results recorded in repo docs and prior task logs, not fresh evidence gathered during the current audit. No backup or restore command was run in this audit.

### Not confirmed

The following remain unverified or explicitly deferred:

- successful overnight scheduled delivery on the Mac,
- full fresh-host disaster recovery drill,
- live VPS configuration or deployment,
- R2 bucket lifecycle and external expiry settings,
- any last-day-of-month or monthly destructive cleanup schedule,
- production backup run against the actual live host.

## 5. macOS backup automation and alerting status

### LaunchAgents

The repo contains two per-user Mac LaunchAgent templates:

- `ops/backup/macos/com.0xyusufz.whatsapp-ip-agent-backup.plist` schedules the backup at `Hour=2, Minute=0`.
- `ops/backup/macos/com.0xyusufz.whatsapp-ip-agent-backup-check.plist` schedules the stale-check at `Hour=3, Minute=0`.

The scripts and docs make clear that these are local scheduling templates and are not proof that the user deployed them on a production host.

### Roles of the Mac automation

`ops/backup/macos/backup-agent.sh` handles:

- logger state and log rotation,
- lock/ownership checks,
- configuration validation,
- stale-run detection,
- backup execution path and check path,
- alert email sending using a Resend API key in a protected config file,
- recovery notifications after a stale/failure condition is resolved.

### Alerting

The alerting path is implemented and was tested in isolation for successful delivery and failure/recovery transitions, but the current repo does not establish it as a live production monitoring path.

The config file is expected to live under a user-owned, private directory and may carry values like:

- `BACKUP_ALERT_API_KEY`
- `BACKUP_ALERT_FROM`
- `BACKUP_ALERT_TO`

The script enforces file permissions and ownership before using these files. It does not print secrets in the repository or logs.

## 6. Linux/VPS status and deferred deployment

`docs/vps-phase10-pending.md` is explicit: the Linux VPS deployment work remains pending and is deferred. The repo does not establish that a real production host is live or configured.

Current evidence supports these statements:

- Linux service template: `ops/backup/systemd/whatsapp-ip-agent-backup.service`
- Linux timer template: `ops/backup/systemd/whatsapp-ip-agent-backup.timer`
- Timer schedule: daily at `02:00:00 UTC` with `Persistent=true`
- The main deployment is still a future operational step and is not currently installed or verified as part of this repo snapshot.

The docs also note that production secret files live outside the repo, such as:

- `/etc/whatsapp-ip-agent/production.env`
- `/etc/whatsapp-ip-agent/backup.env`
- `/etc/whatsapp-ip-agent/restic-password`

These are host-only values and are not committed to Git.

## 7. Test inventory and historical validation results

### Backup-related tests and configs

- `ops/backup/test-backup-restore-manifest.sh`: validates manifest parsing and artifact validation for included/excluded n8n cases and malformed input.
- `ops/backup/macos/test-backup-agent.sh`: tests the Mac runner, backup path, config validation, alert behavior, stale detection, and simulated failures.
- `ops/backup/macos/test-backup-n8n-toggle.sh`: isolated stub-based tests for n8n backup behavior and rollback/restart expectations.

### Application-data retention tests

- `backend/test/applicationDataRetentionReport.test.ts`
- `backend/test/applicationDataRetentionCleanup.test.ts`

These tests verify:

- strict 90-day cutoff behavior,
- boundary conditions (`just newer`, exact cutoff, just older),
- exclusion of Leads, follow-ups, notes, activities, deduplication records, recent or Lead-linked conversations, pending messages, and ambiguous outcomes,
- no deletion behavior in the dry-run cleanup logic,
- CLI argument validation rejecting `--apply` and other flags.

### Historical result labels

The repo records the following as historical validation evidence, not fresh current-run proof:

- `ops/backup/macos/test-backup-agent.sh`: 12 tests passed
- backup manifest compatibility tests passed
- n8n backup toggle tests passed
- shell syntax checks passed
- `git diff --check` passed
- staging Restic integrity check passed
- manual staging backup succeeded
- isolated restore verification succeeded

No operational commands were run as part of this read-only handoff.

## 8. Git state and protected paths

### Git state

Current local Git state at audit time:

- branch: `main`
- HEAD: `c3021bb`
- status: one committed doc update ahead of `origin/main`, plus local modifications and untracked files under `ops/backup/`

### Protected paths

These paths are explicitly protected in the user instructions; they were not opened or read during this audit:

- `backend/node`
- `backend/npm`
- `backend/tsx`
- `backend/whatsapp-ip-agent-backend@1.0.0`

The repo intentionally ignores secrets and generated local backup data in `.gitignore`.

## 9. Application retention implementation and exact current policy

### Current implementation

The retention policy is implemented in:

- `backend/src/maintenance/applicationDataRetentionPolicy.ts`
- `backend/src/maintenance/applicationDataRetentionReport.ts`
- `backend/src/maintenance/applicationDataRetentionCleanup.ts`

### Confirmed policy behavior

The current implementation uses:

- `RETENTION_AGE_MS = 90 * 24 * 60 * 60 * 1_000`
- `getApplicationDataRetentionCutoff(generatedAt)` = `generatedAt - 90 days in milliseconds`
- strict comparison: candidates are selected only when a row is older than the cutoff (`< cutoff`), not `<=`

This is a fixed 90-day rolling window, not a calendar-month rule.

### Candidate categories explicitly enforced in current code

| Model/category | Timestamp used | Cutoff rule | Candidate status | Exclusions / protections |
|---|---|---|---|---|
| Admin sessions | `createdAt`, with `expiresAt` / `revokedAt` | `createdAt < cutoff` and session is expired or revoked | Count-only candidate for review | Active, non-expired sessions are excluded |
| Conversations | `updatedAt` | `updatedAt < cutoff && leadCount === 0` | The only confirmed policy decision: may qualify for review, including old incomplete Conversations | recent and Lead-linked conversations excluded; no deletion approval |
| Leads | none | report-only, always excluded | not a delete candidate | intentionally excluded |
| FollowUps | none | report-only, always excluded | not a delete candidate | intentionally excluded |
| InternalNotes | none | report-only, always excluded | not a delete candidate | intentionally excluded |
| Activities | none | report-only, always excluded | not a delete candidate | intentionally excluded |
| Processed inbound dedupe records | none | report-only, always excluded | not a delete candidate | explicitly excluded |
| Outbound WhatsApp messages | `updatedAt` | status `sent` or `failed` and `updatedAt < cutoff` and not ambiguous outcome | candidate for review | pending/retryable/sending messages and ambiguous delivery outcomes excluded |

### Important current facts

- `applicationDataRetentionCleanup.ts`: the cleanup path is still dry-run only.
- The cleanup script rejects arguments including `--apply`.
- The result payload uses `mode: 'dry-run'` and `deletedCount: 0`.
- The code explicitly preserves continuity and avoids destructive records.

This means the report is implemented, but no complete Lead-group or destructive deletion policy is approved or enabled. Destructive cleanup remains blocked pending dependent-record analysis, isolated database tests, backup/restore readiness, and explicit activation approval.

## 10. Monthly automatic cleanup requirement

The user intends a monthly cleanup to keep live application data lightweight, with a retention policy that keeps only the last three months of data and preserves active or business-critical records.

The repository currently shows:

- a strict 90-day report implementation,
- a report-only candidate-counting path,
- no active scheduler for monthly destructive cleanup,
- no approved deletion policy,
- no verified monthly `cron`/systemd/LaunchAgent for destructive cleanup.

The proposed design target is the 1st of each month at 04:00 `Asia/Kolkata`,
initially on Mac staging. It is not an approved schedule; no retention
schedule is installed or active.

The key distinction is:

- report-only retention is implemented,
- destructive cleanup has not been approved or implemented.

This should remain a separate future workstream. The code and docs explicitly say the retention review is a review aid, not a destructive removal policy.

## 11. Decisions still awaiting explicit user approval

The following were not resolved by the repository evidence or the current instructions:

1. whether the deletion policy should be 90-day rolling age or calendar-month retention,
2. which specific business records are safe to delete and which timestamps govern each decision,
3. exact monthly schedule (last day of month vs. first day of next month),
4. execution host and timezone for the real monthly job,
5. confirmation that the product wants a destructive cleanup at all,
6. production deployment of the Linux or macOS scheduler,
7. whether a future cleanup must run against a scheduled report-first stage before deletion,
8. whether the system should operate with reversible transactions or a more conservative per-table delete strategy.

## 12. Known risks and gaps

1. The docs show the retention policy is a report-only model, but the intended monthly cleanup has not yet been approved. Do not treat the report as permission to delete.
2. The backup implementation and restore verification are much more mature than the live production deployment. The repo does not establish a real recovery drill against the client's environment.
3. Local Mac automation is separate from Linux/VPS deployment; a working nightly Mac job is not evidence of a working production schedule.
4. The project has several historical docs that differ in wording or claims; the code and current Git state are the more reliable source of truth.
5. R2 lifecycle and bucket retention are not confirmed by repo evidence. The repo specifically warns not to rely on external lifecycle settings.
6. Stale-run recovery, duplicate executions, and monthly cleanup overlaps remain open if the destructive policy is approved later.

## 13. Prioritized next steps

1. Confirm the retention policy and exact delete-safe record categories before any destructive cleanup is written.
2. Decide whether the job is a report-only, preview-first system or a direct deletion workflow with recovery controls.
3. Confirm the execution host, timezone, and monthly schedule before enabling any automation.
4. Only after that, implement a separate destructive cleanup in a dedicated, reversible, reviewable sequence.
5. Keep the existing backup and staging verification work separate from the destructive retention cleanup until explicit approval.

## 14. Suggested workflow for the next ChatGPT conversation

1. Read this handoff and the current state docs first.
2. Confirm the exact operating environment: local staging, Mac automation, or Linux production.
3. Check the code and docs for the current retention policy and confirm no destructive cleanup is enabled.
4. If the user authorizes further work, propose a minimal plan for the next step, not an implementation.
5. Do not run backups, restores, database writes, Docker/Compose commands, scheduler changes, or destructive cleanup without explicit permission.

## 15. Ready-to-use starter prompt for the next ChatGPT

Use this prompt to start the next session:

> Read `docs/BACKUP_RETENTION_NEW_CHAT_HANDOFF.md` and the current repo docs first. Do not implement anything yet. Confirm the current backup and retention state, distinguish confirmed behavior from documentation-only claims, and identify the highest-priority missing decision or implementation step before any operational command or destructive cleanup is authorized. Respect all safety constraints: no backups, restores, Docker/Compose actions, database writes, scheduler changes, staging, commit, push, reset, stash, or destructive cleanup. Do not touch the protected untracked paths `backend/node`, `backend/npm`, `backend/tsx`, and `backend/whatsapp-ip-agent-backend@1.0.0`. Keep the work read-only and clearly label CONFIRMED, DOCUMENTED ONLY, and UNKNOWN findings. Ask for approval before any change or any operational action.

## 16. Source list inspected

- `PROJECT_HANDOFF.md`
- `PROJECT_AUDIT_TRACKER.md`
- `docs/BACKUP_MASTER_PROJECT_STATUS.md`
- `docs/backup-restore.md`
- `docs/vps-phase10-pending.md`
- `.gitignore`
- `ops/backup/backup.sh`
- `ops/backup/backup-manifest.sh`
- `ops/backup/test-backup-restore-manifest.sh`
- `ops/backup/macos/backup-agent.sh`
- `ops/backup/macos/com.0xyusufz.whatsapp-ip-agent-backup.plist`
- `ops/backup/macos/com.0xyusufz.whatsapp-ip-agent-backup-check.plist`
- `ops/backup/systemd/whatsapp-ip-agent-backup.service`
- `ops/backup/systemd/whatsapp-ip-agent-backup.timer`
- `backend/src/maintenance/applicationDataRetentionPolicy.ts`
- `backend/src/maintenance/applicationDataRetentionReport.ts`
- `backend/src/maintenance/applicationDataRetentionCleanup.ts`
- `backend/test/applicationDataRetentionReport.test.ts`
- `backend/test/applicationDataRetentionCleanup.test.ts`

## 17. Explicit safety statement

No backup, restore, database, Docker/Compose, scheduler, commit, push, or destructive cleanup operation was run during this audit. No application data was modified, and no repository files were changed beyond the creation of this handoff document. The current work remains a read-only audit and planning document only.
