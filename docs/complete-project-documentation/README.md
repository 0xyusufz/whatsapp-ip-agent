# WhatsApp IP Agent: complete project documentation

This guide set is for an operator who is new to this repository. Read it in
order before preparing a VPS or running production commands.

## Status labels used in these guides

- **VERIFIED** — confirmed in the current repository source/configuration or a
  cited official installation document.
- **USER-PROVIDED** — supplied by the owner; not independently verified.
- **OWNER CONFIRMATION REQUIRED** — a value or decision is still needed.
- **NOT IMPLEMENTED** — the repository has no implementation for this item.
- **BLOCKED** — do not perform the related production operation until the
  stated condition is resolved.
- **HISTORICAL** — a past test or observation, not proof of present readiness.

Repository evidence describes intended software behavior. It does not prove
what is currently deployed, which credentials are active, what DNS resolves,
or whether a database or backup is healthy.

## Read these documents

1. [Project architecture](01-project-architecture.md)
2. [Credentials and secrets](02-credentials-and-secrets-guide.md)
3. [VPS purchase and setup](03-vps-purchase-and-setup-guide.md)
4. [Complete deployment](04-complete-deployment-guide.md)
5. [Backup and Restic setup](05-backup-and-restic-setup-guide.md)
6. [Disaster recovery](06-disaster-recovery-guide.md)
7. [VPS migration](07-vps-migration-guide.md)
8. [Maintenance and troubleshooting](08-maintenance-and-troubleshooting.md)
9. [Final production checklist](09-final-production-checklist.md)
10. [Recovery credentials checklist](10-recovery-credentials-checklist.md)

## Current evidence and decisions

- **VERIFIED:** The checked-out branch is `main` at `1d04a26` (`Harden backup
  and disaster recovery workflows`). No files were staged at the time of this
  documentation task.
- **VERIFIED, UNCOMMITTED:** The working tree has edits in
  `docker-compose.prod.yml`, `ops/backup/verify-restore.sh`, and
  `ops/backup/test-verify-restore-safety.sh`, plus unrelated untracked files.
  The Compose edit assigns `app-redis` the static address `172.23.0.8`; the
  verifier edit uses TCP readiness at `127.0.0.1`. These are not part of the
  checked-in commit and these guides do not certify them for deployment.
- **USER-PROVIDED:** Target host is AIC Cloud Mumbai, Premium 8 GB, 2 vCPU,
  8 GB RAM, 80 GB disk, Ubuntu 24.04 LTS, and a dedicated IPv4.
- **USER-PROVIDED:** Expected monthly price is ₹1,049 for the plan plus ₹99
  for IPv4, or ₹1,148 before taxes. Confirm current price, tax, availability,
  billing terms, and plan details at checkout.
- **OWNER CONFIRMATION REQUIRED:** Company domain, website source/build
  output, DNS provider, WhatsApp provider, AI provider, and whether n8n is
  enabled. The guides explain the repository's supported choices without
  deciding them for the owner.
- **NOT IMPLEMENTED:** The repository contains no company static website
  deployment or separate Caddy route for it. It currently sends unmatched
  traffic to the Next.js frontend (`caddy/Caddyfile`). Website hosting on this
  VPS is **BLOCKED** until the website source, hostname, isolation design, and
  Caddy configuration are approved and implemented.
- **BLOCKED:** Named-volume recovery requires approved digest-pinned helper
  images and an approved Docker daemon platform. The current repository does
  not provide those approved values. See the [recovery guide](06-disaster-recovery-guide.md).
- **HISTORICAL:** Earlier staging and isolated recovery evidence is described
  in `docs/backup-restore.md`; it is not a successful full fresh-VPS recovery.
- **VERIFIED:** The systemd backup timer is a repository template, not proof
  that any VPS timer is installed or enabled. The 24-hour RPO and four-hour
  RTO are goals, not measured guarantees.

## Safety rules

1. Never place secrets in Git, command arguments, screenshots, tickets, or
   chat. Use placeholders in shared material.
2. Keep the old VPS and public traffic fenced during recovery or migration
   until the new instance is verified; avoid two active WhatsApp senders.
3. Take and verify a current backup before application releases or database
   migrations. Do not run a migration simply because a container is unhealthy.
4. Do not run `restic forget` or `restic prune`; the repository's intended
   retention is indefinite, and an external R2 lifecycle rule must not delete
   repository objects.
5. Read each command's warning before running it. `docker compose up` can
   create persistent volumes and run the `backend-migrate` service.
   `restore.sh` and `restore-volumes.sh` mutate restore targets.
6. Keep the current user-owned working-tree changes and untracked files
   untouched. Review them separately before selecting a release.

## Repository references

- Production services and ports: `docker-compose.prod.yml`
- Caddy routes: `caddy/Caddyfile`
- Production variable names/placeholders: `.env.prod.example`
- Backend runtime settings: `backend/src/config/env.ts`
- Backup configuration example: `ops/backup/backup.env.example`
- Backup, restore, verification, and named-volume recovery: `ops/backup/`
- Detailed backup/recovery limits and historical evidence:
  `docs/backup-restore.md`
- Backend/frontend container builds: `backend/Dockerfile` and
  `frontend/Dockerfile`