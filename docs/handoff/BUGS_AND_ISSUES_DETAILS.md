# Bugs and issues register — technical details

This file supports [`BUGS_AND_ISSUES_REGISTER.md`](BUGS_AND_ISSUES_REGISTER.md). It records evidence and safe follow-up, not implementation approval.

## BUG-001 — Malformed recognized answer can throw during detail decoding

- **Category:** Bug / robustness / availability.
- **Severity / confidence:** LOW / 9 of 10 for the reproduced behavior.
- **Status:** CONFIRMED in current source.
- **Evidence label:** CURRENTLY VERIFIED for the source path and synthetic exception; ordinary-flow reachability is UNKNOWN.
- **Last verified:** 2026-10-11 11:28 (+05:30), synthetic in-memory probe; source lines rechecked 2026-10-11 11:28.
- **Location:** `backend/src/engine/answerDecoder.ts:17–22` (`decodeAnswers` stringifies each value); `:71–96` (`stringifyAnswer` and `decodeConversationDisplayAnswers`); called by `backend/src/routes/admin.ts:231–247`.
- **Observation:** A recognized key's JSON-object value can pass `JSON.stringify` in `stringifyAnswer`, then be passed unchanged into `decodeAnswers`, where `String(value)` invokes an own, non-callable `toString` property and throws `TypeError`.
- **Safe synthetic reproduction shape:**

  ```ts
  const storedData = JSON.parse(
    '{"patent_type":{"toString":"not-callable"}}'
  );
  decodeConversationDisplayAnswers(storedData, 'synthetic-id');
  ```

  Expected for robust display handling: no exception and a safe fallback representation. Actual observed in the prior probe: `TypeError`. This uses no database, customer data, or external service.
- **Impact:** The authenticated detail request can fail for malformed stored JSON. Reachability via ordinary questionnaire submission is **UNKNOWN**; normal engine answers are strings, and no production row was inspected.
- **Expected vs actual:** The display decoder should handle malformed/legacy JSON values without failing the full detail request; this value currently causes an exception.
- **New/pre-existing:** The risk is in the current uncommitted decoder addition; no evidence establishes whether malformed objects existed before it.
- **Tests:** `cd backend && ./node_modules/.bin/tsx --test test/answerDecoder.test.ts` passed 15/15 on 2026-10-11 11:28. The existing suite does not cover this malformed recognized value. A separate synthetic probe reproduced the exception.
- **Not run:** Database-backed endpoint test, production data check, or external request.
- **Follow-up:** If authorized, add a pure unit test using the JSON.parse shape and guard non-scalar values before shared `decodeAnswers`, retaining them through a safe fallback. Do not change questionnaire answers or API contract as part of that fix.
- **Related:** `backend/test/answerDecoder.test.ts`; [security inspection](SECURITY_AND_REGRESSION_INSPECTION.md).

## COMP-001 — Detail endpoint retains raw conversation data

- **Category:** API compatibility / privacy / data-scope caveat.
- **Severity / confidence:** Informational / 10 of 10 for source behavior.
- **Status:** CURRENTLY VERIFIED in source.
- **Evidence label:** CURRENTLY VERIFIED.
- **Last verified:** 2026-10-11 11:28 (+05:30).
- **Location:** `backend/src/services/adminLeadService.ts:129–150` selects `data`; `backend/src/routes/admin.ts:239–246` spreads the existing conversation into the response and adds `decodedAnswers`. `frontend/src/app/dashboard/conversations/[id]/page.tsx:41,123–140` uses decoded answers, not `conversation.data`.
- **Observation:** Existing detail response continues to expose raw `data`, potentially including questionnaire answers and `_conversationMeta`. The list endpoint strips data before returning its records; the detail endpoint does not. This predates the current response addition and is preserved for compatibility.
- **Impact:** An authenticated admin API caller receives raw metadata and answer JSON in addition to the display-ready field. The reviewed page does not render raw data. Whether any other API consumer depends on raw `data` is not fully established.
- **Expected vs actual:** The current contract preserves `data` and adds the display field; the UI presents decoded values only. Raw metadata is still present in the endpoint response, so API clients can observe it.
- **Tests:** The modified database-backed test assertion expects `data` and `decodedAnswers` together (`backend/test/admin.test.ts`, test `3b`); it was not run in this audit.
- **Follow-up:** Treat any removal/redaction as a separate API-contract decision; inventory callers and compatibility requirements first. No response change is authorized by this record.
- **Related:** `ARCHITECTURE_AND_DATA_FLOW.md`; `SECURITY_AND_REGRESSION_INSPECTION.md`.

## SEC-001 — Conversation access is admin-wide, not record-owner scoped

- **Category:** Security / authorization scope.
- **Severity / confidence:** Informational / high for the inspected code; product appropriateness depends on tenancy requirements.
- **Status:** CURRENTLY VERIFIED in source.
- **Evidence label:** CURRENTLY VERIFIED.
- **Location:** `backend/src/routes/admin.ts:121–124` applies `verifyRequestOrigin` and `verifyAuthCookie` to the protected admin scope; detail route at `:231–247`. `backend/src/services/adminLeadService.ts:129–150` selects one incomplete conversation by ID and status, without a user/tenant owner condition.
- **Observation:** A valid admin session can request any incomplete conversation ID; the query is not scoped to a customer owner or tenant. No per-customer ownership model was found in the inspected schema/code.
- **Expected vs actual:** The inspected application behaves as an admin-wide CRM, where an authenticated admin can access CRM records; the endpoint does not provide tenant-level record isolation.
- **Impact:** This is not evidence of anonymous or non-admin access. It would be insufficient if product requirements later require multiple tenants or per-record admin restrictions.
- **Tests:** Source tracing only. The modified Admin integration test was not run because test database isolation is unverified; authorization integration coverage was not independently established in this task.
- **Follow-up:** Confirm the intended admin-wide trust boundary. If tenancy is introduced, define ownership and enforce it in the query and authorization tests. No authorization behavior change is proposed here.
- **Safety/dependencies:** Do not inspect production rows or infer tenant data from customer records. Any product change requires explicit scope and authorization.
- **Related:** `SECURITY_AND_REGRESSION_INSPECTION.md`; `backend/src/middleware/auth.ts`.

## TEST-001 — Admin integration suite may reset a configured database

- **Category:** Testing / database safety.
- **Severity / confidence:** High operational risk / high confidence about runner behavior; isolation unknown.
- **Status:** NEEDS VERIFICATION.
- **Evidence label:** CURRENTLY VERIFIED for reset-runner behavior; test database host isolation is UNKNOWN.
- **Last verified:** Runner source inspected 2026-10-11 11:17; current task did not run it.
- **Location:** `backend/test/runAll.ts` invokes `test/resetTestDatabase.ts` before each `*.test.ts`; the reset utility requires database name `whatsapp_agent_test`, connects, checks `current_database()`, then deletes Lead, Conversation, inbound, and outbound message rows.
- **Observation:** The reset script has a database-name guard, but no current test `DATABASE_URL` host or infrastructure isolation was verified. A name-only guard does not prove that the target host is separate from production.
- **Impact:** Running the aggregate runner or Admin integration test without proving database isolation risks destructive writes to whichever database the test process connects to.
- **Expected vs actual:** Tests should only reset an explicitly disposable isolated test database; the script validates a database name but the connected host's isolation has not been established.
- **Tests:** The pure decoder test was run without DB access. The Admin API test and aggregate runner were not run.
- **Follow-up:** Before any DB-backed test, establish the configured test host/database is a disposable isolated instance and confirm the guard behavior without revealing credentials. Obtain explicit authorization. Do not run reset scripts to discover the target.
- **Related:** `TESTING_AND_VALIDATION.md`; `backend/test/resetTestDatabase.ts`; `backend/test/runAll.ts`.

## OPS-001 — Production n8n container observed exited

- **Category:** Deployment / integration operations.
- **Severity / confidence:** Root cause and impact unknown; 10 of 10 for the dated status snapshot.
- **Status:** HISTORICAL observation; current status needs verification.
- **Evidence label:** HISTORICAL; current status UNKNOWN.
- **Last observed:** Read-only `docker ps -a` on 2026-10-11 around 11:38 (+05:30): `whatsapp-ip-agent-prod-n8n-1` was `Exited (0)`, about three hours earlier.
- **Observation:** No logs, restart reason, workflow state, or current delivery behavior was inspected. Exit code 0 alone does not establish whether shutdown was expected or harmful.
- **Impact:** If n8n was intended to be serving its webhook at that time, notifications could not be consumed then. The product decision records these notifications as best-effort; Lead persistence is authoritative.
- **Expected vs actual:** Expected service state is deployment-specific and was not established; actual snapshot showed an exited container.
- **New/pre-existing:** Unknown.
- **Tests:** None against the running n8n instance; no workflow execution or outbound notification was triggered.
- **Follow-up:** Only if operationally needed and authorized, verify intended runtime/service ownership and inspect narrowly scoped redacted status/log evidence. Do not start n8n under this audit.
- **Related:** `DOCKER_AND_DEPLOYMENT.md`; AUD-008 in `PROJECT_AUDIT_TRACKER.md`.

## OPS-002 — Production migration one-shot observed exited nonzero

- **Category:** Deployment / database / migration verification.
- **Severity / confidence:** Unknown / 10 of 10 for the dated status snapshot.
- **Status:** HISTORICAL observation; cause and actual migration state unknown.
- **Evidence label:** HISTORICAL / UNKNOWN.
- **Last observed:** Read-only `docker ps -a` on 2026-10-11 around 11:38 (+05:30): `whatsapp-ip-agent-prod-backend-migrate-1` was `Exited (1)`, about 16 hours earlier.
- **Evidence:** `docker-compose.prod.yml` defines `backend-migrate` to execute `npx prisma migrate deploy --schema src/prisma/schema.prisma`, and backend depends on its successful completion. A later healthy backend container was also visible.
- **Important limitation:** No logs, DB query, migration command, or container action was performed. The exit may relate to a prior run; it does not by itself prove the current app is down or that migrations are missing.
- **Expected vs actual:** Compose expects the migration one-shot to succeed before starting the backend; the historical one-shot exited nonzero, while a backend was later observed healthy. What migrations were applied is unknown.
- **Migration state:** Source currently has ten migration directories, including `20261010170400_add_admin_sessions`. The tracker’s old claim of nine applied production migrations predates that addition. Current production applied migration names/status are **UNKNOWN**.
- **Follow-up:** Verify deployed release and database migration state only with explicit approval and a procedure that cannot mutate production. Never rerun `backend-migrate` or Prisma deployment commands merely to investigate.
- **Related:** `DOCKER_AND_DEPLOYMENT.md`; `backend/src/prisma/migrations/`; `PROJECT_AUDIT_TRACKER.md` AUD-009.

## OPS-003 — Deployed application revision is not identified

- **Category:** Deployment / verification.
- **Severity / confidence:** Unknown.
- **Status:** NEEDS VERIFICATION.
- **Evidence label:** UNKNOWN; deployment success/visual test is REPORTED.
- **Observation:** Container status and Compose service names do not establish which commit or image digest is running. The user reported manually deploying the detail redesign and visual testing, but this remains **REPORTED**, not verified from image labels, deployment records, or source hashes.
- **Impact:** Cannot conclude that the audited uncommitted decoder/UI diff is the code running in production, or that production behavior corresponds to this checkout.
- **Expected vs actual:** A deployment should be traceable to an immutable source revision/image digest; no such mapping was established from the checked evidence.
- **Tests/checks:** No image inspection, deployment record inspection, or live API request was performed.
- **Follow-up:** If required, use an approved non-mutating method to compare deployed immutable image/revision identifiers with the intended revision; do not redeploy or inspect secrets.
- **Related:** `DOCKER_AND_DEPLOYMENT.md`; `CURRENT_STATE_AND_GIT.md`.

## OPS-004 — Backup and recovery operation not verified

- **Category:** Backup/recovery / operations.
- **Severity / confidence:** Unknown; not a confirmed failure.
- **Status:** NEEDS VERIFICATION.
- **Evidence label:** UNKNOWN; AUD-010's open state is HISTORICAL.
- **Evidence:** Scripts exist: `ops/backup/backup.sh`, `restore.sh`, and `verify-restore.sh`; procedures are in `docs/backup-restore.md`. The docs say scheduling/alerting are host responsibilities. `PROJECT_AUDIT_TRACKER.md` records AUD-010 as OPEN/deferred because the actual production host/path is unconfirmed and access was unavailable in that historical checkpoint.
- **Unknowns:** Whether backups run, succeed, are retained, can be decrypted/restored, whether scheduled alerts exist, and actual RPO/RTO. The daily (approximately 24-hour) RPO and four-hour initial RTO are documented targets, not measurements.
- **Expected vs actual:** Recovery objectives should be measured by successful backups and restore drills; available evidence documents scripts/targets but no verified production results.
- **Risks:** The backup script intentionally stops selected services during volume archiving. The scheduled script no longer prunes snapshots, but external R2 lifecycle or manual deletion remains possible and must be checked separately. The backup script is not a read-only check; restore and verification scripts create/mutate temporary or target databases/containers and require explicit authorization.
- **Follow-up:** Confirm the real production host and approved operations window first. Do not initialize Restic, run backup, manually prune, restore, or verify against production without explicit authorization.
- **Related:** `docs/backup-restore.md`; `docs/vps-phase10-pending.md`; `PROJECT_AUDIT_TRACKER.md` AUD-010.

## OPS-005 — n8n notifications are best-effort; checked-in workflow is a placeholder

- **Category:** Integration / operational limitation.
- **Severity / confidence:** Informational / high for source; live behavior unknown.
- **Status:** CURRENTLY VERIFIED in source; deployment needs verification.
- **Evidence label:** CURRENTLY VERIFIED for source and product decision; deployed workflow behavior UNKNOWN.
- **Evidence:** AUD-008 in `PROJECT_AUDIT_TRACKER.md` records the product decision that Lead/CRM persistence is authoritative and `lead.created` notification is not guaranteed. `ConversationService.notifyNewLeads` dispatches asynchronously and does not make notification success transactional. `backend/src/services/n8nNotifier.ts` has a timeout and reports HTTP/network failures. `n8n/workflows/new-lead-notification.json` ends at a `No-Op (Placeholder)` node.
- **Impact:** The checked-in sample workflow does not itself deliver to email/Slack/CRM; best-effort webhook acceptance is not equivalent to a completed downstream action. Whether another deployed/activated workflow supersedes it is **UNKNOWN**.
- **Expected vs actual:** The approved product behavior is best-effort notification; the checked-in workflow is a No-Op placeholder, and deployed downstream delivery has not been verified.
- **Follow-up:** Confirm business expectation and actual workflow activation only if notification delivery is in scope. Do not turn best-effort into a delivery guarantee or add a retry system without product authorization.
- **Related:** `PROJECT_HANDOFF.md` §1/AUD-008; `n8n/workflows/new-lead-notification.json`.

## VERIFY-001 — Browser and responsive detail UI not independently verified

- **Category:** Verification / regression.
- **Severity / confidence:** Unknown.
- **Status:** NEEDS VERIFICATION.
- **Evidence label:** UNKNOWN; historical acceptance is REPORTED.
- **Evidence:** Static JSX/CSS inspection found the new selector scoped to the detail content and values rendered as React text. No browser/responsive/manual test was performed in the security audit. User-reported deployment/UI acceptance exists in prior conversation, but does not establish current image/revision or all viewport behavior.
- **Impact:** Layout, wrapping, keyboard behavior, and viewport-specific usability remain unproven.
- **Expected vs actual:** Expected responsive behavior is implicit in the UI goal; no independent browser verification established actual behavior.
- **Follow-up:** Browser verification requires user authorization because the current task forbids manual UI testing and runtime UI may be production-backed. Do not open the browser or perform UI actions under this record.

## VERIFY-002 — Build, type-check, and lint evidence is historical

- **Category:** Testing / verification.
- **Severity / confidence:** Unknown.
- **Status:** HISTORICAL.
- **Evidence label:** HISTORICAL.
- **Evidence:** Prior implementation notes report backend build, frontend `tsc --noEmit`, and targeted frontend ESLint passing. They were not rerun in the security audit. Backend ESLint was previously unavailable. Prior lint notes report an existing `react-hooks/set-state-in-effect` finding in `CustomSelect.tsx`; this is not part of the seven-file detail diff.
- **Impact:** These historical results do not establish current build/type/lint state or security.
- **Expected vs actual:** Current validation should be freshly run before relying on build/test claims; only prior reported results are available for several checks.
- **Follow-up:** Rerun safe static checks only if authorized/in scope; never run DB-backed scripts as a substitute.
- **Related:** `TESTING_AND_VALIDATION.md`.

## VERIFY-003 — Repository CI workflow evidence absent

- **Category:** Testing / verification.
- **Severity / confidence:** Informational / 10 of 10 for checked repository tree.
- **Status:** CURRENTLY VERIFIED for local checkout.
- **Evidence label:** CURRENTLY VERIFIED for local checkout; external CI configuration UNKNOWN.
- **Evidence:** No `.github/workflows/` files were found; `.github/copilot-instructions.md` exists. External GitHub checks or organization-level CI were not queried.
- **Impact:** The repository snapshot does not provide workflow-based automated validation evidence; this does not prove no external CI exists.
- **Expected vs actual:** Repository-local CI workflows would be visible under `.github/workflows/`; none were found in this checkout.
- **Follow-up:** If CI status matters, inspect authorized GitHub checks or repository settings; do not infer from this checkout.

## VERIFY-004 — Active WhatsApp provider and production configuration unknown

- **Category:** Configuration / deployment verification.
- **Severity / confidence:** Unknown.
- **Status:** NEEDS VERIFICATION.
- **Evidence label:** UNKNOWN; secret values intentionally not read.
- **Evidence:** Variable names and default behavior are defined in `backend/src/config/env.ts`, `.env.prod.example`, and `docker-compose.prod.yml`. Actual environment values were intentionally not read. Compose/source default to Meta selection unless configured, while prior operational docs mention Evolution testing/current provider in historical context.
- **Impact:** Cannot establish active production provider, credentials/config validity, external account status, or whether WhatsApp routes/workers are enabled.
- **Expected vs actual:** The active provider/configuration should be known to validate production behavior; only source defaults and variable names are available.
- **Follow-up:** Only verify through an explicitly approved process that does not reveal or persist secret values. No provider invocation is authorized by this register.

## OPS-006 — AUD-010 production backup/recovery audit remains open

- **Category:** Backup/recovery / verification.
- **Severity / confidence:** Unknown.
- **Status:** NEEDS VERIFICATION / historically OPEN.
- **Evidence label:** HISTORICAL / UNKNOWN.
- **Evidence:** `PROJECT_AUDIT_TRACKER.md` marks AUD-010 OPEN and operationally deferred; `docs/vps-phase10-pending.md` lists pending provisioning, backup, scheduling, restore, monitoring, and measured objectives. These documents may be stale; no current production host was verified.
- **Follow-up:** Confirm actual host/path and owner before any operational verification. Related to OPS-004, but retained as the project-level audit item.

## VERIFY-005 — AUD-014 phone normalization review remains open

- **Category:** Verification / compatibility.
- **Severity / confidence:** Unknown.
- **Status:** NEEDS VERIFICATION / historically OPEN.
- **Evidence label:** HISTORICAL / UNKNOWN.
- **Evidence:** `PROJECT_AUDIT_TRACKER.md` records AUD-014 around lines 204–211: international number formats, country-code handling, malformed numbers, and possible blank mobile values on historical simulator Leads. The simulator route removal did not inspect or modify historical records. No production customer data was inspected.
- **Impact:** Edge-case identity/phone rendering behavior and historical blank values remain unverified; no confirmed defect is asserted.
- **Expected vs actual:** International/malformed/blank number behavior should be understood without silent persisted-data changes; these cases and historical records have not been verified.
- **Follow-up:** Review source-level normalization and tests first. Any historical record inspection requires explicit authorization and strict privacy minimization. Do not silently rewrite stored values.

## DOC-001 — Handoff Git/runtime snapshots can be stale

- **Category:** Documentation / verification.
- **Severity / confidence:** Informational / 10 of 10.
- **Status:** CURRENTLY VERIFIED.
- **Evidence label:** CURRENTLY VERIFIED.
- **Evidence:** `docs/handoff/CURRENT_STATE_AND_GIT.md` and `README.md` describe an 11:17 snapshot with no untracked files. At 11:38, current Git status still had the seven modified application paths but also ten untracked handoff Markdown files. These ten already existed; this investigation did not modify them.
- **Impact:** Historical state inventories can mislead future agents if reused as live truth.
- **Expected vs actual:** Snapshot docs should describe their capture time and must not be treated as current; the older snapshot omitted untracked docs visible in the refreshed state.
- **Follow-up:** Always run fresh read-only Git checks. Update snapshot docs only when explicitly asked; do not overwrite user material.

## HIST-001 — Old Conversation Continuity audit is superseded

- **Category:** Documentation / historical regression risk.
- **Severity / confidence:** Informational / high.
- **Status:** RESOLVED / HISTORICAL.
- **Evidence label:** HISTORICAL; later source/schema evidence CURRENTLY VERIFIED.
- **Evidence:** `CONVERSATION_CONTINUITY_AUDIT.md` is explicitly labeled historical/superseded and dated 2026-09-29. It contains old one-Lead-per-Conversation assumptions and proposed semantics contradicted by later multi-Lead implementation. Current `schema.prisma` has a non-unique Lead conversation index, `LeadRepository.createFromConversation` uses `lead.create`, and current `ConversationService` contains continuity orchestration. The historical proposed behavior is not an active defect list.
- **Impact:** Reusing that document without its warning could prompt a regression to old cardinality assumptions or implement obsolete continuity decisions.
- **Expected vs actual:** Current project behavior uses multiple Leads per Conversation; the 2026-09 audit records an obsolete single-Lead assumption and is explicitly superseded.
- **Follow-up:** Refer to current schema, source, and AUD-007 evidence. Do not implement Conversation Continuity changes from the historical proposal as part of this issue register.

## Prior audit issues closed or not current defects

`PROJECT_AUDIT_TRACKER.md` records AUD-001 through AUD-009 as verified, AUD-011 as fixed, and AUD-012/AUD-013 as verified. Those are historical completion claims in the tracker, not independently revalidated by this register. AUD-010 and AUD-014 remain open as above. Do not reopen completed issues without new evidence; do not interpret historical manual acceptance as current deployment verification.

The following historical items were explicitly examined and are not currently represented as confirmed defects:

- Old Continuity proposal saying a single Lead is upserted per Conversation is superseded by later multi-Lead behavior (HIST-001).
- A prior untracked Continuity test allegedly failed against then-current application in a 2026-09 audit. Its current existence/status was not established here; the dated report must not be presented as a current failing test.
- Historical AUD-001/AUD-009 migration verification predates the current tenth migration; current production migration status remains OPS-002 unknown.
