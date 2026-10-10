# Project Audit Tracker

**Created:** 2026-10-07  
**Repository:** `0xyusufz/whatsapp-ip-agent`  
**Git checkpoint at start of AUD-011 reconciliation:** `0ad4a1debb5f6fccd1823b01ebe3d5cfd0fc05f1` (`main`; clean worktree; 11 commits ahead of the local `origin/main` tracking ref). The tracking ref was not refreshed, so this does not establish live remote state or whether these commits were pushed.
**Purpose:** Track audit findings from identification through implementation and evidence-based verification.

This is a documentation-only remediation tracker. It does not authorize implementation, database changes, deployment, commits, or pushes. The repository is the implementation source; `Whats app automation.pdf` remains the authoritative questionnaire reference. The questionnaire structure and core product behavior are protected.

## Status definitions

Use only these statuses:

| Status | Meaning |
|---|---|
| OPEN | Issue identified; work has not started. |
| IN PROGRESS | Currently being implemented. |
| FIXED | Implementation changed; verification is incomplete. |
| VERIFIED | Tests and/or manual checks provide evidence that the expected behavior works. |
| DEFERRED | Valid issue, intentionally postponed with a reason. |
| WONT FIX | Reviewed and intentionally rejected with a documented reason. |

**Verification rule:** Never mark an issue VERIFIED based only on compilation, an assumed result, a visually correct UI, an HTTP 200, or one happy-path test. Completed issues must record implementation, automated tests, manual verification, evidence, commit, and status. Until work occurs, those fields are marked pending/not applicable rather than inferred.

## Protected product and architecture rules

1. Keep the questionnaire deterministic and aligned with `Whats app automation.pdf`.
2. AI is only a bounded fallback for invalid choice input. It must not control questionnaire state, create Leads directly, modify persistence, bypass validation, control providers, make security decisions, or classify completed-conversation intent.
3. A completed enquiry is closed. Arbitrary text after completion must not restart the questionnaire, create a Lead, modify the completed Lead, or invoke AI.
4. Only `BACK` followed by option `1` starts a new enquiry.
5. The existing completed Lead remains unchanged; a new Lead is created only when the new enquiry is completed.
6. One Conversation may contain multiple Leads/enquiries. Do not reintroduce a unique `Lead.conversationId`.
7. Do not redesign the questionnaire, Meta/Evolution provider architecture, or outbound outbox.
8. Do not change PostgreSQL schema unless a concrete requirement proves it necessary.

## Audit issues

### AUD-001 — Durable inbound WhatsApp processing

- **Priority:** P0
- **Area:** Backend / WhatsApp
- **Status:** VERIFIED
- **Problem:** Webhook requests can receive HTTP 200 before inbound processing is durably recorded. A process failure after acknowledgement can lose a message without prompting provider redelivery.
- **Expected direction:** Verify provider authentication, durably record inbound event/message, acknowledge, then process asynchronously through `ConversationService` and the existing outbound outbox.
- **Requirements:** Preserve provider architecture, deduplication, outbox, and conversation locking; add recovery/retry and failure/recovery tests. Do not redesign questionnaire or AI.
- **Implementation:** Added an additive durable-inbox extension to `ProcessedWhatsappMessage`, persisted actionable Meta/Evolution events before webhook acknowledgement, and added a lease-based worker that atomically commits conversation effects, outbound outbox enqueue, and inbox completion. Retry policy is five total attempts (four retries at 10s, 30s, 1m, and 5m). Migration `20261007233000_add_durable_whatsapp_inbox` was deployed to the production database.
- **Automated tests:** Focused durable-inbox, WhatsApp, Evolution, and application-lifecycle tests passed. The full backend suite was intentionally not run because its harness resets the database; do not claim 212/212 passed. Backend build, Prisma validation, and `git diff --check` passed.
- **Manual verification:** On 2026-10-08, a real WhatsApp text message from an external phone was received through Evolution instance `genio-brain` using its authenticated `MESSAGES_UPSERT` webhook. The backend logged `POST /webhook/evolution`, provider `evolution`, `eventCount` 1, `eventTypes` `["text"]`, and HTTP 200. The bot successfully replied to the sender. No authentication 401 occurred during the controlled test window. Meta live verification remains deferred.
- **Evidence:** Production Prisma verification reports nine migrations and `Database schema is up to date!` after deployment of `20261007233000_add_durable_whatsapp_inbox`. The controlled Evolution test verifies the tested Evolution path only; Meta live verification remains deferred.
- **Implementation commit:** `b5730f9ba778ba2e822d4fdc36e15c2d33e1f160` (`Add durable WhatsApp inbound processing`). This identifies the committed repository implementation; production verification evidence is recorded separately above.

### AUD-002 — Real dashboard status/date-range statistics

- **Priority:** P1
- **Area:** Backend + Frontend
- **Status:** VERIFIED
- **Problem:** Pipeline counts depend on a capped Lead list, and dashboard date-range controls do not change backend metrics.
- **Required:** Provide complete database aggregates for total Leads, Leads by status, Leads by flow type, and date-range-aware metrics. Apply Dashboard date selection across Dashboard sections using the intended date fields, carry it into Leads, Incomplete Conversations, and Follow-ups as a default CRM date context, and preserve page-scoped CRM overrides. Use exactly four clickable KPI cards (Total Leads, Incomplete, Follow-ups Today, Follow-ups Due), clickable Services cards (Patent, Trademark, Design Registration, Copyright, Not Sure), and clickable Leads-by-Status cards. Dashboard-originated links must start with a fresh query containing only the Dashboard range and the intended filter; CRM overrides remain isolated and reset to the Dashboard context. Support This Month, Last 30 Days, Last 7 Days, All Time, and Custom inclusive Asia/Kolkata calendar dates. Follow-ups Today uses Asia/Kolkata day bounds/grouping/display and communicates its effective day filter; Follow-ups Due retains its existing overdue behavior and Dashboard range.
- **Implementation:** Replaced capped `/admin/leads?page=1&limit=100` pipeline calculations with database-level count/groupBy aggregation over matching Leads. Dashboard filtering now covers pipeline/status/service statistics, Leads, Recent Leads, Incomplete Conversations, Needs Attention, and Follow-ups using `Lead.createdAt`, `Conversation.updatedAt`, and `FollowUp.scheduledAt` as appropriate. Added Dashboard date context to CRM navigation while retaining page-scoped override isolation and reset behavior. Redesigned the KPI row to the four specified cards, added five count-bearing clickable Services cards, retained clickable status cards, and removed the redundant “View all leads” header action. Added clean Dashboard-originated URLs that exclude stale CRM filters and overrides. Added the Custom date popover with validation and inclusive Asia/Kolkata bounds; custom Dashboard dates are passed separately as `customDateFrom`/`customDateTo` so they do not become CRM page overrides. Follow-ups Today uses Asia/Kolkata for effective bounds, grouping, urgency labels, and display; Follow-ups Due semantics were preserved.
- **Automated tests:** 14 focused frontend tests passed, covering date-range parsing/serialization and bounds, CRM navigation/context, filter isolation, duplicate-query prevention, presets, and timezone boundary behavior. Backend admin tests include aggregate coverage for more than 100 Leads and date/status filtering; a successful execution result for those database-backed tests is not recorded here.
- **Manual verification:** Browser verification passed for the Custom popover, Cancel, valid and invalid dates, inclusive bounds, KPI/service/status navigation, Incomplete, Follow-ups Today and Due, preset ranges, stale-filter clearing, CRM override isolation, and refresh/browser navigation behavior.
- **Evidence:** Frontend production build passed; `git diff --check` passed; read-only review returned PASS. Dashboard implementation and verification are against the committed local application. Production deployment and current live Dashboard behavior are **not verified**; no deployment evidence is recorded.
- **Commits:** `e8d145410b1cab53e7f3738c9d9ade327e1bdd50` (statistics aggregation), `041756c72763059187fe058c372aec73a1b587fb` (date filtering), `640efe0e3fa4a3486f76c1d97c74fc24226f501b` (CRM date defaults), `dcb7d389e75775065bbae61e7ee22fa0c007e00c` (KPI/service navigation), `683fe2390acacb8c90f5ef11bc96a921cac504a7` (custom date range).
- **Remaining gap:** No production deployment/live verification is evidenced. The backend database-backed aggregate test execution result is also not established by the available verification record.

### AUD-003 — Pipeline status links must filter Leads

- **Priority:** P1
- **Area:** Frontend
- **Status:** VERIFIED
- **Problem:** Links such as `/dashboard/leads?status=NEW` do not initialize the Leads filter.
- **Expected:** Clicking a pipeline status opens Leads with that status selected. Verify direct URL navigation, refresh, pagination, search, and filter changes.
- **Implementation:** Dashboard links support exactly `NEW`, `CONTACTED`, `QUALIFIED`, `IN_PROGRESS`, `ON_HOLD`, `CONVERTED`, `NOT_INTERESTED`, and `CLOSED`, preserving preset and custom Dashboard date context without carrying stale Leads filters (`search`, `flowType`, `city`, `source`, `page`) or CRM page-specific date overrides. Leads initializes status from the URL and includes it in API requests; search and pagination retain it.
- **Automated tests:** Focused `dashboardDateRange` tests passed 18/18; TypeScript passed; targeted ESLint passed; `git diff --check` passed.
- **Manual verification:** Browser verification against the running Docker application passed for all eight status links, status filtering, preset and custom ranges, stale-filter isolation, search, pagination, direct URL navigation, and refresh. Actual application behavior was confirmed correct.
- **Scope/evidence:** Scope audit confirmed the AUD-003 changes are limited to the five intended frontend files; AUD-002 behavior is semantically unchanged, and the separate AUD-004 changes were not touched by AUD-003.
- **Commit:** `5928f5ed854c513fc92c5e598ba5937820801ed6` (`Complete AUD-003 pipeline status filtering`).

### AUD-004 — Follow-up terminal-state protection

- **Priority:** P1
- **Area:** Backend
- **Status:** VERIFIED
- **Problem:** UI controls may hide invalid actions, but the backend must enforce state transitions.
- **Expected:** `PENDING` may transition to `COMPLETED` or `CANCELLED`. `COMPLETED` and `CANCELLED` are terminal unless a future product decision explicitly allows reopening. Reject illegal API transitions and add tests.
- **Implementation:** Enforced terminal-state protection in the service and API. The service conditionally updates only a `PENDING` row and records activity in the same transaction only after a successful transition; missing records preserve `null`/HTTP 404 behavior, and invalid transitions return HTTP 409.
- **Automated tests:** Admin API suite passed 23/23, including direct service rejection, valid transitions, terminal-transition conflicts, missing records, activity assertions, and concurrent complete/cancel requests. The concurrency regression passed with exactly one winner and one transition activity. Backend TypeScript build, Prisma validation, and `git diff --check` passed.
- **Manual verification:** Docker/admin UI verification passed for `PENDING → COMPLETED`, `PENDING → CANCELLED`, both terminal-state protections, and activity/history.
- **Scope/evidence:** Final AUD-004 scope audit passed. Changes are limited to `backend/src/routes/admin.ts`, `backend/src/services/adminFollowUpService.ts`, and `backend/test/admin.test.ts`; no schema or migration change was needed.
- **Commit:** `da7da9069a71f15bc9d007b7871d251d587c485b` (`Complete AUD-004 follow-up terminal protection`).

### AUD-005 — Admin Lead query validation

- **Priority:** P1
- **Area:** Backend
- **Status:** VERIFIED
- **Validate:** `status`, `city`, `source`, `dateFrom`, `dateTo`, `search`, `flowType`, `sortBy`, `sortOrder`, `page`, and `limit`. Malformed values should return HTTP 400, not unexpected Prisma/server errors.
- **Implementation:** Added API-boundary validation for supported filters, scalar values, dates, sort options, and positive integer pagination; rejected duplicate values and invalid date ranges before service/Prisma access. Preserved omitted defaults and existing date filtering semantics. Added defensive service-level validation for direct calls. No schema or migration changes.
- **Automated tests:** Focused Admin API suite passed 26/26. Backend build/TypeScript and Prisma validation passed.
- **Runtime verification:** Production Docker rebuild passed. Live `/api/admin/leads` verification passed: valid queries returned HTTP 200; malformed/invalid queries returned HTTP 400; no unexpected HTTP 500 responses occurred; omitted pagination remained page 1 / limit 20.
- **Evidence/scope:** `git diff --check` passed. Changes are limited to `backend/src/routes/admin.ts`, `backend/src/services/adminLeadService.ts`, `backend/test/admin.test.ts`, and this tracker plus `PROJECT_HANDOFF.md` documentation. No schema or migration files changed.
- **Commit:** `588c06ef25207f7225b0e2b66b9b996f759d710b` (`Complete AUD-005 admin lead query validation`).

### AUD-006 — Accurate incomplete-conversation progress

- **Priority:** P1
- **Area:** Backend + Frontend
- **Status:** VERIFIED
- **Problem:** Generic answer-key counting can include internal/derived fields, and the incomplete-conversation list lacks a progress contract.
- **Preferred response:** Questionnaire-aware progress, for example `{ "progress": { "answered": 4, "total": 8, "percentage": 50 } }`.
- **Requirements:** Do not expose unnecessary raw questionnaire answers in the list. Test all five questionnaire paths.
- **Implementation:** Added shared progress calculation based on the questionnaire definitions and route state. List and detail APIs return `{ answered, total, percentage }`; list responses continue omitting raw questionnaire data. Both frontend surfaces now consume API progress. Phone Call adds `shared_phone_time` only when it is the current active state; stale `shared_comm` data from another path does not affect the total.
- **Automated tests:** Admin API tests passed 27/27. Regression coverage exercises all five paths, pre-selection progress, optional Trademark class, conditional Phone Call, stale `shared_comm`, derived/internal fields, list privacy, and matching detail progress. Backend build and frontend TypeScript check passed.
- **Build/checks:** Frontend production build passed; `git diff --check` passed.
- **Scope:** No schema or migration changes; no questionnaire engine/definition changes; no unrelated files changed.
- **Commit:** `1387ece7a1bf98b9f47e0e53bc5f802c2b2029e2` (`Complete AUD-006 incomplete conversation progress`).

### AUD-007 — Full multiple-enquiry regression test

- **Priority:** P1
- **Area:** Backend / Integration Tests
- **Status:** VERIFIED
- **Required real-flow scenario:** Complete enquiry 1 and confirm Lead 1; send `BACK`, select `1`, start and complete enquiry 2; confirm Lead 2 exists, Lead 1 is unchanged, Lead 2 has enquiry 2 answers, and CRM can retrieve both.
- **Constraint:** Do not rely on manually inserting Lead 2 as the primary proof.
- **Implementation / automated tests:** Committed integration regression `backend/test/admin.test.ts` — `5a. Completing a second enquiry preserves and exposes both Leads in CRM`. It creates both Leads through the simulator questionnaire flow, verifies both belong to one Conversation, asserts Lead 1 is unchanged and Lead 2 has distinct answers, and retrieves both through CRM list/detail APIs. The focused relevant tests, backend build, Prisma validation, and `git diff --check` passed during implementation.
- **Live WhatsApp verification:** Not established by the simulator regression; no live WhatsApp result is claimed for AUD-007.
- **Commit:** `92585a0983c365efee88ddbf93b92b11761922f7` (`Complete AUD-007 multiple-enquiry regression`).

### AUD-008 — Determine n8n notification reliability requirement

- **Priority:** P1/P2 (decision required)
- **Area:** Backend / Product
- **Status:** VERIFIED
- **Decision:** BEST-EFFORT. Successful Lead/CRM persistence is authoritative. The `lead.created` n8n notification is downstream of persistence; its failure does not invalidate Lead creation, and delivery is not guaranteed.
- **Implementation:** Documentation-only decision record. No durable n8n notification outbox or retry system is required under the current product decision. Existing WhatsApp outbound outbox/retry behavior is unrelated and unchanged.
- **Operational visibility:** Current visibility is application success logs and warnings for HTTP failures, timeouts, and network errors. Operational alerting, if desired, is future operational work and does not establish a delivery guarantee. The repository does not establish whether the deployed n8n workflow is active.
- **Automated tests:** Existing `backend/test/n8n.test.ts` covers webhook payload/success, network failure not crashing the backend, a slow HTTP 500 not blocking the customer response, and no notification for incomplete conversations. These tests do not establish durable delivery or retry; no test changes were needed for this decision record.
- **Future change:** If business requirements later make n8n delivery critical, durable delivery/retry must be handled as a separately authorized implementation task.
- **Evidence / scope:** Decision supplied by product owner and recorded here. No production code, workflow, schema, migration, or configuration changes.
- **Commit:** `0ad4a1debb5f6fccd1823b01ebe3d5cfd0fc05f1` (`Complete AUD-008 n8n notification decision`).

### AUD-009 — Production Prisma migration status

- **Priority:** P2
- **Area:** Database / Operations
- **Status:** VERIFIED
- **Implementation:** The production migration state was checked and later updated by deployment of the AUD-001 durable-inbox migration `20261007233000_add_durable_whatsapp_inbox`.
- **Automated tests:** Not applicable to this operational verification.
- **Manual verification:** Ran `npx prisma migrate status --schema=src/prisma/schema.prisma` after the AUD-001 migration deployment.
- **Evidence:** Production has nine migrations; Prisma reported `Database schema is up to date!`
- **Repository implementation commit:** `b5730f9ba778ba2e822d4fdc36e15c2d33e1f160` includes the durable-inbox migration. Production migration deployment and status verification are operational evidence, not a separate Git commit.
- **Database migration required:** **YES — the AUD-001 durable-inbox migration was deployed.**

### AUD-010 — Backup and restore operational verification

- **Priority:** P2
- **Area:** Operations
- **Status:** OPEN
- **Verify:** Backup schedule and success, retention, restore procedure and verification, RPO, and RTO. Do not claim production backup verification until actually performed.
- **Deferral:** Operational execution is deferred because access to the actual production VPS is currently unavailable. The previously inspected machine was not confirmed to be production; missing paths there do not establish that production is absent. Production deployment path and live backup state remain unknown.
- **Repository evidence:** Backup scripts and procedures exist, but no verified evidence establishes a successful production backup/restore, active schedule or pruning, or measured RPO/RTO.
- **Implementation / automated tests / manual verification / evidence / commit:** Pending. Do not initialize Restic, create or overwrite secrets, run backups/pruning/restores, or change status until the actual production environment is identified and the required access and authorization exist.

### AUD-011 — Reconcile stale documentation

- **Priority:** P2
- **Area:** Documentation
- **Status:** FIXED
- **Known documents:** `PROJECT_HANDOFF.md`, `CONVERSATION_CONTINUITY_AUDIT.md`, `CONVERSATION_CONTINUITY_IMPLEMENTATION_PLAN.md`, `docs/vps-phase10-pending.md`.
- **Problem:** Old architecture assumptions may state that `Lead.conversationId` is unique, one Lead exists per Conversation, a second enquiry overwrites/upserts the existing Lead, or multiple historical Leads are unsupported.
- **Expected:** Remove or clearly archive obsolete claims so future coding agents receive accurate architecture instructions.
- **Implementation:** Corrected the current handoff and tracker, marked the continuity audit/plan as historical and superseded without rewriting their historical findings, and clarified that the Phase 10 pending checklist does not establish production absence.
- **Verification:** Reconciled claims against the current Prisma schema, Lead repository, ConversationService, committed AUD-007 simulator integration regression, and Git history. Documentation diff review and `git diff --check` passed.
- **Commit:** `9db0089f328d3497284137fed9e52c81634cb318` (`Reconcile stale project documentation`).

### AUD-012 — CRM operational usability improvements

- **Priority:** P2
- **Area:** Backend + Frontend
- **Status:** VERIFIED
- **Recommended scope:** Help answer “What needs my attention today?” with useful dashboard counts/date ranges; Lead-list name, organisation, service, status, created date, last activity, and next follow-up; and Lead-detail contact, enquiry type, answers, status, notes, activity, follow-ups, other enquiries, and next action.
- **Constraint:** Do not add unnecessary complexity.
- **Implementation:** The paginated Lead API returns latest CRM Activity and earliest pending follow-up timestamps through two batched aggregates; list columns show these values or explicit empty states. Lead detail surfaces the next pending reminder and links to the existing follow-up scheduler with that Lead preselected. Follow-up scheduling resolves the requested Lead from the first page or fetches it directly when it is outside the first 100; ordinary navigation retains its prior default. No schema, migration, questionnaire, provider, or outbound behavior changed. Dashboard date calculations, filters, and cards were not changed; the explanatory paragraph was subsequently removed at the user's request.
- **Automated tests:** `cd backend && npm test` passed: 227 passed, 0 failed, 0 skipped, exit code 0. The sequential full suite includes the Admin API regressions for latest CRM Activity, missing activity/follow-up, earliest pending follow-up, completed/cancelled exclusion, and filtered pagination. Dashboard date-range tests passed 19/19, including Lead-specific and unscoped follow-up selection.
- **Build and validation:** Backend production build (`cd backend && npm run build`) passed. Prisma validation (`cd backend && npx prisma validate --schema src/prisma/schema.prisma`) passed. Frontend production build (`cd frontend && npm run build`) passed, including compilation, TypeScript, static page generation, and optimization; Next.js emitted a non-fatal warning that it ignored `/Users/mdyusuffatah/package-lock.json` because it is outside the repository. `git diff --check` passed. Targeted ESLint passed for changed frontend files except the follow-up page; its two findings (`Date.now()` during render and synchronous state update through the existing loading effect) were verified in the starting revision.
- **Manual browser verification:** PASS, based on the user's confirmation that AUD-012 was manually verified in the browser. This is manual acceptance evidence, not an automated browser test.
- **Files:** `backend/src/services/adminLeadService.ts`, `backend/test/admin.test.ts`, `frontend/src/app/dashboard/follow-ups/page.tsx`, `frontend/src/app/dashboard/leads/[id]/page.tsx`, `frontend/src/app/dashboard/leads/page.tsx`, `frontend/src/lib/dashboardDateRange.test.ts`, `frontend/src/lib/dashboardDateRange.ts`, `frontend/src/types/index.ts`, `PROJECT_AUDIT_TRACKER.md`, and `PROJECT_HANDOFF.md`.
- **Commit / push:** Implemented changes are committed as `efc753713cc353b8ee6005681700a13217bb14b0` (`Complete AUD-013 timezone clarity`). Live remote tracking state and push status are UNKNOWN; no deployment is evidenced.

### AUD-013 — Follow-up timezone clarity

- **Priority:** P2
- **Area:** Frontend + Backend
- **Status:** VERIFIED
- **Business timezone:** `Asia/Kolkata` / `+05:30`.
- **Verify:** Stored timestamps, displayed dates, scheduling, overdue calculation, and date filters. Consider showing the timezone during scheduling.
- **Implementation:** Follow-up scheduling now treats picker values as `Asia/Kolkata` wall-clock time and converts them explicitly to UTC instants. The picker calendar and display use IST independent of the browser timezone; cards and Lead detail label follow-up times as IST. Unchanged rescheduling preserves the original timestamp exactly, and invalid calendar/time values are rejected without normalization. Existing instant-based overdue/upcoming logic and Kolkata business-day bounds remain unchanged; no schema, migration, or API contract changed.
- **Automated tests:** Frontend date/time and dashboard date-range tests passed 24/24 under both `TZ=America/Los_Angeles` and `TZ=UTC`. Focused Admin API tests passed 29/29 after the existing guarded reset utility verified the dedicated `whatsapp_agent_test` database; rescheduling assertions cover both the response instant and persisted instant. Backend production build passed. Frontend production build passed; Next.js emitted a non-fatal warning about an ignored parent-directory `package-lock.json`. `git diff --check` passed.
- **Manual verification:** PASS. The user manually tested the updated Docker-based UI and confirmed that it works correctly. This is user-confirmed manual verification; no automated browser test is claimed.
- **Files:** `backend/test/admin.test.ts`, `frontend/src/app/dashboard/follow-ups/page.tsx`, `frontend/src/app/dashboard/leads/[id]/page.tsx`, `frontend/src/app/globals.css`, `frontend/src/components/DateTimePicker.tsx`, `frontend/src/lib/dashboardDateRange.test.ts`, `frontend/src/lib/dashboardDateRange.ts`, `frontend/src/lib/followUpDateTime.test.ts`, and `frontend/src/lib/followUpDateTime.ts`.
- **Database / schema:** No production database or schema changes. The focused backend run used the guarded test reset against `whatsapp_agent_test`; test records in that disposable test database were reset and recreated by the test.
- **Commit / push / deployment:** AUD-013 is committed as `efc753713cc353b8ee6005681700a13217bb14b0`. Live remote tracking state and push status are UNKNOWN; no deployment is evidenced.

### AUD-014 — WhatsApp phone normalization review

- **Priority:** P2
- **Area:** Frontend + Backend
- **Status:** OPEN
- **Review:** WhatsApp number handling for international-format numbers, country-code handling, malformed numbers, and simulator Leads with blank mobile.
- **Constraint:** Do not silently modify stored numbers without a product decision.
- **Current status:** OPEN. The simulator endpoint has been removed from the current working tree as a separate workstream. Historical simulator-channel records were preserved without inspection or alteration. The blank-mobile review item now concerns possible historical simulator Leads; their stored data has not been inspected, so this audit is not complete.
- **Implementation / automated tests / manual verification / evidence / commit:** No AUD-014 number-handling implementation or tests. The user rejected phone identity provenance, `libphonenumber-js`, Prisma provenance fields/migrations, and provenance-based Quick Actions gating.

### Separate workstream — WhatsApp simulator removal

- **Current state:** Implemented in the uncommitted working tree, not AUD-014. Removed `backend/src/routes/simulator.ts`, its registration in `backend/src/app.ts`, and `backend/test/simulator.test.ts`; removed the CRM Simulator source option and simulator-specific identity display branch. Adapted the AUD-007 regression to call the shared `ConversationService` directly while preserving its assertions.
- **Preserved:** Shared conversation/questionnaire logic, production WhatsApp providers, Admin API `source=simulator` filtering, and historical simulator-channel records. Historical records were not inspected or altered.
- **Verification:** Backend build and backend TypeScript checks passed. Frontend production build passed compilation, TypeScript checks, static page generation, and optimization, with a non-fatal warning that Next.js ignored `/Users/mdyusuffatah/package-lock.json` because it is outside the repository. Targeted frontend ESLint passed for the changed Lead list, shared formatter, and Lead detail; ESLint did not process `globals.css` because no matching configuration was supplied. After regenerating Prisma Client from `backend/src/prisma/schema.prisma`, `cd backend && npx tsx --env-file=.env.test --test test/admin.test.ts` passed 29/29 using the guarded `whatsapp_agent_test` database. Runtime simulator-route verification remains outstanding.

### Separate workstream — Lead-detail Quick Actions removal

- **Current state:** Implemented in the uncommitted working tree, separate from AUD-014. Removed only the Lead detail Quick Actions section (WhatsApp, Email, Call), its unused URL variables, and CSS selectors confirmed exclusive to that section.
- **Preserved:** Lead Status and the separate Email and phone links in Lead contact information. No phone storage or normalization changes.
- **Verification:** Targeted Lead-detail ESLint passed with no errors; ESLint ignored `globals.css` because no matching configuration was supplied. The frontend production build passed compilation, TypeScript checks, static page generation, and optimization; Next.js emitted a non-fatal warning that it ignored `/Users/mdyusuffatah/package-lock.json` because the file is outside the repository. No runtime UI verification was performed.

### Current working-tree state

- Simulator removal and Quick Actions removal remain uncommitted and unstaged. No application change is claimed as committed.
- The combined verification includes `git diff --check`, targeted frontend lint, backend build and TypeScript checks, the successful frontend production build (compilation, TypeScript checks, static page generation, and optimization; with a non-fatal warning about the ignored parent-directory `/Users/mdyusuffatah/package-lock.json`), and the focused Admin API suite passing 29/29 after Prisma Client regeneration from `backend/src/prisma/schema.prisma`. That focused suite used the guarded `whatsapp_agent_test` database; no production data or schema was changed. The full backend suite, runtime simulator-route verification, and manual Quick Actions UI verification were not performed. No Docker operation or deployment occurred.
- AUD-013 is committed at `efc753713cc353b8ee6005681700a13217bb14b0`. Live push status is UNKNOWN.

## Do not add during this audit

- Generic chatbot behavior.
- Completed-state AI intent classification.
- Automatic completed-enquiry restart.
- Growing acknowledgement phrase lists.
- Legal/IP guesses.
- Questionnaire redesign or an unnecessary mobile question.
- New WhatsApp provider architecture.
- CRM architecture redesign.
- Database redesign without evidence.
- Unrelated refactors.
- Settings functionality without defined requirements.

## Database policy

The AUD-001 durable-inbox migration `20261007233000_add_durable_whatsapp_inbox` has been deployed to production. Production has nine migrations and Prisma reports the schema is up to date. This supersedes the earlier eight-migration observation.

Future migrations still require concrete justification. If a future implementation appears to require one, stop and explain: (1) why it is required, (2) the affected table/field, (3) why the existing schema cannot support the requirement, (4) the proposed migration, (5) risk, and (6) the testing plan. Wait for explicit authorization before changing the database.

## Implementation order

1. **Phase A — Reliability:** AUD-001.
2. **Phase B — CRM correctness:** AUD-002, AUD-003, AUD-004, AUD-005, AUD-006.
3. **Phase C — Regression safety:** AUD-007, AUD-008.
4. **Phase D — Operations:** AUD-009 (VERIFIED), AUD-010 (OPEN; operationally deferred pending access to the confirmed production VPS).
5. **Phase E — Documentation:** AUD-011 (documentation reconciliation committed as `9db0089`).
6. **Phase F — UX:** AUD-012 (VERIFIED), AUD-013 (VERIFIED; committed), AUD-014 (OPEN).

## Change log

### 2026-10-07

- Full application audit completed.
- Copilot audit findings cross-checked.
- At tracker creation, production Prisma migration status reported eight migrations and an up-to-date schema. Subsequently, the AUD-001 durable-inbox migration was deployed to production; production now has nine migrations and Prisma reports the schema is up to date.
- The durable-inbox production migration was an authorized database change; no claim is made that no database mutation occurred.
- No application source changed during tracker creation.
- Created `PROJECT_AUDIT_TRACKER.md` as the remediation tracker.

### 2026-10-08 — AUD-001 production migration and Evolution verification

- Kept AUD-001 status at FIXED. Deployed `20261007233000_add_durable_whatsapp_inbox` to production; production has nine migrations and Prisma reports the schema is up to date.
- Focused durable-inbox, WhatsApp, Evolution, and lifecycle tests passed. The full backend suite was intentionally not run because its harness resets the database.
- Backend build, Prisma validation, and `git diff --check` passed.
- Controlled Evolution verification passed for instance `genio-brain`: authenticated `MESSAGES_UPSERT` text delivery was received and the bot replied successfully, with no authentication 401 in that test window. Meta live verification remains deferred.
- AUD-001 commit remains pending.

### 2026-10-08 — AUD-005 Admin Lead query validation

- Marked AUD-005 VERIFIED after the focused Admin API suite passed 26/26, backend build/TypeScript and Prisma validation passed, and the production Docker rebuild passed.
- Live `/api/admin/leads` verification passed: valid queries returned 200, malformed/invalid queries returned 400, there were no unexpected 500 responses, and omitted pagination remained page 1 / limit 20.
- Confirmed no schema or migration changes. AUD-005 implementation and test changes are limited to `backend/src/routes/admin.ts`, `backend/src/services/adminLeadService.ts`, and `backend/test/admin.test.ts`.
- AUD-005 remains uncommitted and unpushed.
