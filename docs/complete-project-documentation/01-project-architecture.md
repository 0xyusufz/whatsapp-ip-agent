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
- **Intended deployment:** select `WHATSAPP_PROVIDER=evolution` and
  `--profile evolution`; do not select the `n8n` profile. The backup
  configuration must set `BACKUP_N8N_ENABLED=false`. The actual production
  environment and profile state are **NOT YET VERIFIED**.
- Meta is supported by application code but is not part of the intended
  deployment. The backend defaults to Meta when `WHATSAPP_PROVIDER` is unset,
  so the production environment must explicitly select Evolution.

The PostgreSQL image's `postgres/init.sh` is bind-mounted by production
Compose. On initial PostgreSQL data-directory initialization, it creates the
n8n database even when the n8n Compose profile is not selected. The backup
script uses `BACKUP_N8N_ENABLED` to control both an explicit `pg_dump` of the
n8n database and an archive of the `n8n_data` volume: `false` excludes both;
`true` includes both when the required database and volume are available to the backup process.
Database and named-volume restore selection follows the manifest's n8n mode.
The example sets `BACKUP_N8N_ENABLED=false`; the production backup setting
and deployed profile selection are **NOT YET VERIFIED**. Evolution database
creation is handled by `evolution-db-init` when the Evolution profile runs.

## Request flow

1. Caddy sends `/api/*` to the backend using `handle_path`, which strips the
   `/api` prefix. It sends `/health` and `/webhook/*` to the backend without
   stripping the webhook path. `/api/ready` returns 404 at Caddy.
2. Other paths for the Caddy site addresses currently configured in
   `caddy/Caddyfile` (`app.example.com` and `localhost`) go to `frontend:3001`.
   The CRM's production subdomain is not configured yet; the root-domain
   company website is a later, separate implementation.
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
website source tree, build output, or root-domain Caddy route in this
repository. For the placeholder hostnames configured in `caddy/Caddyfile`,
non-API/non-webhook paths are routed to the CRM frontend. This is not a
company-site deployment or a wildcard route for arbitrary hostnames.

The company website is planned for the root domain as a later, separate
implementation. Its source/build output, DNS, isolation design, and Caddy route
are **NOT IMPLEMENTED**. This does not block the CRM's dedicated-subdomain
deployment. Do not point the root domain at the current CRM Caddy configuration
or mount unknown website files into the app container.

## Deployment state boundary

The repository does not establish the live Git working-tree state or VPS
configuration; inspect both before a release. Production Compose requires an
external network and a static Caddy address but declares no network driver or
IPAM. It does not assign app Redis a static IP. The network allocation and
Caddy address must be verified for the target VPS before deployment.
