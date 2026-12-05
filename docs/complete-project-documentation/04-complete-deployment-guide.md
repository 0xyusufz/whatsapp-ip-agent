# 4. Complete deployment guide

This procedure describes the repository's production Compose deployment. It
does not prove the target VPS or domains are ready. Complete
[VPS setup](03-vps-purchase-and-setup-guide.md) and
[credentials preparation](02-credentials-and-secrets-guide.md) first.

## Before starting

Do not continue until all of these are decided:

- The exact application release commit is approved and its working tree is
  clean.
- The CRM's dedicated hostname, DNS provider/A record, SSH access, firewall,
  and public IPv4 are verified. The exact CRM hostname remains
  **OWNER CONFIRMATION REQUIRED**.
- The intended WhatsApp provider is Evolution only; set
  `WHATSAPP_PROVIDER=evolution` and use the `evolution` Compose profile. Meta
  is not part of this deployment.
- n8n is disabled and excluded; do not select its profile and set
  `BACKUP_N8N_ENABLED=false`. The AI provider remains an owner decision.
- The external Docker bridge network, subnet, gateway, allocation range, and
  reserved Caddy address are approved and verified on the target VPS. LXC
  Docker/network compatibility is still **NOT YET VERIFIED** on that host.
- Private `production.env` is complete and mode 0600. The independent backup
  configuration is separate.
- A recovery copy of credentials exists outside the VPS.
- The root-domain company website is planned for a later, separate
  implementation and is not a prerequisite for CRM deployment.

## Configure the private environment

Copy the example into the protected VPS location and edit the private file.
Run from the repository root on the VPS as a `sudo`-capable operator:

```bash
sudo install -o root -g root -m 0600 .env.prod.example /etc/whatsapp-ip-agent/production.env
sudoedit /etc/whatsapp-ip-agent/production.env
sudo chmod 0600 /etc/whatsapp-ip-agent/production.env
```

This installs placeholders; it does not make them valid. Replace every
required placeholder and remove or leave conditional values empty only when
the selected configuration allows it. Never paste populated values into a
ticket or use `docker compose config` without quiet mode because rendered
configuration can contain secrets.

Core required values from `docker-compose.prod.yml` include PostgreSQL
settings, `DATABASE_URL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`,
`JWT_SECRET`, `DOCKER_NETWORK_NAME`, and `CADDY_IPV4_ADDRESS`. Set
`CORS_ORIGIN` to the exact final dashboard origin. For the database URI, use
the `postgres` service name and URL-encode password-reserved characters.
Do not add quotes around a Compose env-file value unless the value itself
requires them; validate with Compose's quiet config check below.

**Important:** The `.env.prod.example` includes some optional keys that the
current Compose file does not pass to the backend (for example
`WHATSAPP_REPLY_UNSUPPORTED`). Do not assume setting an example variable
changes production behavior; verify that Compose maps it.

## Create the external Docker network

The external network must already exist before production Compose starts.
Compose declares it as external but does not define its driver or IPAM
(`docker-compose.prod.yml`). Confirm on the target VPS that it is a dedicated
bridge network with an approved, non-overlapping subnet, gateway, and dynamic
allocation range. Reserve the static Caddy address within the subnet and
outside the dynamic range. The network creation command below changes Docker
state; run it on the VPS only after an approved plan supplies every value:

```bash
sudo docker network create --driver bridge \
  --subnet <approved-cidr> \
  --gateway <approved-gateway> \
  --ip-range <approved-dynamic-allocation-cidr> \
  <docker-network-name>
sudo docker network inspect <docker-network-name>
```

Replace each placeholder only with its approved value. Verify the inspected
network's driver, subnet, gateway, dynamic range, and available/reserved
addresses. Confirm `CADDY_IPV4_ADDRESS` is inside the subnet and does not
conflict with the gateway, dynamic allocation range, or another reservation.
There is no app-Redis static IP in committed Compose. If the external network
already exists, inspect it; do not recreate or re-IP it.

## Check Compose interpolation without printing values

From `/opt/whatsapp-ip-agent`, use the exact environment and Compose file:

```bash
cd /opt/whatsapp-ip-agent
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml config --quiet
```

Expected: exit status 0 and no rendered configuration output. This validates
Compose structure/interpolation; it does not prove application credentials,
DNS, network reachability, image availability, database contents, or provider
webhook setup. If this command reports an error, fix the private environment
or approved Compose release; do not dump the full rendered config into logs.

## Start the application

Take and verify an approved backup before first production startup if this is
an existing host. On a new host, this command creates persistent volumes,
builds backend/frontend images, pulls other images, starts services, and runs
the one-shot `backend-migrate` Prisma migration service. It changes database
schema and production state. Run only on the approved release after a
maintenance/recovery plan is in place.

For the intended Evolution-only deployment, use `WHATSAPP_PROVIDER=evolution`
in the private production environment and select the `evolution` profile.
This starts the profile's database initializer, credential check, Evolution
Redis, and Evolution API alongside the core services:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml --profile evolution up -d --build
```

Do not omit `--profile evolution`: without it, the Evolution service is not
selected. Do not select `--profile n8n`; n8n is disabled and excluded for this
deployment. Required production credentials and the Evolution pairing
procedure must be verified before running this state-changing command.

If `backend-migrate` fails, stop and inspect the exit status and sanitized
diagnostics. Do not repeatedly rerun migrations or start an old backend
against a changed schema without an approved rollback plan. `docker compose
down -v` and `docker volume rm` are not troubleshooting steps; they delete
data.

## Check service state

Run from the repository directory on the VPS:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml ps -a
```

Expected: core services running; `backend-migrate` completed successfully;
PostgreSQL, app Redis, backend, Evolution Redis, and Evolution health checks
healthy; and Evolution's one-shot initialization and credential-check
services completed successfully. Frontend and Caddy have no Compose
healthchecks; verify them through HTTP/TLS separately. Use the selected
Evolution profile when listing services:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml --profile evolution ps -a
```

Do not add `--profile n8n`. Without the Evolution profile, Evolution and its
associated services are omitted. Do not publish raw logs: application logs
may contain customer or provider data.

Check backend health through the domain after Caddy is configured:

```bash
curl -fsS https://<crm-hostname>/health
curl -i https://<crm-hostname>/api/ready
```

`/health` should return a small JSON status. The public readiness URL should
return 404 because Caddy intentionally hides `/api/ready`; internal Compose
health checks query backend `/ready`. A failed public readiness request is
not evidence that backend is unhealthy. Check `docker compose ps` for the
internal health status.

Check PostgreSQL and Redis from inside their services without printing
credentials:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml exec -T postgres pg_isready -U <postgres-user> -d <postgres-database>
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml exec -T app-redis redis-cli ping
```

Expected: PostgreSQL reports accepting connections; Redis returns `PONG`.
Replace the non-secret DB placeholders. These are health/readiness probes,
not data-integrity checks.

## Provision the first administrator

The app's first admin is not automatically created by Compose. After the
database migration is healthy and `production.env` contains the owner-approved
username and bcrypt hash, run the compiled script in the backend container:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml exec -T backend node dist/scripts/provisionAdmin.js
```

This writes an admin account to PostgreSQL. Expected output is
`Administrator provisioning completed.` or that provisioning was already
complete. It refuses to overwrite a conflicting account
(`backend/src/scripts/provisionAdmin.ts:15-46`). If it reports a
conflict, stop and follow the account recovery process; do not delete accounts
manually. Keep the password in the organization's password manager.

## Configure WhatsApp

The backend enables the selected webhook only when all four provider values
are non-empty (`backend/src/config/env.ts:74-89`).

### Meta WhatsApp Cloud API (not part of the intended deployment)

Meta Cloud API is supported by application code but is out of scope for this
deployment. Do not configure Meta credentials or use this subsection as the
production setup path; the intended provider is Evolution.

Obtain the phone number ID, access token, and app secret from the approved Meta
business/developer setup. Generate a separate `WHATSAPP_VERIFY_TOKEN` and
configure the same value in Meta's webhook setup. Store the values in
`production.env`; never place them in a webhook URL.

For a separate Meta deployment only, its callback would be:

```text
https://<crm-hostname>/webhook/whatsapp
```

Subscribe the app to the required WhatsApp messages webhook field using
Meta's current official console flow. The backend GET handler answers the
verification challenge; POST requests require Meta's raw-body
`X-Hub-Signature-256` signature. Caddy preserves the `/webhook/whatsapp` path.
Use Meta's official current docs for account-specific business verification
and token lifecycle; those steps are not implemented by this repository.

For a separate Meta deployment, required backend values are
`WHATSAPP_PROVIDER=meta`,
`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`,
`WHATSAPP_VERIFY_TOKEN`, and `META_APP_SECRET`. `WHATSAPP_GRAPH_API_VERSION`
defaults in source to `v22.0`.

### Evolution API

Set `WHATSAPP_PROVIDER=evolution`, enable the `evolution` Compose profile,
and configure the distinct Evolution server key and backend API key as
required by the server/client. Configure `EVOLUTION_DATABASE_CONNECTION_URI`,
`EVOLUTION_INSTANCE`, and one shared `EVOLUTION_WEBHOOK_SECRET`. The Compose
server's webhook target is internal:
`http://backend:3000/webhook/evolution`, with the shared secret header.

Required backend values are `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`,
`EVOLUTION_INSTANCE`, and `EVOLUTION_WEBHOOK_SECRET`. The Compose credential
check also requires `EVOLUTION_AUTHENTICATION_API_KEY`,
`EVOLUTION_DATABASE_CONNECTION_URI`, and `EVOLUTION_WEBHOOK_SECRET`.
Use an internal PostgreSQL URI for the `evolution` database; percent-encode
password characters.

**NOT YET VERIFIED:** Evolution instance pairing and reconnection
instructions depend on the selected Evolution release/account and are not
provided by this repo. Obtain and rehearse the provider-approved procedure
before connecting the production WhatsApp identity.

## Configure AI and optional n8n

- `AI_PROVIDER` may be `gemini` or `groq`; the source default is Gemini.
  Obtain `AI_API_KEY` from the selected provider account. `AI_MODEL` can
  override the source model. With no API key, model calls are skipped; the
  deterministic questionnaire remains the core flow. Do not send customer
  data to an external provider until privacy/contract approval.
- n8n is disabled and excluded in the intended deployment. Do not select its
  profile or set `BACKUP_N8N_ENABLED=true`. If n8n is approved for a future
  deployment, set `N8N_ENCRYPTION_KEY` and keep that exact
  value in escrow, enable the n8n Compose profile, include its DB/data in
  backup (`BACKUP_N8N_ENABLED=true`), and configure `N8N_WEBHOOK_URL` only
  after the workflow endpoint is known. The backend sends `lead.created`
  notifications best-effort; it is not authoritative lead storage.

## Company static website

**NOT IMPLEMENTED:** No company website files, separate web container, or
root-domain route exist here. The current Caddy handler serves the CRM
frontend only for hostnames explicitly listed in `caddy/Caddyfile`; it is not
a wildcard for arbitrary hostnames. The website is planned for a later,
separate implementation and does not block CRM deployment.

Before launching the company website, identify its source/build output and
approve a separate hostname and service/configuration. Implement and review a
dedicated static-site service and root-domain Caddy matcher in a separate
infrastructure change. Verify filesystem/container isolation and that the
company site cannot reach PostgreSQL, Redis, or private app APIs. Do not
invent a website image, path, service name, or routing snippet until the build
artifact and hosting design are known.

## HTTPS and cutover

Once the CRM subdomain is approved and DNS points to the VPS IPv4, update
`caddy/Caddyfile` so the site address uses the CRM hostname. Set
`CORS_ORIGIN` to the exact CRM origin. This is a
tracked configuration change and is **not part of this documentation task**.
Caddy's official automatic HTTPS requirements include correct public DNS,
externally reachable 80/443, and persistent writable Caddy data storage:
<https://caddyserver.com/docs/automatic-https>. The current Compose exposes
80/443 and persists `caddy_data`/`caddy_config`.

After a reviewed Caddy change and deployment, check:

```bash
curl -I http://<crm-hostname>
curl -I https://<crm-hostname>
```

Expected: HTTP redirects to HTTPS and HTTPS presents a valid certificate and
application response. If certificate issuance fails, verify DNS, provider
firewall, Docker port reachability, hostname spelling, and persistent Caddy
storage. Do not disable TLS validation or make the site public with a
misleading certificate.
