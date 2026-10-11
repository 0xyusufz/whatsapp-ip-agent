# Docker and deployment

This file separates Compose declarations from the runtime state observed by read-only Docker commands. No Compose or container lifecycle command was run for this handoff.

## Production Compose declaration

`docker-compose.prod.yml` explicitly names the project `whatsapp-ip-agent-prod`. Compose uses interpolation for configuration; `.env.prod.example` is a sample, not proof of which file or values were used at runtime. Secret values were not read or recorded.

| Service | Image/build | Ports/health | Storage/restart |
|---|---|---|---|
| `postgres` | `postgres:16-alpine` | internal 5432; `pg_isready` health check | `postgres_data`; `always` |
| `n8n` | `docker.n8n.io/n8nio/n8n:2.40.7` | no published port in production Compose | `n8n_data`; `always` |
| `evolution-db-init` | `postgres:16-alpine`, `evolution` profile | one-shot database init | `restart: "no"` |
| `evolution-redis` | `redis:7-alpine`, `evolution` profile | Redis ping health check | `evolution_redis_data`; `always` |
| `evolution` | `evoapicloud/evolution-api:v2.3.7`, `evolution` profile | host loopback `127.0.0.1:8080:8080`; `/manager/health` | `always` |
| `evolution-credentials-check` | `alpine:3.20`, `evolution` profile | one-shot required-variable check | `restart: "no"` |
| `backend-migrate` | `backend/Dockerfile` | one-shot `prisma migrate deploy` | `restart: "no"` |
| `backend` | `backend/Dockerfile` | internal 3000; `/ready` health check | `always`; depends on successful `backend-migrate` |
| `frontend` | `frontend/Dockerfile` | internal 3001 | `always`; depends on healthy backend |
| `caddy` | `caddy:2-alpine` | host ports 80 and 443 | `caddy_data`, `caddy_config`; `always` |

Named production volumes are `postgres_data`, `n8n_data`, `evolution_redis_data`, `caddy_data`, and `caddy_config`; services use bridge network `whatsapp_agent_prod_network`.

The local `docker-compose.yml` differs: it defines only PostgreSQL and n8n, maps PostgreSQL to `127.0.0.1:5433` and n8n to `5678`, and uses `postgres_data`, `n8n_data`, and `whatsapp_agent_network`.

`backend/Dockerfile` builds/runs on Node 22 Alpine; `frontend/Dockerfile` is a multi-stage Node 22 Alpine Next.js build and runs as non-root user `nextjs`. Caddy routes `/api/*`, `/health`, and `/webhook/*` to the backend and all other paths to frontend. `handle_path /api/*` strips the API prefix; `handle /webhook/*` preserves webhook paths. `/api/ready` is explicitly hidden.

## Environment variable names

Only names are recorded. `.env.prod.example` includes:

- Core/database: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`, `CORS_ORIGIN`.
- Admin: `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, `JWT_SECRET`, `ADMIN_SESSION_TTL_SECONDS`.
- n8n: `N8N_ENCRYPTION_KEY`, `N8N_WEBHOOK_SECRET`, `N8N_WEBHOOK_URL_EXTERNAL`.
- AI: `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`.
- Meta: `WHATSAPP_PROVIDER`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `META_APP_SECRET`, `WHATSAPP_GRAPH_API_VERSION`, `WHATSAPP_REPLY_UNSUPPORTED`.
- Evolution: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`, `EVOLUTION_WEBHOOK_SECRET`, `EVOLUTION_DATABASE_CONNECTION_URI`, `EVOLUTION_SERVER_URL`, `EVOLUTION_AUTHENTICATION_API_KEY`, `EVOLUTION_DATABASE_CLIENT_NAME`, `EVOLUTION_REDIS_PREFIX_KEY`.

Production Compose supplies empty defaults for WhatsApp provider credentials and selects a provider via `WHATSAPP_PROVIDER`; backend source enables the WhatsApp routes/workers only when the selected provider's full configuration is present. The actual environment values and source file are unknown.

## Read-only runtime snapshot

At approximately 2026-10-11 11:17 (+05:30), `docker ps` showed:

| Project container | Observed status |
|---|---|
| production backend | Up, healthy |
| production frontend | Up |
| production Caddy | Up |
| production PostgreSQL | Up, healthy |
| production Evolution API | Up, healthy |
| production Evolution Redis | Up, healthy |

`docker ps -a` additionally showed production n8n **Exited (0), about 3 hours earlier** and production `backend-migrate` **Exited (1), about 15 hours earlier**. The Evolution init/check one-shot containers were exited 0. Their logs and causes were not inspected. This is a point-in-time observation, not proof of application behavior, migration state, or deployment correctness. Other non-project containers were not examined.

The user previously reported manually deploying/testing the page; that remains **USER-REPORTED**. No deployment command was executed for this task. Existing project documentation did not provide a verifiable exact targeted deployment command during this inspection, so the safe deployment command is **UNKNOWN**.

## Operational restrictions

- Do not run `docker compose up`, `down`, `restart`, `build`, `pull`, `prune`, or any service lifecycle command during the active audit.
- A Compose build can include service build dependencies; do not infer that selecting a frontend/backend target isolates all build work.
- Do not run `backend-migrate`, `prisma migrate deploy`, or other migrations without explicit user authorization. `backend-migrate` directly runs `prisma migrate deploy`.
- Do not inspect logs that could reveal secrets or customer records unless the user authorizes a narrowly scoped, redacted inspection.
- Historical n8n stopped status in `PROJECT_HANDOFF.md` is not authoritative; the current snapshot above directly observed n8n exited.
