# 1. Project architecture

## What this project does

**VERIFIED:** WhatsApp IP Agent receives WhatsApp enquiry messages, follows a
branching questionnaire, stores conversations and completed leads, and
provides a browser-based CRM for authorized administrators. The backend is
Fastify/TypeScript with Prisma; PostgreSQL stores application records. The
Next.js frontend serves the admin UI. See `backend/src/engine/`,
`backend/src/services/conversationService.ts`, `backend/src/routes/admin.ts`,
and `frontend/src/app/dashboard/`.

The questionnaire engine is application logic. Deployment operators should
not modify it as part of routine VPS setup.

## Production topology

**VERIFIED from `docker-compose.prod.yml:3-266` and `caddy/Caddyfile:1-32`:**

| Service | Role | Network exposure / persistence |
|---|---|---|
| `postgres` | PostgreSQL 16 database | Internal port 5432; named volume `postgres_data`; health check uses `pg_isready` |
| `app-redis` | Login rate-limit and AI quota Redis | Internal port 6379; AOF enabled; named volume `app_redis_data` |
| `backend-migrate` | One-shot Prisma `migrate deploy` | Runs before backend; applies database migrations |
| `backend` | Fastify API, webhook handlers, workers | Internal port 3000; readiness endpoint `/ready` |
| `frontend` | Next.js dashboard | Internal port 3001; server-side backend URL is `http://backend:3000` |
| `caddy` | TLS reverse proxy | Host ports 80 and 443; volumes `caddy_data` and `caddy_config` |
| `n8n` | Optional workflow automation | `n8n` Compose profile; volume `n8n_data`; no published production port |
| `evolution` | Optional Evolution WhatsApp API | `evolution` profile; host loopback mapping `127.0.0.1:8080:8080` |
| `evolution-redis` | Evolution cache | `evolution` profile; volume `evolution_redis_data` |
| `evolution-db-init` | Creates the Evolution database | One-shot service in the `evolution` profile |
| `evolution-credentials-check` | Fails if required Evolution server credentials are missing | One-shot service in the `evolution` profile |

PostgreSQL and application Redis are not published to host ports in production
Compose. Do not expose them publicly. The Compose network is external and its
physical name comes from `DOCKER_NETWORK_NAME`. Caddy has a required reserved
address from `CADDY_IPV4_ADDRESS`; Compose passes that same value to the backend
as `TRUSTED_PROXY_IP`.

### Compose profiles

- Without a profile, n8n and Evolution profile services are not selected.
- `--profile n8n` selects n8n.
- `--profile evolution` selects Evolution and its database/Redis/check
  services.
- Only enable n8n after owner approval. The backup script requires an explicit
  `BACKUP_N8N_ENABLED=true` or `false`; missing is an error.
- The target WhatsApp provider is undecided. Meta does not need the Evolution
  Compose profile. Evolution does.

The PostgreSQL image's `postgres/init.sh` is bind-mounted by production
Compose. It creates the n8n database on initial PostgreSQL data-directory
initialization. Evolution database creation is handled by
`evolution-db-init` when the Evolution profile runs.

## Request flow

1. Caddy sends `/api/*` to the backend using `handle_path`, which strips the
   `/api` prefix. It sends `/health` and `/webhook/*` to the backend without
   stripping the webhook path. `/api/ready` returns 404 at Caddy.
2. All other hostnames/paths currently go to `frontend:3001`.
3. The backend exposes `/health` and `/ready`. `/ready` checks that expected
   Prisma migration directories are present in `_prisma_migrations`.
4. If the selected WhatsApp provider has all required backend values, the
   backend registers that provider's webhook and starts inbound/outbound
   workers. Inbound webhook events are stored in PostgreSQL before a success
   acknowledgement; workers process the durable queue.
5. Completed enquiries become leads. Optional n8n notification is downstream
   of lead persistence and is not the database source of truth.

References: `caddy/Caddyfile:1-32`, `backend/src/app.ts:15-56`,
`backend/src/routes/health.ts:6-41`, `backend/src/routes/whatsapp.ts:95-256`,
`backend/src/services/whatsappInboundProcessingService.ts`, and
`backend/src/services/whatsappDeliveryService.ts`.

## Data and persistence

- PostgreSQL contains conversations, leads, CRM follow-ups/notes/activity,
  admin accounts/sessions, and durable WhatsApp message state. The schema is
  `backend/src/prisma/schema.prisma:67-220`; migrations are under
  `backend/src/prisma/migrations/`.
- App Redis uses database index 1 by the Compose default
  `APP_REDIS_URL=redis://app-redis:6379/1`. It is persistent and AOF-enabled.
- Evolution has a separate Redis database/service and PostgreSQL database.
- Caddy state and certificates are persisted in its data/config volumes.
- n8n state is in its PostgreSQL database and `n8n_data`; retain the original
  `N8N_ENCRYPTION_KEY` to decrypt stored credentials.

**UNKNOWN:** The currently applied production migration state, actual deployed
volume names, external network CIDR, and live database contents are not
verified by repository files.

## Company website separation

**NOT IMPLEMENTED:** There is no separate company static-site service,
website source tree, build output, hostname, or Caddy route in this repository.
Today Caddy sends all unmatched traffic to the frontend. The company site
cannot be hosted as a distinct isolated service merely by purchasing this VPS.

**OWNER CONFIRMATION REQUIRED:** Provide the company domain, website source and
build output, DNS provider, and whether the site should use its own hostname.
Before sharing this VPS, implement and review a dedicated website service and
explicit Caddy host routing. Do not mount unknown website files into the app
container or point a new hostname at the catch-all frontend.

## Current working-tree distinction

At the audit snapshot, `HEAD` is `1d04a26`, with no staged paths. Three tracked
files are modified and several unrelated paths are untracked. In particular,
the **uncommitted** `docker-compose.prod.yml` sets `app-redis` to static IP
`172.23.0.8`; checked-in `HEAD` does not. No network CIDR or IP collision check
is established here. Do not deploy from that worktree until an owner reviews
the diff and network plan. The verification-script TCP readiness change is
also uncommitted.
