# Project overview

## Purpose and product

The repository implements a WhatsApp-based IP enquiry assistant for GenioBrain IP Solution and an authenticated administrative CRM. The enquiry flow collects answers for Patent, Trademark, Design Registration, Copyright, and Not-sure paths; completed enquiries are persisted as Leads. The exact requirements PDF, `Whats app automation.pdf`, is present at repository root and is referenced by `PROJECT_AUDIT_TRACKER.md` as the questionnaire reference. It was not parsed during this handoff because no local PDF text extractor was available; its contents are therefore **UNVERIFIED here**.

## Implemented capabilities visible in source

- Deterministic, branching questionnaire and answer validation in `backend/src/engine/`.
- Conversation persistence, lead creation, continuation/completion behavior, and AI-assisted option interpretation in `backend/src/services/conversationService.ts`.
- Meta WhatsApp Cloud API and Evolution API provider implementations under `backend/src/whatsapp/providers/`.
- Signed Meta webhook and Evolution webhook handling, durable inbound-message processing, and outbound-message retries.
- Admin login/session management, CRM lead management, follow-ups, notes/activity, stats, and incomplete-conversation views in `backend/src/routes/admin.ts` and `backend/src/services/`.
- Next.js dashboard for Leads, Follow-ups, Incomplete Conversations, settings, and summary pages.
- n8n notification integration. Existing project documentation records the `lead.created` path as best-effort and not authoritative to Lead persistence.
- Docker Compose development and production configurations, with Caddy as production reverse proxy.

Conversation Continuity code and tests are present in the repository, but they are not part of the active detail-page audit and must not be expanded or redesigned as part of it.

## Technology stack

Versions below are declared in manifests or Dockerfiles, not inferred from a live deployment:

| Area | Technology |
|---|---|
| Backend | Node.js 22 Alpine in Docker; TypeScript `^5.4.5`; Fastify `^4.26.2`; Prisma / Prisma Client `^6.19.3` |
| Database | PostgreSQL; production Compose declares `postgres:16-alpine` |
| Frontend | Next.js `16.3.6`; React / React DOM `19.2.8`; TypeScript `^5` |
| Reverse proxy | Caddy `2-alpine` |
| Workflow integration | n8n `2.40.7` |
| Alternate WhatsApp provider | Evolution API `v2.3.7`, Redis `7-alpine`, PostgreSQL |
| AI providers | Gemini and Groq paths are implemented in `backend/src/ai/`; actual configured provider/key are not recorded here |

The backend and frontend each have their own `package.json` and lockfile. No package or lockfile is changed in the current working-tree diff.

## Service responsibilities and external integrations

| Service/module | Responsibility |
|---|---|
| `backend/src/routes/whatsapp.ts` | Provider-specific webhook verification, payload parsing, durable inbound enqueue, and immediate acknowledgement |
| `backend/src/services/whatsappInboundProcessingService.ts` | Claims persisted inbound events, processes conversation updates transactionally, and queues outbound messages |
| `backend/src/services/whatsappDeliveryService.ts` | Claims and sends outbound messages with retry-state handling |
| `backend/src/services/conversationService.ts` | Questionnaire progression, conversation persistence, completed-enquiry/Lead creation, and optional AI fallback |
| `backend/src/services/n8nNotifier.ts` | Best-effort notification after Lead persistence |
| `backend/src/routes/admin.ts` | Protected CRM/admin API |
| `frontend/src/app/dashboard/` | Authenticated dashboard and CRM pages |
| PostgreSQL / Prisma | Conversations, Leads, admin sessions, CRM activity and durable WhatsApp message state |
| Caddy | Routes `/api/*`, `/health`, `/webhook/*` to backend and other requests to frontend |

## Limitations and unknowns

- Production secrets and actual environment values were intentionally not read or recorded.
- The contents of the requirements PDF were not extracted in this environment.
- A source tree or Compose file cannot establish that the deployed workflow or external account configuration is correct.
- Database migration directories were inspected, but the applied production migration state was not queried; it is **UNKNOWN**.
- The read-only container snapshot is transient and must not be treated as a health or deployment guarantee.
- The current detail-response decoder has a reproduced malformed-data exception documented in [the inspection report](SECURITY_AND_REGRESSION_INSPECTION.md).
