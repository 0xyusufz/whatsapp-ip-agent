# Testing and validation

## Test commands defined in manifests

| Area | Script/command | Notes |
|---|---|---|
| Backend build | `cd backend && npm run build` | Runs TypeScript compiler |
| Backend unit tests | `cd backend && npm test` or `cd backend && npm run test:unit` | Runs `test/runUnitTests.ts`; uses the classified unit-test list and does not invoke the database reset utility |
| Backend integration tests | `cd backend && npm run test:integration` | Runs `test/runAll.ts`; requires the authorized isolated test database and invokes `resetTestDatabase.ts` before each integration test file and once more after the suite has begun |
| Backend complete test sequence | `cd backend && npm run test:all` | Runs the unit suite, then the database-backed integration suite |
| Pure decoder unit test | `cd backend && ./node_modules/.bin/tsx --test test/answerDecoder.test.ts` | Does not instantiate Prisma or write a database |
| Frontend production build | `cd frontend && npm run build` | Next.js production build; not a test |
| Frontend lint | `cd frontend && npm run lint -- <path>` | ESLint; no frontend `test` script is defined |
| Frontend TypeScript check | `cd frontend && ./node_modules/.bin/tsc --noEmit` | Type checking |

`backend/test/runAll.ts` reads the test database configuration and requires `NODE_ENV=test`, `TEST_DATABASE_TARGET_ENVIRONMENT=test`, `TEST_DATABASE_AUTHORIZED=true`, and `TEST_DATABASE_RESET_AUTHORIZED=true`. Its reset utility also verifies that the connected database is named `whatsapp_agent_test` before deleting test data. Each reset deletes retention group outcomes before retention runs to satisfy their restrictive foreign keys, then deletes Leads, Conversations, processed inbound messages, and outbound messages. Deleting Leads also cascades to their FollowUps, InternalNotes, and Activities. The runner resets before each integration test file and performs a final reset after the first successful pre-test reset.

Do **not** run `npm run test:integration` or `npm run test:all` until the configured test database is positively proven disposable and isolated from production, and the user authorizes that exact operation. The integration suite and its reset utility are destructive to data in the designated test database; a test name or database name alone is not proof of isolation.

## Evidence from the current audit

| Check | Result | Provenance |
|---|---|---|
| `git diff --check` | Passed; no output | Fresh read-only check during handoff |
| `git diff --cached --check` | Passed; no output | Fresh read-only check during handoff |
| `cd backend && ./node_modules/.bin/tsx --test test/answerDecoder.test.ts` | Passed, 15 tests | Freshly executed during current audit; no DB imported by the test module |
| Synthetic malformed-answer probe | Reproduced `TypeError` for a JSON-like recognized answer with non-callable own `toString` | Fresh in-memory probe; no DB/API interaction |
| Backend build | Passed per implementation validation record | **Previously reported**, not rerun for this read-only task |
| Frontend `tsc --noEmit` | Passed per implementation validation record | **Previously reported**, not rerun for this read-only task |
| Targeted frontend ESLint | Passed per implementation validation record | **Previously reported**; prior notes say broader normal lint reports an existing `react-hooks/set-state-in-effect` issue in `CustomSelect.tsx`, and the changed page lint passed |
| Backend ESLint | Not run | Backend ESLint executable was unavailable in the earlier validation environment |
| Admin API integration test | Not run | Setup mutates database and test-database isolation was not established |
| Browser/manual UI | Not run in this audit | Earlier user report of visual test is **USER-REPORTED** |

Prior implementation notes also recorded no migrations, DB commands, container operations, commits, or pushes during implementation. The current audit independently performed no database or container lifecycle operations.

## Retention pause evidence (2026-10-28)

The optional 90-day monthly application-data retention feature is paused by
product decision and excluded from current client scope. These checks do not
authorize activating, scheduling, or running retention reporting/cleanup, or
deleting data.

| Check | Result | Provenance and limits |
|---|---|---|
| Local database identity | `whatsapp_agent`, role `n8n`, PostgreSQL port `5432` inside Docker | **USER-REPORTED:** a read-only identity query from the backend. Not rerun for this handoff. This identifies the existing local Compose database only; it does not establish client/production database state. |
| Prisma advisory-lock SQL | `PASS: advisory-lock SQL executed; result: 1` | **USER-REPORTED:** exact parameterized SQL from `backend/src/db/repositories/retentionLockRepository.ts` executed using Prisma `$executeRaw` inside a short transaction with a unique test-only advisory-lock key, against the existing database. No application records were inserted or deleted; no schema change or migration was performed. The transaction ended and released its transaction-scoped lock. This did **not** test contention from a second connection. |
| Focused retention tests | 47 passed: pipeline 23, report 10, cleanup 8, state machine 6 | **USER-REPORTED historical result:** not rerun during the latest advisory-lock check or this documentation update. These tests do not establish lock contention, scheduling, email delivery, database migration state, deployment, or deletion behavior. |
| Retention migration status | Appeared applied to the local database in an earlier inspection | **USER-REPORTED historical result:** not rechecked here and does not establish remote client/production migration state. |
| This documentation task | No tests, builds, database commands, migrations, or Docker operations run | Fresh for this task. No database state was changed. |

### Retention resume safeguards

- Continue to use only the existing local Docker Compose stack and existing
  `whatsapp_agent` database; do not create another database or change its
  configuration.
- Keep all retention code, migration, tests, and uncommitted changes. Before
  any release-scope decision, inspect the live Git state and trace retention
  schema/migration dependencies plus ordinary WhatsApp/CRM service call sites.
- The single-transaction advisory-lock execution is not a concurrency test.
  Concurrent lock contention, broader operational behavior, and compatibility
  of retention-related changes with a client release remain unverified.
- Keep backup automation work separate from the paused retention feature.

## Safe validation guidance

- Decoder unit tests are suitable for malformed and legacy value regression cases because they exercise the pure decoder.
- Static checks such as `git diff --check`, focused ESLint, `tsc --noEmit`, and backend compilation may be considered only after confirming their outputs do not expose local secrets or trigger unsafe lifecycle actions.
- Do not run `npm run test:integration`, `npm run test:all`, `test/admin.test.ts`, or `resetTestDatabase.ts` until database isolation is proven and the operation is authorized. `npm test` runs the unit suite, not the integration/reset runner.
- Do not run migrations, seed scripts, database cleanup, or destructive integration tests without explicit authorization and a verified isolated database.
- Do not rebuild/restart Docker containers or perform browser testing under the current active inspection restrictions.
- Never describe a check as passing unless it was actually run; keep historical/user-reported validation separate from fresh evidence.
