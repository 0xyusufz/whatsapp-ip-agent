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

Named production volumes are `postgres_data`, `n8n_data`, `evolution_redis_data`, `caddy_data`, and `caddy_config`; services attach to the external bridge network alias `whatsapp_agent_prod_network`, whose physical name is configured with `DOCKER_NETWORK_NAME`.

The production Compose network is external. Before starting Compose, the named network in `DOCKER_NETWORK_NAME` must already exist, and its subnet must support the configured `CADDY_IPV4_ADDRESS`. Compose assigns that address to Caddy and passes the same value to the backend as `TRUSTED_PROXY_IP`; do not configure these separately.

On a new VPS, first inspect existing Docker networks and host routes before selecting a subnet or Caddy address:

```sh
docker network ls
docker network inspect <existing-network-name>
for network_id in $(docker network ls -q); do
  docker network inspect "$network_id" \
    --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} gateway={{.Gateway}} {{end}}'
done
ip -4 route
```

Compare candidate subnets against all existing Docker network IPAM ranges, host/VPS routes, and any routed VPN or private network ranges. Reuse an existing network only after confirming its name, subnet, gateway, and available addresses; do not recreate or re-IP it as part of this check. If a new external bridge is needed, choose an unused subnet and gateway only after that review, create the network before Compose, and reserve an unused host address within that subnet for Caddy. Do not use the subnet address, gateway, broadcast address, or any address already allocated/reserved. Set `DOCKER_NETWORK_NAME` to the exact external network name and `CADDY_IPV4_ADDRESS` to that reserved Caddy address in the production environment file.

The local `docker-compose.yml` differs: it defines only PostgreSQL and n8n, maps PostgreSQL to `127.0.0.1:5433` and n8n to `5678`, and uses `postgres_data`, `n8n_data`, and `whatsapp_agent_network`.

`backend/Dockerfile` builds/runs on Node 22 Alpine; `frontend/Dockerfile` is a multi-stage Node 22 Alpine Next.js build and runs as non-root user `nextjs`. Caddy routes `/api/*`, `/health`, and `/webhook/*` to the backend and all other paths to frontend. `handle_path /api/*` strips the API prefix; `handle /webhook/*` preserves webhook paths. `/api/ready` is explicitly hidden.

## Environment variable names

Only names are recorded. `.env.prod.example` includes:

- Deployment networking: `DOCKER_NETWORK_NAME` (existing external network), `CADDY_IPV4_ADDRESS` (reserved Caddy address; also used as backend `TRUSTED_PROXY_IP`).
- Core/database: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`, `CORS_ORIGIN`.
- Admin: `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, `JWT_SECRET`, `ADMIN_SESSION_TTL_SECONDS`.
- n8n: `N8N_ENCRYPTION_KEY`, `N8N_WEBHOOK_SECRET`, `N8N_WEBHOOK_URL_EXTERNAL`.
- AI: `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`.
- Meta: `WHATSAPP_PROVIDER`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `META_APP_SECRET`, `WHATSAPP_GRAPH_API_VERSION`, `WHATSAPP_REPLY_UNSUPPORTED`.
- Evolution: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`, `EVOLUTION_WEBHOOK_SECRET`, `EVOLUTION_DATABASE_CONNECTION_URI`, `EVOLUTION_SERVER_URL`, `EVOLUTION_AUTHENTICATION_API_KEY`, `EVOLUTION_DATABASE_CLIENT_NAME`, `EVOLUTION_REDIS_PREFIX_KEY`.

Production Compose supplies empty defaults for WhatsApp provider credentials and selects a provider via `WHATSAPP_PROVIDER`; backend source enables the WhatsApp routes/workers only when the selected provider's full configuration is present. The actual environment values and source file are unknown.

## Administrator and client accounts

The backend authenticates accounts stored in PostgreSQL. `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH` remain required as inputs to the operator-only initial administrator provisioning command; they are not a login fallback after the account transition. The command reads the existing environment values at runtime, preserves the bcrypt hash as-is, prints no credential values, and refuses conflicting accounts:

```sh
cd backend
npm run provision:admin
```

For the first transition, take and verify a database backup, inspect the live migration state, apply the reviewed additive migration using the approved deployment procedure, run `provision:admin`, and only then start the new backend. The migration invalidates existing ownerless admin sessions rather than assigning them to an account; all administrators and clients must sign in again. Do not assume the live database is at the repository migration head.

The migration has a database transaction and creates a PostgreSQL unique index on `LOWER(username)`. A failed transaction should roll back its schema/data changes. Once committed, application-only rollback is not sufficient: the old backend cannot create account-owned sessions. Any rollback must be planned with a verified backup and a coordinated schema/application recovery; reverting the migration also discards newly created account records and sessions.

## Session expiry and login activity

The backend defaults `ADMIN_SESSION_TTL_SECONDS` to 36,000 seconds (10 hours) and accepts a positive integer runtime override. Expiry is an absolute lifetime: the session and JWT expiry are set at login, and authenticated requests do not extend them. Closing a browser does not notify the backend or end a session. The live production value is environment-specific and must be checked without exposing it.

The Login Activity migration is additive. It records login and terminal lifecycle events (logout, expiry, replacement, account disablement, and password reset), associates them with account/session IDs, and stores the trusted request IP plus parsed browser/version, operating system, and approximate device type on the session. User-Agent data cannot establish a computer's actual hostname or unique physical identity. Raw User-Agent strings, cookies, tokens, and passwords are not stored. IP and device details are identifying data; the existing cleanup process does not automatically delete session or activity history, so this metadata will remain until an explicitly approved retention/deletion policy is implemented. No last-activity timestamp is tracked. Existing sessions receive a login event at their known creation time, but their earlier device details and revocation reason cannot be reconstructed.

Expired sessions are recorded when an expired session is next presented to the backend or when an administrator requests Login Activity; the system has no scheduled expiry-event worker. The recorded expiry time is the configured expiry instant, while revocation is enforced on the detecting request. An active session shown in the page is not evidence of real-time online presence.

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
- Changing `DOCKER_NETWORK_NAME` or `CADDY_IPV4_ADDRESS` affects container network attachment/IP and backend proxy trust. Existing containers must be recreated for updated Compose configuration to take effect; do not run that operation without explicit authorization.
