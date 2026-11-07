# 10. Recovery credentials checklist

Use this checklist before an incident. Store values only in the approved
password manager/secret escrow; this file is intentionally a blank checklist.
Never write secret values, database URLs, private keys, or recovery tokens
here.

## Access and source recovery

| Item | Required for | Source / recovery location | Escrow owner | Verified date |
|---|---|---|---|---|
| AIC Cloud account, MFA, recovery codes | VPS recreation and console access | Organization password manager / MFA vault |  |  |
| SSH private key or approved replacement process | Secure host access | Authorized operator workstation / key vault |  |  |
| SSH public-key inventory and administrator names | Host access restoration | Access-control record |  |  |
| Approved GitHub repository/release commit | Source recovery | Organization repository and release record |  |  |
| Domain registrar and DNS account, MFA | DNS and certificate cutover | Organization password manager |  |  |
| Company website source/build artifact and deployment owner | Company site restoration | **OWNER CONFIRMATION REQUIRED** |  |  |

## Application configuration secrets

| Item | Needed if | Stored in / recovery source | Escrow verified |
|---|---|---|---|
| `production.env` (root-only copy) | Every app recovery | Encrypted escrow, restored to `/etc/whatsapp-ip-agent/production.env` | [ ] |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Every database recovery | `production.env` and independent vault | [ ] |
| `DATABASE_URL` | Backend/Prisma recovery | `production.env`; verify password URL encoding | [ ] |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, `JWT_SECRET` | Admin service recovery | `production.env` and identity vault | [ ] |
| `DOCKER_NETWORK_NAME`, `CADDY_IPV4_ADDRESS`, `CORS_ORIGIN` | Compose and routing recovery | Non-secret deployment record | [ ] |
| `WHATSAPP_PROVIDER` | Provider selection | `production.env` and owner decision record | [ ] |
| Meta phone-number ID, access token, verify token, app secret | If provider is Meta | Meta business vault and `production.env` | [ ] |
| Evolution authentication key, backend API key, instance, webhook secret, DB URI | If provider is Evolution | Evolution account vault and `production.env` | [ ] |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL` | If AI fallback is enabled | Chosen AI provider vault and `production.env` | [ ] |
| `N8N_ENCRYPTION_KEY`, n8n webhook secret/URL | If n8n is enabled | Exact original key in escrow and `production.env` | [ ] |
| Website/domain-specific secrets, if any | If separate website is implemented | Website owner vault; **not defined in this repo** | [ ] |

## Restic and R2 access

| Item | Needed for | Recovery source | Escrow verified |
|---|---|---|---|
| `backup.env` | Every Restic read/backup | Encrypted escrow; install mode 0600 as `/etc/whatsapp-ip-agent/backup.env` | [ ] |
| `RESTIC_REPOSITORY` and R2 endpoint/account/bucket identifiers | Locate repository | `backup.env` plus non-secret inventory | [ ] |
| `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` | R2 access | Bucket-scoped R2 token vault | [ ] |
| Restic repository password | Decrypt snapshots | `restic-password` plus independent encrypted escrow | [ ] |
| Restic executable provenance/version | Run repository operations | Approved package/source record | [ ] |
| R2 lifecycle/retention policy record | Preserve repository objects | Cloudflare account record | [ ] |

## Named-volume recovery prerequisites

| Item | Status | Notes |
|---|---|---|
| `RESTORE_HELPER_IMAGE` | **BLOCKED** | Obtain the exact `python:3.12-alpine@sha256:<approved-64-character-digest>` reference from the organization's approved image-provenance record; no value is approved here |
| `RESTORE_ALPINE_IMAGE` | **BLOCKED** | Obtain the exact `alpine:3.24@sha256:<approved-64-character-digest>` reference from the organization's approved image-provenance record; no value is approved here |
| `RESTORE_HELPER_PLATFORM` | **BLOCKED** | Obtain the approved target Docker daemon platform from the recovery/image review; do not guess based on operator workstation |
| Protected helper configuration | **BLOCKED** | Set the approved values in root-owned mode-0600 `BACKUP_ENV_FILE` (default `/etc/whatsapp-ip-agent/backup.env`) and retain the approval records in access-controlled recovery escrow |
| Matching helper images available locally | Not verified | `restore-volumes.sh` does not pull images; exact digest-qualified images must already be present on the target Docker daemon and pass the script's image/platform checks |
| Docker volume storage capacity | Per-operation attestation | `CONFIRM_DOCKER_VOLUME_CAPACITY=yes` is an operator attestation, not automated measurement |
| Recovery-only Compose template and env file | Per-operation | Select from `ops/backup/recovery-compose-*.yml` based on selected manifest; env file contains non-secret IDs only |

Do not mark named-volume recovery ready until all blocked approvals exist and
a disposable v3 recovery rehearsal succeeds. A successful isolated recovery
still does **not** make its volumes usable by the production Compose project:
the repository has no verified handoff from recovery-prefixed volumes to
production volumes. Keep production application startup **BLOCKED** until a
safe handoff or production-volume provisioning implementation is reviewed,
tested, and approved.

## Recovery record (non-secret values only)

Record non-secret operational facts in an access-controlled incident record,
not in this public checklist:

- Approved release commit.
- Full Restic snapshot ID and manifest version.
- Provider and n8n inclusion recorded by that manifest.
- Recovery project/operation ID.
- Approved Docker platform and image approval references.
- Operator/approver identities and timestamps.
- Recovery start/end time, validation results, and remaining gaps.
- DNS cutover time and old-host fencing time.

Do not record tokens, passwords, private keys, database URLs with password,
Restic password, R2 secret key, admin password, or n8n encryption key.
