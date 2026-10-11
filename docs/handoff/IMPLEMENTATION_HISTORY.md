# Implementation history

This document distinguishes current Git evidence from historical statements in `PROJECT_HANDOFF.md`. The latter was last updated 2026-10-09 and its Git/runtime snapshots are stale.

## Recent verified Git history

The current `git log -25` showed this relevant sequence:

| Commit | Date | Evidence from commit subject |
|---|---|---|
| `db80e21` | 2026-10-11 | Improve incomplete conversations filters and progress |
| `b9e0a6e` | 2026-10-11 | Improve lead details and questionnaire display |
| `b0baf7d` | 2026-10-10 | Harden admin authentication and session handling |
| `fe96f32` | 2026-10-10 | Remove simulator endpoint and lead quick actions |
| `efc7537` | 2026-10-09 | Complete AUD-013 timezone clarity |
| `7bd049e` | 2026-10-09 | Complete AUD-012 CRM operational usability |
| `9db0089` | 2026-10-09 | Reconcile stale project documentation |
| `0ad4a1d` | 2026-10-08 | Complete AUD-008 n8n notification decision |
| `92585a0` | 2026-10-08 | Complete AUD-007 multiple-enquiry regression |
| `1387ece` | 2026-10-08 | Complete AUD-006 incomplete conversation progress |
| `b5730f9` | 2026-10-08 | Add durable WhatsApp inbound processing |

Commit subjects establish that those commits exist; they do not prove production deployment or every behavior.

## Prior feature work confirmed by current source and repository history

- CRM Lead detail and questionnaire answer display work is represented in the `b9e0a6e` commit subject and `frontend/src/app/dashboard/leads/[id]/page.tsx`, `backend/src/engine/answerDecoder.ts`.
- Incomplete Conversations list filters/progress are represented in `db80e21`; current source includes local phone search, progress/channel filters, date range controls, newest-first display, and `incompleteConversationFilters` tests.
- Admin sessions are represented in `b0baf7d` and `AdminSession` in the current Prisma schema.
- Durable inbound/outbound WhatsApp processing is visible in `WhatsappInboundProcessingService`, repositories, schema, and migrations.
- The questionnaire has five main paths (`patent`, `trademark`, `design`, `copyright`, `notsure`) in `backend/src/engine/questions.ts`; progress tests cover the paths and conditional questions.
- The existing project's `PROJECT_HANDOFF.md` documents earlier Meta Cloud API and Evolution provider integrations, and current source contains provider adapters, Meta signature verification, and Evolution webhook handling. The historical Meta integration commit subject recorded there is `889f327 Add Meta WhatsApp Cloud API integration`; this particular old hash was read from documentation, not returned in the current short log.

## Current Incomplete Conversation detail redesign

The implementation is not yet committed. Current unstaged diff:

| File | Current change |
|---|---|
| `backend/src/engine/answerDecoder.ts` | Accepts `unknown` values and adds `decodeConversationDisplayAnswers`; preserves unknown/legacy answers, filters metadata/empty values, maps configured labels, and suppresses matching shared mobile |
| `backend/src/routes/admin.ts` | Adds `decodedAnswers` to the existing authenticated detail response |
| `backend/test/answerDecoder.test.ts` | Adds decoder cases for service paths, options, metadata, empty values, matching phone, unknown keys, and missing flow |
| `backend/test/admin.test.ts` | Adds expected `decodedAnswers` in an existing database-backed endpoint assertion |
| `frontend/src/app/dashboard/conversations/[id]/page.tsx` | Adds summary and readable Q&A layout, progress-unavailable state, and preserves current route/back/loading behavior |
| `frontend/src/app/globals.css` | Adds scoped detail-content grid spacing |
| `frontend/src/types/index.ts` | Adds optional decoded-answer response type |

No schema, migration, dependency, environment, Docker, Caddy, n8n, questionnaire definition, or unrelated feature file appears in the current diff.

## User-reported milestones

- The user reported that the detail redesign was manually deployed in Docker and visually tested successfully. This is **USER-REPORTED**, not independently established here.
- No current task authorized code fixes, deployment, or commits. All seven detail-redesign changes remain local and uncommitted.
