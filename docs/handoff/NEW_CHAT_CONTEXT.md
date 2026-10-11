# New-chat context: WhatsApp IP Agent security inspection

Copy this prompt into a new ChatGPT conversation if this project work moves chats. This document reflects a repository snapshot captured on **2026-10-11 11:17 (+05:30)**; verify all mutable facts before acting.

---

You are continuing a careful, read-only security and regression inspection of the existing `0xyusufz/whatsapp-ip-agent` project. The active concern is an Incomplete Conversation detail redesign. **Do not implement fixes or deploy unless the user separately authorizes that work.**

## First action

The preceding coding agent has already delivered a security/regression inspection report in the original conversation. Review that report and the `docs/handoff/SECURITY_AND_REGRESSION_INSPECTION.md` findings first. Do not blindly restart or duplicate completed inspection. If the original report is not included in this new conversation, ask the user to provide it before continuing. Then verify the live repository rather than trusting this snapshot.

## Project overview and stack

This application is a deterministic WhatsApp IP enquiry assistant plus authenticated admin CRM. The questionnaire has Patent, Trademark, Design Registration, Copyright, and Not-sure flows. Backend: TypeScript, Fastify, Prisma, PostgreSQL, Node 22 Alpine in Docker. Frontend: Next.js 16.3.6 / React 19.2.8. Production Compose includes Caddy, PostgreSQL, backend, frontend, n8n, and optional-profile Evolution API/Redis services. Meta Cloud API and Evolution providers are in `backend/src/whatsapp/`; AI fallback providers are under `backend/src/ai/`.

Important paths:

- `backend/src/routes/admin.ts`, `backend/src/middleware/auth.ts`
- `backend/src/services/adminLeadService.ts`
- `backend/src/engine/answerDecoder.ts`, `questions.ts`, `questionnaireProgress.ts`
- `backend/src/routes/whatsapp.ts`, `backend/src/services/whatsappInboundProcessingService.ts`, `whatsappDeliveryService.ts`
- `backend/src/prisma/schema.prisma` and `backend/src/prisma/migrations/`
- `frontend/src/app/dashboard/conversations/[id]/page.tsx`
- `frontend/src/types/index.ts`, `frontend/src/lib/api.ts`, `frontend/src/app/globals.css`
- `docker-compose.prod.yml`, `backend/Dockerfile`, `frontend/Dockerfile`, `caddy/Caddyfile`

## Git and runtime snapshot (must re-check)

Last verified local repository root: `/Users/mdyusuffatah/Desktop/whatsapp-ip-agent`. Branch `main`; `HEAD` was `db80e21`; `origin/main` was `b0baf7d`; branch count was two ahead / zero behind. Seven modified unstaged paths:

```text
backend/src/engine/answerDecoder.ts
backend/src/routes/admin.ts
backend/test/admin.test.ts
backend/test/answerDecoder.test.ts
frontend/src/app/dashboard/conversations/[id]/page.tsx
frontend/src/app/globals.css
frontend/src/types/index.ts
```

At that snapshot there were no staged or untracked files and `git diff --check` passed. Two local commits (`b9e0a6e`, `db80e21`) must be preserved. Do not assume the current worktree remains the same.

Read-only Docker snapshot: production backend healthy; frontend, Caddy, PostgreSQL, Evolution API and Evolution Redis running; n8n exited 0; one-shot backend-migrate exited 1. Causes were not checked. These transient states are not proof of deployment correctness. The user reported manual deployment and successful visual testing, but that is **USER-REPORTED** only. No secrets, production rows, or logs were inspected.

## Implemented change under inspection

The detail endpoint is inside the protected admin route scope. It queries one `isCompleted: false` conversation by ID and adds `decodedAnswers` while keeping the existing response shape, including raw `data`. The decoder reuses backend questionnaire definitions, filters `flowType`, `_conversationMeta`, and empty values, maps known labels/options, preserves legacy values with fallback labels, and suppresses `shared_mobile` only when normalized digits match the displayed phone. The frontend displays decoded answers as normal React text, with a Lead Details-style summary/Q&A, one current-question display, loading/error/empty behavior, back navigation, and unavailable-progress handling.

## Existing audit finding

The prior audit verdict was **Pass with caveats**. One LOW-severity issue was directly reproduced using a synthetic in-memory value: a recognized answer that is a JSON object with a non-callable own `toString` property passes `stringifyAnswer` using `JSON.stringify`, then throws in shared `decodeAnswers` at `String(value)`. This may make the detail endpoint fail for malformed stored JSON. Ordinary questionnaire answers are expected to be strings, so exploitability through normal inputs is unconfirmed. Do not fix without authorization.

The endpoint still returns pre-existing raw `data`, which can include metadata; the page itself does not render it. This is a compatibility/data-scope caveat, not newly added by this diff. Auth is admin-session scoped, not tenant/record-owner scoped; no ownership model was found.

## Validation provenance

Fresh in the audit: pure decoder test command `cd backend && ./node_modules/.bin/tsx --test test/answerDecoder.test.ts` passed **15/15**; `git diff --check` and cached equivalent passed. A malformed-object probe reproduced the TypeError.

Previously reported by implementation validation, not rerun in the audit: backend build, frontend `tsc --noEmit`, and targeted frontend ESLint passed. Backend ESLint binary was unavailable. Admin API integration tests were not run: `backend/test/runAll.ts` calls `resetTestDatabase.ts` before each file, and production isolation is unverified. No browser/manual test was independently performed.

## Exact active task

Inspect only the current backend/frontend diff and relevant dependencies for:

- scope/unrelated core changes and commit preservation;
- route registration, cookie/session authorization, ID/query scoping;
- response compatibility, raw/decoded data exposure, logs and error handling;
- all five questionnaire flows, configured choice labels, metadata/empty answer filtering, unknown/legacy fallback, phone duplicate normalization, prototype/malformed JSON cases;
- frontend safe text rendering, optional types, unauthorized/error/loading/empty states, progress zero/invalid handling, navigation, CSS scope;
- schema/migrations, DB writes, Docker/config/dependency changes and operational side effects.

Do not claim security merely from type/build/tests. Do not inspect customer rows, secrets, or potentially sensitive logs. Label unknown runtime/database facts **UNKNOWN**.

## Forbidden actions

Do not edit application files, tests, config, Docker, dependencies, lockfiles, or database. Do not run migrations, `prisma db push`, resets, seed/cleanup scripts, or database-writing integration tests. Do not start/stop/restart/rebuild/deploy containers. Do not send WhatsApp or mutating external requests. Do not stage, commit, push, reset, amend, rebase, stash, or discard. Do not implement Conversation Continuity or alter questionnaire behavior.

Report findings with severity, confidence, file/function/verified line, evidence, impact, and minimal remedy. Wait for explicit user authorization before fixing anything.

This prompt is based on a snapshot and can be stale. Re-check actual Git/source state before any action.
