# Testing and validation

## Test commands defined in manifests

| Area | Script/command | Notes |
|---|---|---|
| Backend build | `cd backend && npm run build` | Runs TypeScript compiler |
| Backend aggregate tests | `cd backend && npm test` | Runs `test/runAll.ts`; that runner invokes `resetTestDatabase.ts` before every `*.test.ts` file |
| Pure decoder unit test | `cd backend && ./node_modules/.bin/tsx --test test/answerDecoder.test.ts` | Does not instantiate Prisma or write a database |
| Frontend production build | `cd frontend && npm run build` | Next.js production build; not a test |
| Frontend lint | `cd frontend && npm run lint -- <path>` | ESLint; no frontend `test` script is defined |
| Frontend TypeScript check | `cd frontend && ./node_modules/.bin/tsc --noEmit` | Type checking |

The test-runner implementation is in `backend/test/runAll.ts`. Do **not** run the aggregate backend suite or Admin API integration tests until the configured test DB is positively proven isolated from production and the user authorizes it. The Admin suite uses Prisma and before-each database cleanup; a test name is not proof of safety.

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

## Safe validation guidance

- Decoder unit tests are suitable for malformed and legacy value regression cases because they exercise the pure decoder.
- Static checks such as `git diff --check`, focused ESLint, `tsc --noEmit`, and backend compilation may be considered only after confirming their outputs do not expose local secrets or trigger unsafe lifecycle actions.
- Do not run `npm test`, `test/admin.test.ts`, `resetTestDatabase.ts`, migrations, seed scripts, database cleanup, or destructive integration tests until database isolation is proven.
- Do not rebuild/restart Docker containers or perform browser testing under the current active inspection restrictions.
- Never describe a check as passing unless it was actually run; keep historical/user-reported validation separate from fresh evidence.
