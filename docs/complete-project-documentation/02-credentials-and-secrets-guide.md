# 2. Credentials and secrets guide

Never put populated credentials in this repository, screenshots, tickets, or
chat. The names below are configuration keys, not values. Use a private
password manager for escrow and root-owned files on the VPS.

## Secret storage setup

**Run on the VPS over a verified SSH session as an administrator with `sudo`.**
This creates a private directory and empty files; it does not generate
credentials.

```bash
sudo install -d -o root -g root -m 0700 /etc/whatsapp-ip-agent
sudo install -o root -g root -m 0600 /dev/null /etc/whatsapp-ip-agent/production.env
sudo install -o root -g root -m 0600 /dev/null /etc/whatsapp-ip-agent/backup.env
sudo install -o root -g root -m 0600 /dev/null /etc/whatsapp-ip-agent/restic-password
sudoedit /etc/whatsapp-ip-agent/production.env
```

`sudoedit` opens a temporary editable copy and installs it with privileges;
never use a command-line argument to pass a secret. After editing, check only
permissions, not file contents:

```bash
sudo stat -c '%a %U:%G %n' /etc/whatsapp-ip-agent /etc/whatsapp-ip-agent/production.env
```

Expected: directory mode `700`, file mode `600`, owner `root:root`. On macOS
the `stat` flags differ; this command is for Ubuntu. If ownership or mode is
wrong, use `sudo chown root:root <path>` and `sudo chmod 0600 <file>` (or
`0700` for the directory). Do not use `cat` or `docker compose config` to
print secret-bearing configuration.

## Inventory

“Recovery” means whether the value is needed to bring the service back after
total VPS loss, not whether it should be copied into a backup. Keep recovery
copies in an independent encrypted escrow. Backup archives do **not** contain
the runtime environment or Restic credentials.

| Credential / setting | Where to obtain or create | Used by / requiredness | Safe storage and recovery |
|---|---|---|---|
| VPS/cloud account login and MFA | AIC Cloud account owner | Purchase, console, rescue access; required for host recovery | Password manager and MFA recovery escrow; not on VPS |
| SSH private key | Generate on the operator's Mac/workstation | Authenticates SSH; required for host access | Keep private key only on trusted workstation/secure escrow; install only its public key on VPS |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Owner chooses role/database and generates a strong password | Compose initializes PostgreSQL. `POSTGRES_DB` is the app DB name; `.env.prod.example` provides placeholders, not approved values | `production.env` mode 0600; recovery escrow. Use the same values for restore |
| `DATABASE_URL` | Build from PostgreSQL role/password/host/database; URL-encode password characters | Prisma backend and one-shot `backend-migrate`; required in production Compose | `production.env`; recovery escrow. On the Compose network host is `postgres`, port 5432. Never paste a URL containing a password into logs |
| `ADMIN_USERNAME` | Owner chooses an administrator name | Backend startup and first-account provisioning | `production.env`; recovery escrow |
| `ADMIN_PASSWORD_HASH` | Create from a long unique admin password using trusted local `bcryptjs` as described below | Backend startup and `provisionAdmin.js`; required | Treat hash as credential material; store in `production.env` and escrow. Keep plaintext password in password manager, not on server |
| `JWT_SECRET` | Generate a random secret, e.g. `openssl rand -hex 32` on a trusted machine | Signs admin sessions; required | `production.env` and escrow. Changing it invalidates existing login tokens |
| `CADDY_IPV4_ADDRESS`, `DOCKER_NETWORK_NAME` | Owner/network operator selects after inspecting routes and Docker IPAM | Caddy static address; backend trusts same IP; required by Compose | Non-secret, but document in recovery records. Must match actual network |
| `CORS_ORIGIN` | Owner chooses exact admin web origin | Backend browser-origin policy; set to the final app origin | `production.env`; recovery notes |
| Meta `WHATSAPP_PHONE_NUMBER_ID` | Meta Developer App / WhatsApp Cloud API phone-number configuration | Backend outbound API; required for Meta provider | `production.env`, Meta owner vault, recovery escrow |
| Meta `WHATSAPP_ACCESS_TOKEN` | Meta business/system-user token flow approved for the WhatsApp asset | Backend sends messages; required for Meta provider | Secret in `production.env` and escrow; plan for rotation/expiry |
| `WHATSAPP_VERIFY_TOKEN` | Owner generates a random verification value and enters the same value in Meta webhook configuration | Backend validates Meta GET webhook challenge | `production.env` and Meta webhook record/escrow |
| `META_APP_SECRET` | Meta app settings | Backend validates `X-Hub-Signature-256` on POST webhook requests | Secret in `production.env` and escrow |
| `WHATSAPP_GRAPH_API_VERSION` | Choose a supported Meta Graph API version; source default is `v22.0` | Backend Meta API calls; optional override | Non-secret setting in `production.env`; review before upgrading |
| `WHATSAPP_PROVIDER` | Intended deployment is `evolution`; Meta is not part of this deployment. The source and example default to `meta`, so set this explicitly | Backend provider selection and backup manifest | `production.env`; record the intended choice in recovery notes. Actual production value is **NOT YET VERIFIED** |
| Evolution `EVOLUTION_AUTHENTICATION_API_KEY` | Owner generates for the Evolution server | Evolution server API authentication; required by its profile credential-check | Secret in `production.env` and escrow |
| Backend `EVOLUTION_API_KEY` | Must match the API key expected by Evolution | Backend outbound requests; required for configured Evolution backend | Secret in `production.env` and escrow |
| `EVOLUTION_INSTANCE` | Created/configured through approved Evolution API operations | Backend sends message to this instance; required for Evolution provider | `production.env`; record instance identity in escrow |
| `EVOLUTION_API_URL` / `EVOLUTION_SERVER_URL` | Internal Compose service URL by default; confirm against chosen topology | Backend client and Evolution server URL | `production.env`; typically internal, not public |
| `EVOLUTION_WEBHOOK_SECRET` | Owner generates; configure the same value in Evolution webhook header and backend | Authenticates Evolution POST to `/webhook/evolution`; required | Secret in `production.env` and escrow |
| `EVOLUTION_DATABASE_CONNECTION_URI` | Construct for Evolution DB using PostgreSQL credentials and URL-encoded password | Evolution service; required by profile check | `production.env`, encrypted escrow; never print |
| `EVOLUTION_DATABASE_CLIENT_NAME`, `EVOLUTION_REDIS_PREFIX_KEY` | Owner chooses; examples are placeholders/defaults | Evolution database client identifier and Redis key prefix | Non-secret config in `production.env` |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL` | Owner chooses Gemini or Groq; key from the chosen provider console | Optional interpretation fallback; source calls Gemini unless provider equals `groq`; missing key disables model calls | `production.env`; provider account vault and recovery escrow if used |
| `APP_REDIS_URL` | Compose service DNS/default in `.env.prod.example` | Backend login rate limit and AI request quota; default `redis://app-redis:6379/1` | Non-secret internal config; restore app Redis volume as needed |
| `N8N_ENCRYPTION_KEY` | Owner generates before enabling n8n | Encrypts n8n stored credentials; required in practice for credential recovery | Keep exact value in `production.env` and independent escrow. Never regenerate during recovery |
| `N8N_WEBHOOK_SECRET` | Owner generates if using authenticated n8n callbacks | Shared backend/n8n integration secret | Secret in `production.env` and escrow if n8n used |
| `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_URL_EXTERNAL` | Set internal lead-notification URL and external webhook URL only if needed | Backend notifier and n8n profile | Non-secret endpoints in `production.env`; verify workflow path |
| `RESTIC_REPOSITORY` | Cloudflare R2 account/bucket; use bucket endpoint and repository prefix | Restic repository identity | Host-only `backup.env` and escrow record |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Create a Cloudflare R2 API token scoped to the backup bucket | Restic S3-compatible access to R2 | Host-only `backup.env`; store token in independent escrow. R2 secret key may be shown only once |
| `AWS_DEFAULT_REGION`, `AWS_ENDPOINT_URL` | R2 endpoint/account information; example region is `auto` | Restic S3 client | Host-only config; recovery notes |
| Restic password file | Generate random password on VPS or trusted workstation | Decrypts the Restic repository; required for every backup/restore | `/etc/whatsapp-ip-agent/restic-password`, root:root 0600, plus independent escrow |
| `RESTORE_HELPER_IMAGE` | Exact Python helper image reference approved through the organization's image-provenance review; the script requires `python:3.12-alpine@sha256:` followed by the approved 64-character digest | `restore-volumes.sh` uses it to inspect and run archive-validation/extraction helpers | Keep the approved reference and provenance record in access-controlled recovery configuration, normally the root-only `backup.env` (root:root, mode 0600), and independent recovery escrow. No digest is approved in this repository; **BLOCKED** |
| `RESTORE_ALPINE_IMAGE` | Exact Alpine helper image reference approved through the organization's image-provenance review; the script requires `alpine:3.24@sha256:` followed by the approved 64-character digest | `restore-volumes.sh` uses it for volume checks and Redis conversion helpers | Same protected recovery configuration and escrow as `RESTORE_HELPER_IMAGE`. No digest is approved in this repository; **BLOCKED** |
| `RESTORE_HELPER_PLATFORM` | Platform approved for the target Docker daemon and helper images through the organization's recovery/image review | `restore-volumes.sh` rejects a platform mismatch | Record the approved platform and evidence in access-controlled recovery configuration and escrow. No platform is approved in this repository; **BLOCKED** |
| CRM subdomain registrar/DNS account | Owner supplies the exact CRM hostname and DNS change owner | CRM DNS and certificate cutover | Password manager/MFA escrow; hostname and provider are **OWNER CONFIRMATION REQUIRED** |
| Company website credentials | Needed only for the later root-domain website implementation | Website source control and deployment | Password manager/MFA escrow; website is **NOT IMPLEMENTED** and is separate from CRM deployment |

The three `RESTORE_*` values are configuration, not credentials, but their
approval and integrity are security-sensitive. The restore script reads them
from `BACKUP_ENV_FILE`, which defaults to
`/etc/whatsapp-ip-agent/backup.env`; retain that file root-owned with mode
`0600`. The approved images must already be available locally on the target
Docker daemon. The script verifies local image identity/platform and does not
pull them. Do not invent digests or platform values, and do not treat the
credential-free `recovery.env.example` as a place for these settings.

The Evolution instruction in `docs/vps-phase10-pending.md` is a **HISTORICAL
pending checklist item**, not evidence of a provider decision or runtime state.
The owner has since specified Evolution only for the intended deployment.
Production must explicitly set `WHATSAPP_PROVIDER=evolution`; the current
production environment has not been inspected.

## Generate secrets without putting them in shell history

Use an approved password manager when possible. For random machine secrets,
`openssl rand -hex 32` produces a 256-bit random value. Run it in a private
terminal, paste directly into `sudoedit`, and do not capture/share terminal
output. Generate different values for JWT, webhook, and n8n encryption keys;
never reuse a password across services.

The Restic password can be generated directly into its protected file on the
VPS without printing the value. Run as a `sudo`-capable VPS operator:

```bash
sudo sh -c 'umask 077; openssl rand -hex 32 > /etc/whatsapp-ip-agent/restic-password'
sudo chown root:root /etc/whatsapp-ip-agent/restic-password
sudo chmod 0600 /etc/whatsapp-ip-agent/restic-password
```

Expected: no output and successful exit. It replaces the target file, so run
only before initializing the repository; changing it later without a
deliberate Restic password-change process can make existing backups
unreadable. Escrow a recovery copy securely.

## Create an administrator bcrypt hash

`backend/package.json` includes `bcryptjs`, and the compiled provisioning
program is `dist/scripts/provisionAdmin.js`. On a trusted workstation in a
clean repository checkout, install locked backend dependencies with
`npm ci` only if they are not already installed. Then run this Bash command
from `backend/`; it prompts without echo, sends the password through standard
input, and prints a bcrypt hash. Protect the terminal and do not save the
output to logs:

```bash
read -rsp 'Admin password: ' admin_password
printf '\n'
printf '%s' "$admin_password" | node -e '
const bcrypt = require("bcryptjs");
let inputText = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => inputText += chunk);
process.stdin.on("end", async () => console.log(await bcrypt.hash(inputText, 12)));
'
unset admin_password
```

Paste the hash into the private `ADMIN_PASSWORD_HASH` field. Do not use
`npx bcryptjs "password"`: passing a real password as a command argument can
expose it in shell history or process listings. Verify the generated hash is
kept private and that the original password is safely stored in the
organization's password manager.

## Required versus optional choices

- Backend startup explicitly requires `ADMIN_USERNAME`,
  `ADMIN_PASSWORD_HASH`, and `JWT_SECRET`; production Compose also requires
  `DATABASE_URL`.
- The intended deployment uses Evolution only. Backend routes/workers are
  enabled only when the Evolution values are present, and the `evolution`
  Compose profile must be selected. Production configuration remains **NOT
  YET VERIFIED**.
- AI is optional. No `AI_API_KEY` means no external model call.
- n8n is disabled and excluded for this deployment; set
  `BACKUP_N8N_ENABLED=false`. It is not necessary to provision n8n credentials
  or enable its profile.
- Do not enable the Evolution profile until its server-side credentials,
  database, volume, and recovery plan are complete.

**References:** `.env.prod.example`, `ops/backup/backup.env.example`,
`backend/src/config/env.ts:34-112`,
`docker-compose.prod.yml:183-208`,
`backend/src/whatsapp/providers/`, `backend/src/ai/aiProvider.ts`,
`backend/src/services/n8nNotifier.ts`, and `ops/backup/restore-volumes.sh`.
