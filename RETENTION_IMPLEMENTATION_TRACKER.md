# WhatsApp Automation Retention Implementation Tracker

**Tracker status:** PAUSED by product decision; excluded from current client scope. No activation, scheduling, execution, or deletion is authorized.
**Last updated:** 2026-10-28
**Authority:** This is the working progress tracker for the application-data retention implementation. Existing backup/retention handoffs and status snapshots remain historical/reference documents and may be stale.

## Current pause and handoff (2026-10-28)

- The optional 90-day monthly application-data retention/cleanup feature is **PAUSED** and excluded from current client scope. Do not activate, schedule, or run the retention report or cleanup. No actual retention deletion is authorized.
- Preserve every existing retention-related code file, migration, test, backup file, document, and uncommitted change for future continuation. Do not selectively remove shared code or omit a migration as a release shortcut.
- The project continues to use the existing local Docker Compose stack (production-configured for local testing) and its existing `whatsapp_agent` database inside the existing PostgreSQL container. Do not create another database or change database configuration.
- **User-reported environment check:** a read-only identity query from the backend reported database `whatsapp_agent`, role `n8n`, and PostgreSQL port `5432` inside Docker. This was not rerun for this handoff.
- **User-reported advisory-lock check:** the exact parameterized lock SQL in `backend/src/db/repositories/retentionLockRepository.ts` executed successfully through Prisma `$executeRaw` inside a short transaction with a unique test-only lock key (`PASS: advisory-lock SQL executed; result: 1`). No application records were inserted or deleted; no schema change or migration was performed. The transaction ended and released its transaction-scoped lock. This did **not** test contention from a second connection.
- Earlier review found the report and dry-run cleanup scripts are not wired into application startup, and no active retention scheduler or email-report workflow was identified. Some retention lock/schema changes are nevertheless used by ordinary WhatsApp/CRM service paths. Compatibility of those shared changes with a client release remains unverified; pausing retention does not establish client-release safety.
- The previous 47 focused unit-test passes (pipeline 23, report 10, cleanup 8, state machine 6) are user-reported historical results. They were not rerun during the latest advisory-lock check or this documentation update.
- A prior inspection reportedly found the retention migration applied in the local database. This is not a current verification and does not establish any remote client/production database state.

### Resume checklist

1. Read this pause record, the current `PROJECT_HANDOFF.md`, and `docs/handoff/TESTING_AND_VALIDATION.md`; then inspect live Git status and diffs before relying on any older snapshot.
2. Preserve all existing code, migrations, tests, backup automation, documentation, and uncommitted changes. Keep backup work separate from retention.
3. Before any release-scope change, map every retention-related schema field and shared service call site used by ordinary WhatsApp/CRM operations. Assess the exact matching migration and deployed database state; do not remove shared dependencies or omit a migration selectively.
4. Reassess concurrent advisory-lock behavior separately. The successful single-transaction SQL execution above does not verify blocking/contending connections.
5. Keep retention paused: do not activate or schedule it, run cleanup, or delete data. Use only the existing local Compose stack and existing `whatsapp_agent` database; no replacement database.
6. Re-run only explicitly authorized, safe checks and record their exact provenance. Treat scheduler, email, recovery, concurrency, deployment, and client-release compatibility as unverified until directly evidenced.

## Objective and confirmed policy

The eventual optional goal, if resumed and separately approved, is a monthly application-data retention review. The proposed first-day-of-month 04:00 `Asia/Kolkata` schedule, crash recovery, and email report are future design goals only. The feature is currently paused and excluded from client scope; these goals are not permission or evidence of operational activation.

- Both completed and incomplete Conversations use strict `Conversation.updatedAt < cutoff`; the cutoff is exactly 90 days before the run's fixed reference time.
- A Conversation linked to any Lead is never eligible for deletion, regardless of Lead status or `Lead.closedAt`. Multiple enquiries on one Conversation are blocked if any linked Lead exists.
- Existing restrictive retention-outcome references remain intact and block deletion.
- Missing, malformed, unknown, or incomplete dependency inventory fails closed.
- Conversation cleanup must not delete Leads, FollowUps, InternalNotes, Activities, or other CRM history.
- `Lead.closedAt` belongs to a separate Lead-retention policy. No Lead deletion is approved, and a Lead closure never authorizes deleting its Conversation.
- Review eligibility is not deletion authorization. Deletion execution remains unauthorized and disabled.

## Safety constraints and authorization

- **NOT AUTHORIZED:** Delete or mutate Conversations, Leads, CRM history, WhatsApp reliability records, or retention outcomes; enable/apply cleanup; or treat a review-eligible result as authorization.
- **NOT AUTHORIZED:** Activate, schedule, or run retention reporting/cleanup, send retention email, or perform any retention deletion.
- Keep using only the existing local Docker Compose stack and existing `whatsapp_agent` database when database work is separately authorized. Do not create another database or change database configuration. Never infer that pausing retention authorizes a database operation.
- Do not apply migrations, run cleanup, or invoke database-backed integration suites without explicit authorization for the exact operation. Do not run the reset harness against `whatsapp_agent`.
- Do not run the backend aggregate test harness until its database isolation is established. Repository documentation says `backend/test/runAll.ts` resets its configured database before each test file.
- Preserve all modified and untracked work. In particular, the current worktree contains unrelated changes and untracked artifacts; do not stage, commit, stash, reset, clean, or remove them.

## Current status

**PAUSED by product decision; excluded from current client scope.** Existing work remains in the current modified/untracked working tree and must be preserved. The source contains policy/state-machine code, dry-run cleanup, ledger helpers, a shared advisory-lock helper, ordinary-service call sites, and a migration. Earlier review did not find startup wiring for report/cleanup scripts, an active retention scheduler, or an email-report workflow. This is not a complete or operational retention system, and pausing development does not establish client-release safety.

The user reported that the local `whatsapp_agent` database had previously appeared to have the retention migration applied; this was not rechecked for this handoff. Remote client/production migration state is **UNKNOWN**. User-reported identity and single-transaction advisory-lock execution evidence is recorded above; contention between two connections and release compatibility remain **UNVERIFIED**.

### Implemented behavior

- [x] **Review-only cleanup:** `backend/src/maintenance/applicationDataRetentionCleanup.ts` returns `mode: 'dry-run'`, always reports `deletedCount: 0`, and does not call mutation methods. The supported CLI rejects `--apply`. The cleanup test uses mocked Prisma delegates that fail on mutation.
- [x] **Pure eligibility evaluator:** `evaluateConversationDeletionEligibility` in `backend/src/maintenance/applicationDataRetentionPolicy.ts` returns `deletionAuthorized: false` and fails closed for a missing/malformed inventory, invalid counts, or incomplete/unknown inventory.
- [x] **Explicit Conversation dependency inventory:** `buildConversationDependencyInventory` verifies the selected Conversation-to-Lead and Conversation-to-retention-outcome counts, plus each Lead's FollowUps, InternalNotes, and Activities counts. Missing, malformed, inconsistent, or unexpected count shapes become incomplete/unknown and cannot be candidates. Any linked Lead blocks eligibility regardless of status or `closedAt`.
- [x] **Conversation candidate rule:** `isConversationRetentionCandidate` requires strict `updatedAt < cutoff` and a complete inventory with zero Leads, zero retention-outcome references, and zero Lead descendants; completed and incomplete Conversations follow the same rule.
- [x] **Retention outcome restriction:** `ApplicationDataRetentionGroupOutcome.conversation` in `backend/src/prisma/schema.prisma` uses `onDelete: Restrict`. The evaluator treats existing outcome references as blockers.
- [x] **Pure state-machine layer:** `backend/src/maintenance/applicationDataRetentionStateMachine.ts` has explicit run and outcome transition tables, terminal states, retry-attempt validation, and duplicate recognition based only on `status`, `attempt`, and `reasonCode`. It has no deletion state, authorization output, or production call sites.
- [x] **State-machine unit registration:** `backend/test/applicationDataRetentionStateMachine.test.ts` is listed in `UNIT_TEST_FILES` in `backend/test/testSuites.ts`.

### Partially implemented / remaining gaps

- **IN PROGRESS — persistence foundation:** `backend/src/db/repositories/applicationDataRetentionLedgerRepository.ts` creates monthly claims and per-Conversation outcomes and now reconciles duplicate outcome inserts by readback. Monthly claim duplicates still return no existing `runId`; atomic state transitions, leases, ownership, heartbeat, and safe stale-claim recovery are not implemented.
- **IN PROGRESS — locking foundation:** `backend/src/db/repositories/retentionLockRepository.ts` defines transaction-scoped Conversation advisory locking. Source call sites currently include `ConversationService`, `AdminLeadService`, `AdminFollowUpService`, and `AdminNoteService`. This is not proof every relevant writer is protected; a complete write-path audit and compatible lock-order analysis remain required.
- State-machine duplicate equivalence still covers only fields received by the validator. The ledger now has a separate persisted-field contract; do not equate persisted `reason` with state-machine `reasonCode`.
- The inventory now covers the inspected Prisma relation graph; automatic detection of future schema relations and live database consistency remain unverified.
- The read-only report and dry-run cleanup use the explicit inventory above and separately count incomplete inventories. Their latest focused test results are user-reported below, not rerun during this handoff.
- Outcome rows have restrictive Conversation foreign keys, so they cannot simply be retained while deleting their referenced Conversation. Do not delete or bypass these rows; any future design must resolve this conflict without weakening the existing restriction.
- Durable audit evidence that survives deletion, automated run orchestration, scheduler integration, reporting delivery, monitoring, and recovery procedures are not implemented or verified.

## Historical verification record

Results below are recorded from prior session reports and repository handoff notes; they were not rerun while creating this tracker.

| Scope | Reported result | Command / evidence and limits |
|---|---|---|
| Latest focused retention unit tests | **47 passed, user-reported** (pipeline 23, report 10, cleanup 8, state machine 6) | Reported by the user; not rerun during the advisory-lock check or this documentation update. These do not verify PostgreSQL contention, scheduling, email delivery, deployment, or deletion. |
| Advisory-lock SQL execution | **PASS, user-reported** | Exact parameterized `$executeRaw` SQL executed in a short transaction against the existing local `whatsapp_agent` database. No application records changed; no schema change or migration. No second-connection contention test was performed. |
| Local database identity | **Confirmed by user report** | Backend read-only identity query reported `whatsapp_agent`, role `n8n`, PostgreSQL port `5432` inside Docker; not rerun here. |
| State-machine tests | **6/6 passed** | `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionStateMachine.test.ts`; the latest reported focused run covers six test groups. |
| Ledger duplicate reconciliation | **8/8 passed** | `cd backend && ./node_modules/.bin/tsx --test --test-name-pattern='retention outcome ledger' test/applicationDataRetentionPipeline.test.ts`; this selected only mocked outcome-ledger tests, not DB-backed tests. |
| Eligibility pipeline tests | **13 passed** | Reported for `backend/test/applicationDataRetentionPipeline.test.ts`; a prior task used `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionPipeline.test.ts`. Historical result, not rerun here. |
| Broader tests | **148 passing tests across 19 files** | Historical result reported in prior conversation. Exact invocation is not preserved in the available evidence. Not proof of current full-suite status. |
| Other historical unit-suite record | **17 files** | `docs/BACKUP_MASTER_PROJECT_STATUS.md` records a prior `npm run test:unit` pass across 17 files. Its count differs from the 19-file/148-test report; the discrepancy is unresolved. |
| Database-backed test suites | **NOT RUN** | The aggregate harness may reset its configured database. The user-reported identity query and one advisory-lock SQL execution are recorded separately above; no database-backed test suite was run or approved. |
| Production/deployment verification | **UNKNOWN** | No live database migration state, active schedule, production cleanup, or retention email delivery has been verified. |

### Stage 1 — historical database-independent validation (2026-10-24)

The following focused test files were executed individually before the Conversation dependency-inventory changes in the latest progress-history entry. Each uses pure logic or mocked Prisma delegates; no database connection, reset utility, integration runner, or cleanup operation was invoked. These historical results do not verify the latest edits; the updated focused test commands remain pending below.

| Command | Result | Coverage/evidence |
|---|---|---|
| `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionStateMachine.test.ts` | **PASS — 6 passed, 0 failed, 0 skipped** | Valid/invalid run and outcome transitions, terminal states, retry limits/boundaries, duplicate versus contradictory outcomes, and malformed states/attempts. |
| `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionPipeline.test.ts` | **PASS — 21 passed, 0 failed, 0 skipped** | Policy and fail-closed eligibility cases, any linked Lead/outcome blockers, dry-run group reporting, and mocked ledger duplicate reconciliation across status, reason, and dependency counts. |
| `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionReport.test.ts` | **PASS — 10 passed, 0 failed, 0 skipped** | Strict 90-day UTC boundary, completed/incomplete Conversation candidates, linked-Lead exclusions, outcome warnings, pagination, and assertion that mutation/raw-query methods are not invoked. |
| `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionCleanup.test.ts` | **PASS — 8 passed, 0 failed, 0 skipped** | Dry-run behavior and zero deletions; `--apply` rejection is tested to occur before Prisma or cleanup is loaded. All report reads use mocked delegates. |
| `git diff --check` | **PASS — no output** | No whitespace errors in the current diff at the time of the check. |

These results verify only the behavior exercised by these database-independent tests. PostgreSQL/Prisma behavior, concurrent duplicate insertion, transaction safety, advisory locks, migration state, and all database-backed tests remain **UNVERIFIED**.

## Phased implementation checklist

Work in dependency order. Earlier phase completion never authorizes deletion.

### Phase A — Policy and safety

- [x] Preserve the confirmed 90-day strict `updatedAt` rule for completed and incomplete Conversations.
- [x] Keep any linked Lead and existing restrictive outcome references as blockers; preserve all CRM history.
- [x] Keep eligibility separate from deletion authorization; current evaluator always denies authorization.
- [x] Inventory the schema's direct Conversation dependencies (Leads and retention outcomes) and Lead descendants (FollowUps, InternalNotes, Activities); fail closed for missing, unknown, malformed, or inconsistent inventory data.
- [ ] Reconcile policy with every report, query, and future executor without changing the agreed policy.

### Phase B — Pure state machine

- [x] Define explicit monthly-run and per-Conversation outcome transitions, retry boundaries, and terminal states.
- [x] Test malformed attempt values, retry limits, representative forbidden transitions, and all terminal-to-active transitions.
- [x] Document validator duplicate equivalence as `status`, `attempt`, and `reasonCode`; do not imply it compares unreceived payload fields.
- [x] Define persisted duplicate equivalence separately from state-machine `reasonCode`: identity `(runId, conversationId)`; semantic fields `status`, nullable `reason`, and all four dependency counts; exclude generated `id` and `createdAt`.
- [ ] Complete a state-machine review against required crash/retry semantics and schema representation.

### Phase C — Persistent workflow and concurrency

- [ ] Specify allowed persisted states, attempt semantics, and terminal/retry behavior for runs and item outcomes.
- [ ] Implement atomic compare-and-set transitions using expected prior status/version/attempt; handle competing workers without lost updates.
- [ ] Define unique month claims and duplicate claim behavior using the existing unique `monthKey`.
- [ ] Add worker lease ownership tokens, lease expiry, heartbeat, stale-owner fencing, crash recovery, bounded retry/backoff, and terminal failure handling.
- [x] Reconcile duplicate `(runId, conversationId)` inserts with conflict-aware `createMany(skipDuplicates)` followed by readback and exact comparison; contradictory or unreconcilable results throw. Mocked unit tests cover every semantic field and read failure.
- [ ] Keep any future operation disabled; do not infer authorization from `REVIEW_ELIGIBLE`.

### Phase D — Dependency inventory and auditability

- [x] Enumerate the actual schema relations selected for Conversation reports: Leads, retention outcomes, and Lead descendants FollowUps, InternalNotes, and Activities. Count every Lead regardless of status or `closedAt`; missing/malformed/inconsistent inventory fails closed.
- [ ] Re-audit dependency coverage whenever the Prisma schema gains a Conversation relation. Processed WhatsApp and outbound-message records are not included as Conversation dependencies because the inspected schema has no relation connecting them to Conversation.
- [ ] Audit all relevant application write paths for compatible Conversation locking, lock scope, transaction boundaries, and consistent lock ordering. Existing helper call sites are partial evidence, not proof of full coverage.
- [ ] Design durable success/blocked/failed/retried audit records that survive Conversation deletion without deleting or bypassing restrictive outcome records.
- [ ] Define revalidation and foreign-key/unexpected-dependency failure behavior. Preserve Leads and all CRM history.

### Phase E — Safe test infrastructure

- [ ] Document and prove a dedicated isolated PostgreSQL test target before any DB-backed test.
- [ ] Review `backend/test/runAll.ts` and reset behavior; require explicit approval before running the harness or integration tests.
- [ ] Add PostgreSQL transaction, concurrent-worker, lock, crash/recovery, uniqueness, and restrictive-FK tests only against the approved isolated target.

### Phase F — Dry-run orchestration and reporting

- [ ] Implement monthly run discovery/orchestration, resumable per-item processing, complete outcome accounting, and recovery while deletion remains disabled.
- [ ] Distinguish processed, review-eligible, blocked, failed, and pending work in durable reports.
- [ ] Implement email delivery after each run, durable delivery state/retries, and notification-failure reporting without blocking or corrupting run recovery.
- [ ] Test dry-run orchestration, duplicate claims, retries, crash recovery, report counts, and email failures without enabling deletion.

### Phase G — Scheduling and operational readiness

- [ ] Prepare the first-of-month 04:00 `Asia/Kolkata` schedule with timezone/DST semantics, downtime catch-up, duplicate-run protection, and no overlapping worker execution.
- [ ] Add monitoring, stale-run and failure alerts, operational runbooks, retention report handling, and safe manual recovery.
- [ ] Verify backups and an isolated restore/recovery drill; confirm deployment/migration readiness and rollback procedures.
- [ ] Obtain explicit approval before installing or activating any schedule or sending operational email.

### Phase H — Deletion authorization gate

- [ ] Keep deletion disabled unless a separate proposal is reviewed and explicitly approved.
- [ ] Require complete dependency proof, compatible writer locks, full revalidation, atomic operation/audit design, isolated PostgreSQL tests, backup/restore readiness, deployment review, and explicit deletion approval.
- [ ] Never delete Leads, FollowUps, notes, activities, CRM history, or restrictive retention-outcome rows as a workaround.

## Current next step

Keep the feature paused and preserve all current work. On resumption, follow the checklist in “Current pause and handoff” above: inspect current Git state and diffs, then map retention-related schema/migration dependencies and ordinary WhatsApp/CRM service call sites before proposing any release-scope change. Do not activate, schedule, run cleanup, or delete data.

## Known risks and unresolved decisions

- The migration file exists in the worktree. A prior local inspection reportedly found it applied in the local database; this was not rechecked for this handoff. Remote client/production migration state is **UNKNOWN**.
- Current schema statuses are free-form strings. Lease ownership, fencing/version fields, run attempt count, heartbeat/lease timestamps, and per-outcome attempt tracking are not established by the inspected schema.
- A user-reported single-transaction check confirms the lock SQL executed; contention behavior and coverage/compatibility across every writer path remain **UNVERIFIED**.
- The outcome-to-Conversation restrictive foreign key blocks deleting a Conversation with a retained outcome row. This is an architectural constraint, not permission to remove the outcome or weaken the FK.
- Database test safety is **UNVERIFIED**; test-runner reset behavior makes the aggregate suite unsafe until isolation is proven.
- Duplicate outcome reconciliation has mocked-unit evidence only; actual PostgreSQL/Prisma `createMany(skipDuplicates)` behavior, transaction isolation, and concurrent insert/readback behavior remain unverified. An unrelated insert error propagates; a skipped insert without a matching `(runId, conversationId)` readback raises `RetentionOutcomeReconciliationError`.
- Production scheduler installation, email provider/configuration, alerting, backups, restore readiness, and deployed migration state are **UNKNOWN**.
- Historical test reports have different file counts (17 and 19); do not treat either as current full-suite evidence.

## Progress history

| Date | Update | Evidence |
|---|---|---|
| 2026-10-24 | Created this retention-specific progress tracker after inspecting the current worktree, retention source/tests, state machine, schema/migration, and existing project/backup handoffs. Recorded pure state-machine test result as historical 6/6, not rerun. | Source paths and prior session test report; no database operations performed. |
| 2026-10-24 | Implemented persisted outcome duplicate reconciliation. Identity is `(runId, conversationId)`; exact semantic equality compares `status`, nullable `reason`, and all four dependency counts. Insert uses Prisma `createMany(skipDuplicates)` then reads and compares the existing row; conflicts and failed reconciliation are errors. | Focused mocked run passed 8/8 tests with `tsx --test --test-name-pattern='retention outcome ledger' test/applicationDataRetentionPipeline.test.ts`. No database operations performed; PostgreSQL behavior remains unverified. |
| 2026-10-24 | Completed Stage 1 database-independent retention validation by running the four focused state-machine, pipeline, report, and cleanup test files individually; all passed. Recorded per-file totals above. | 6/6, 21/21, 10/10, and 8/8 passed respectively; `git diff --check` passed. No database was accessed; PostgreSQL, concurrency, and advisory-lock behavior remain unverified. |
| 2026-10-24 | Wired a fail-closed Conversation dependency inventory into the read-only report and dry-run cleanup. The inventory covers schema relations to Leads and retention outcomes and Lead descendants (FollowUps, InternalNotes, Activities); every linked Lead blocks candidate eligibility regardless of status or `closedAt`. Updated pure pipeline, report, and cleanup tests; results were pending at that point. | Source and test edits only. No tests/builds/commands, database access, migration, Docker operation, or deletion was run. Future schema relations require an explicit inventory update. |
| 2026-10-28 | Product decision paused optional 90-day application-data retention and excluded it from current client scope. Recorded user-reported existing local Compose database identity and successful single-transaction advisory-lock SQL execution; explicitly noted no contention test, no deletion, and no client-release safety conclusion. Updated resume guidance and the current Git snapshot in the project handoff. | Documentation only. User-reported 47 focused tests were not rerun. No tests/builds/database commands/migrations/Docker operations were run for this documentation update; no files were staged or committed. |

**Latest focused test run (user-reported, not rerun here): 47 passed** — pipeline 23, report 10, cleanup 8, state machine 6. These test commands may be rerun only when separately appropriate and authorized; no result should be inferred for a later code state.

- `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionPipeline.test.ts`
- `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionReport.test.ts`
- `cd backend && ./node_modules/.bin/tsx --test test/applicationDataRetentionCleanup.test.ts`
