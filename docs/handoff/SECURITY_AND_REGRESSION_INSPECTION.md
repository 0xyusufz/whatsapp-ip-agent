# Security and regression inspection

**Snapshot:** 2026-10-11 11:17 (+05:30). This records the read-only inspection report already delivered in the preceding conversation plus a fresh pure decoder test run. It is not a guarantee of zero vulnerabilities or bugs.

## User intent, operationalized

Inspect only the current backend/frontend detail-redesign diff and its dependencies. Confirm the seven-file scope, admin authentication, API response compatibility, data exposure, all questionnaire flows, metadata/empty-value handling, `shared_mobile` comparison, unknown/legacy answer handling, JSON/prototype edge cases, safe React rendering, progress-unavailable behavior, navigation/loading/error/empty states, scoped CSS, and absence of schema, infrastructure, database, or customer-data changes. Do not fix findings, deploy, alter state, or run destructive tests without separate user approval.

## Current verdict

**Pass with caveats.** No critical, high, or medium finding was identified in static review. One low-severity malformed-input robustness issue was reproduced with a synthetic value. No source changes were made in response.

### Finding

| Severity | File / function | Evidence | Minimal remedy if separately authorized |
|---|---|---|---|
| LOW | `backend/src/engine/answerDecoder.ts`, `stringifyAnswer` and `decodeConversationDisplayAnswers` (approximately lines 71–96) | A synthetic JSON-shaped recognized answer with a non-callable own `toString` property passes `stringifyAnswer` via `JSON.stringify`, then reaches `decodeAnswers`, where `String(value)` throws `TypeError`. A local in-memory probe reproduced the exception without database access. Normal questionnaire values are expected to be strings; exploitability through ordinary flow is unconfirmed. | Prevent non-scalar malformed values from entering shared `decodeAnswers`; retain them via a safe fallback representation, with focused regression tests. Do not change until authorized. |

**Compatibility/data caveat:** `GET /admin/conversations/:id` already returned raw conversation `data`; the redesign retains it and adds `decodedAnswers`. The UI renders only decoded answers, but an authorized API caller still receives the pre-existing raw JSON, potentially including `_conversationMeta`. This is not newly introduced by this diff, but it means the API response itself is not metadata-free.

## Structured checklist

| Item | Scope | Evidence to inspect | Risk | Status | Findings |
|---|---|---|---|---|---|
| Diff boundary and Git state | Seven expected paths | `git status`, all staged/unstaged diffs | Unrelated core changes | PASS | Seven expected files only; no staged or untracked paths; diff check clean |
| Route registration/auth | Admin endpoint | `backend/src/routes/admin.ts`, `middleware/auth.ts`, `app.ts` | Unauthorized access | PASS | Protected scope uses origin and server-session auth hooks; admin subject and active session required |
| Record scoping | Detail service/query | `backend/src/services/adminLeadService.ts` | ID manipulation / unintended records | PASS | One incomplete row selected by ID; no join or multi-record lookup; no per-customer ownership model exists in inspected schema |
| Response compatibility | Endpoint/type | Route response, `frontend/src/types/index.ts`, consumers | Caller regression / overexposure | PASS WITH CAVEAT | Existing fields retained; optional `decodedAnswers` added. Existing raw `data` remains in response |
| Decoder service paths and labels | Decoder/questions | `answerDecoder.ts`, `questions.ts`, decoder tests | Incorrect labels/options | PASS | Reuses `QUESTIONNAIRE`; unit coverage samples all five service paths and conditional shared answers |
| Metadata/empty filtering | Decoder | Decoder implementation/tests | Internal metadata or blank answers shown | PASS | `flowType`, `_conversationMeta`, nullish and whitespace-only values omitted |
| Phone duplicate handling | Decoder | Normalized-digit comparison/tests | Different contact answer discarded | PASS | Suppression requires non-empty matching normalized digits; nonmatching answer retained |
| Unknown/legacy/prototype keys | Decoder | Fallback, own-property check, tests | Data loss/prototype confusion | PASS | Unknown keys retained; own-property lookup; test covers `constructor` and `__proto__` |
| Malformed JSON-like values | Decoder | `stringifyAnswer`, shared `decodeAnswers`; synthetic probe | Request exception/availability | FAIL (LOW) | Reproduced TypeError for non-callable own `toString` on a recognized key |
| Frontend rendering | Detail page/API client | JSX rendering, `fetchApi` | XSS or accidental raw data display | PASS | Decoded answers rendered as ordinary text; raw `data` is not rendered by this page; no unsafe HTML was introduced |
| Missing/invalid progress and empty data | Page/type | Detail page and type | Misleading progress or crash | PASS | Nonfinite/nonpositive total produces “Progress unavailable”; missing `decodedAnswers` defaults to empty; empty message present |
| Navigation/loading/error | Detail UI | Detail page, shared API client | Workflow regression | PASS | Back link retains date-range navigation; loading, 404/error states, and 401 redirect path remain |
| CSS scope/responsiveness | Global stylesheet | `globals.css`, detail page class | Other-page styling impact | PASS (scope only) | New selector is page-specific; responsive behavior was not browser-tested |
| Database/schema/migrations | Prisma/infrastructure | Diff paths, schema/migrations | Writes, migration requirement | PASS (static) | No schema/migration diff; computed response field requires no persistence; no DB command run |
| Containers/external services | Compose/runtime | Config diff and read-only `docker ps` | Operational side effects | PASS (no action); runtime caveat | No config changes or lifecycle action; n8n exited 0 and backend-migrate exited 1 in snapshot, causes unknown |
| Logging/sensitive values | Diff/source | Changed paths and route/decoder | PII/secret leakage | PASS (static) | No new logging or error strings include decoded answers; no secrets/customer records inspected |

## Inspection order for continuation

1. Re-check actual Git state and full diff. Current snapshot is seven changes but can become stale.
2. Inspect the exact modified decoder, route, service query, auth hooks, and tests.
3. Resolve/confirm the malformed JSON-shaped answer finding with synthetic unit tests only if the user authorizes code changes.
4. Inspect frontend response types, API client, detail page, shared styles, and every `IncompleteConversation` consumer.
5. Reassess Compose/runtime only with read-only, redacted evidence; do not inspect customer records or logs.
6. Run only checks proven not to mutate databases, files, containers, or external services.

## Evidence limits

- Admin integration tests were not run because `backend/test/runAll.ts` resets a database before each test file and isolation from production was not established.
- No production database query, customer record, secret, WhatsApp request, or external record mutation was performed.
- No manual browser test or fresh frontend/backend build was run during the read-only audit. Earlier implementation checks are recorded separately with provenance in `TESTING_AND_VALIDATION.md`.
- Runtime status was read once; it can change.
