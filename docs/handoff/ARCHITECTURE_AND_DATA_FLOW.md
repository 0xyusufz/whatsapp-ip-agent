# Architecture and data flow

## Repository layout

```text
backend/src/
  ai/                 Gemini/Groq model providers and fallback guards
  config/             environment parsing and provider configuration
  db/                 Prisma client and repositories
  engine/              questionnaire, answer decoder, progress
  middleware/          request-origin and admin-session checks
  prisma/              PostgreSQL schema and tracked migrations
  routes/              admin, health/readiness, WhatsApp webhooks
  services/            conversation, CRM, auth, notifications, WhatsApp workers
  whatsapp/            payload parsing, signature verification, provider types
frontend/src/
  app/dashboard/       dashboard pages and navigation
  components/          shared select/date controls
  lib/                 API client, filter/date helpers, formatting
  types/               frontend response/domain types
```

The backend is a Fastify TypeScript service (`backend/src/server.ts`, `backend/src/app.ts`). The frontend is a Next.js App Router application. Prisma maps the backend data model to PostgreSQL.

## Admin request/authentication path

1. The frontend calls `fetchApi` in `frontend/src/lib/api.ts`; requests include cookies and disable no-cache only for the session probe. A 401 redirects the browser to `/login`.
2. Caddy forwards `/api/*` to `backend:3000`; its `handle_path` strips `/api` before proxying. `/webhook/*` is proxied separately without stripping the webhook prefix.
3. `backend/src/routes/admin.ts` registers protected routes in a Fastify scope with `verifyRequestOrigin` and `verifyAuthCookie` pre-handlers.
4. `verifyAuthCookie` validates the JWT, requires subject `admin` and a session ID, then checks the corresponding `AdminSession` is live and not revoked.
5. `GET /admin/conversations/:id` calls `AdminLeadService.getIncompleteConversationById`. The service queries one row by ID and `isCompleted: false`; missing/completed records yield a 404.
6. The route returns the selected conversation fields and progress plus the added `decodedAnswers` field.

The system is admin-scoped; the reviewed service does not enforce customer-record ownership. No per-record ownership model was found in the inspected schema. This is consistent with an admin CRM, but should not be mistaken for tenant-level authorization.

## Questionnaire and WhatsApp path

1. The provider adapter parses webhook data into normalized events (`backend/src/whatsapp/providers/`, `payloadParser.ts`).
2. Meta webhook POSTs are verified against the raw request body using the configured app secret; Evolution POSTs use a configured shared webhook secret.
3. Actionable inbound events are durably enqueued through `whatsappInboundMessageRepository`; a worker claims messages, processes them with `ConversationService` inside a transaction, updates message state, and queues outbound messages.
4. `ConversationService` uses `processMessage` and the shared definitions in `backend/src/engine/questions.ts` to advance the current state and persist answers.
5. `QUESTIONNAIRE` is also consumed by `questionnaireProgress.ts` and `answerDecoder.ts`. Progress counts valid saved answers on the resolved branch; an unresolvable flow returns `total: 0`.
6. Completed enquiries create Lead records. n8n notification is downstream and documented as best-effort; the WhatsApp outbound queue is a separate durable path.

## Incomplete Conversation display flow

- List: `GET /admin/conversations` selects incomplete conversations ordered by `updatedAt desc`, applies `updatedAt >= dateFrom` and `< dateTo`, omits raw `data` from its response, and computes progress.
- Detail: `GET /admin/conversations/:id` selects the same conversation's `data` for progress/display and returns it in the existing response, together with `decodedAnswers`.
- Decoder: `decodeConversationDisplayAnswers` reuses `decodeAnswers` and `QUESTIONNAIRE`; excludes `flowType` and `_conversationMeta`, omits empty values, maps recognized question/choice values, retains unknown answers with fallback labels, and suppresses `shared_mobile` only when normalized digits match the displayed external user ID.
- UI: `frontend/src/app/dashboard/conversations/[id]/page.tsx` renders `decodedAnswers` as ordinary React text, not HTML. It does not render raw `data`. The response type keeps `decodedAnswers` optional for compatibility with older responses.

The detail API still returns raw `data` for compatibility. This field predates the redesign; it may contain stored metadata and answers in the authenticated response even though the current detail page does not render it.

## Data model and sensitive-data boundaries

`backend/src/prisma/schema.prisma` defines `AdminSession`, `Conversation`, `Lead`, `FollowUp`, `InternalNote`, `Activity`, `ProcessedWhatsappMessage`, and `WhatsappOutboundMessage`. Conversation answers are stored in the JSON `data` column; Leads have JSON `answers` plus denormalized contact fields. The detail redesign adds a response-only computed value and does not alter the schema or stored rows.

Sensitive operational values are represented by environment-variable names such as `DATABASE_URL`, admin authentication variables, Meta credentials, Evolution credentials, and AI keys. This handoff records names only. It includes no credentials, customer phone numbers, or production records.

## Database/migration boundary

Ten migration directories and `migration_lock.toml` are present under `backend/src/prisma/migrations/`. The `decodedAnswers` API field requires no migration. The actual database migration history and database contents were not inspected in this handoff; they remain **UNKNOWN**. Do not run database-mutating commands to fill that gap.
