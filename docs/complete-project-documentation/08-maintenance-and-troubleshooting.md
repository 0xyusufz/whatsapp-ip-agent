# 8. Maintenance and troubleshooting

Use read-only checks first. Do not delete volumes, reset databases, prune
Docker, or repeatedly restart a failing production service as a diagnostic
shortcut.

## Routine health checks

Run on the VPS from `/opt/whatsapp-ip-agent` as an operator with `sudo`.
Compose commands use the protected env file; they do not print its contents:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml ps -a
sudo docker system df
df -h
free -h
```

The Compose command lists only the default profile selection. If Evolution
or n8n is enabled, include its profile to see those services:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml --profile evolution ps -a
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml --profile n8n ps -a
```

Use only the profile(s) actually approved for this deployment. Expected:
selected core/profile services running, database/backend health checks
healthy, and adequate disk and memory headroom. `docker system df` and host
`df` are observations only; they are not proof of Docker named-volume capacity.

For detailed service status, target only the affected service:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml logs --tail=100 <service>
```

Replace `<service>` with a Compose service name. Logs may contain customer
identifiers, webhook metadata, or operational details. Read locally, redact
before sharing, and never publish raw logs or environment values.

Basic endpoints:

```bash
curl -fsS https://<app-domain>/health
curl -I https://<app-domain>
```

Expected `/health` is a backend JSON status. `/ready` is internal to backend;
public `/api/ready` deliberately returns 404 via Caddy.

## PostgreSQL

Production service name is `postgres`, internal port 5432, volume
`postgres_data`. Compose health check runs `pg_isready` with configured user
and database. To check inside the container without exposing a password:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml exec -T postgres \
  pg_isready -U <postgres-user> -d <postgres-database>
```

Expected: “accepting connections.” Replace placeholders with non-secret role
and database names. If the check fails, inspect service health and sanitized
logs, verify the env file's permission and URL consistency, and confirm disk
space. Do not run `prisma db push`, `migrate reset`, or delete `postgres_data`.

`backend-migrate` runs `prisma migrate deploy` as part of the production
Compose dependency chain. It changes schema. Before retrying a failed
migration, inspect the exact release, database migration table, and backup
status under an approved incident procedure.

The integration test runner resets its designated test database. It requires
`NODE_ENV=test`, explicit test-target and reset authorization, and a
disposable database named `whatsapp_agent_test`. A database name/allowlist is
not proof that the server is isolated. See `backend/test/README.md`. Do not
run `npm test`/integration suites against production or an unverified database.

## Redis

`app-redis` is the application's Redis service; Compose uses Redis 7, AOF,
and `app_redis_data`. Evolution Redis is separate and exists only in the
Evolution profile. Check app Redis:

```bash
sudo docker compose --env-file /etc/whatsapp-ip-agent/production.env \
  -f docker-compose.prod.yml exec -T app-redis redis-cli ping
```

Expected `PONG`. If not, inspect service state and sanitized logs. Do not
remove the volume or run an ad hoc RDB restore. The supported named-volume
recovery path has v3/image/platform prerequisites; see the recovery guide.
App Redis supports login limiting and AI request quota, so an outage may
affect those operations.

## WhatsApp

**Meta:** check the selected webhook URL, Meta subscription status, access
token validity, phone number ID, verify token, and app secret. The backend
returns 403 for a wrong GET verification token and rejects POST signatures
that do not match the app secret. Renew credentials through the Meta
business/developer process and update both the private env and escrow.

**Evolution:** check profile selection, `evolution-credentials-check`,
Evolution health check, internal DB/Redis health, instance identity, API key,
and shared webhook secret. The backend expects `/webhook/evolution` and
`x-evolution-webhook-secret`; do not expose port 8080 publicly. Instance
pairing recovery instructions are provider-specific and not in this repo.

If messages stop, check whether WhatsApp integration was enabled at backend
startup; all required env values must be non-empty. Do not test by sending
messages to real customers without owner approval.

## AI provider

`AI_PROVIDER` supports source paths for Gemini and Groq; the source defaults
to Gemini. Missing `AI_API_KEY` disables model calls. Check provider outage,
API key status, model name, rate limit, and Redis availability for AI quota.
The model is an optional interpretation fallback; do not change the
questionnaire engine to work around an API outage.

## Caddy, DNS, and TLS

- Confirm domain A/AAAA records point to the intended VPS.
- Confirm cloud firewall and host/Docker firewall allow public TCP 80/443.
- Confirm Caddy's site address matches the actual domain and
  `caddy_data`/`caddy_config` persist.
- Confirm Caddy, backend, and frontend are on the same Compose network.
- Do not expose ports 3000/3001/5432/6379. Evolution 8080 is loopback-only.

Caddy auto HTTPS requires public DNS, reachable 80/443, and writable
persistent data storage (official docs:
<https://caddyserver.com/docs/automatic-https>). The current company website
route is **NOT IMPLEMENTED**.

## Backup errors

1. Check that `BACKUP_N8N_ENABLED` is exactly `true` or `false`.
2. Confirm `BACKUP_ENV_FILE` defaults to
   `/etc/whatsapp-ip-agent/backup.env`, its mode/owner are correct, and paths
   point to the intended Compose project.
3. Confirm Restic is installed and the R2 repository/password file are
   accessible by the root-run job.
4. Check host temporary filesystem space. Backup preflight estimates required
   space; it does not guarantee capacity.
5. For Redis backup failures, verify app Redis identity, `PING`, local
   `alpine:3.20` image, and that no unrelated container/volume was changed.
6. If Caddy or an Evolution service did not restart, inspect the exact service
   state and restore only under an approved maintenance procedure. The backup
   trap cannot run after host crash, `SIGKILL`, or daemon failure.

Do not use `restic forget`/`prune`, R2 lifecycle deletion, `docker system
prune`, or volume deletion to clear space. Escalate if the snapshot or
service-restart outcome is uncertain.

## Backup schedule and alerts

The Linux systemd files schedule daily at 02:00 UTC with persistence, but they
are templates. Confirm timer installation separately. No out-of-band failure
alert channel is implemented by those templates. Check:

```bash
systemctl list-timers --all | grep whatsapp-ip-agent-backup
systemctl status whatsapp-ip-agent-backup.timer --no-pager
systemctl status whatsapp-ip-agent-backup.service --no-pager
```

These report timer/service state, not backup restorability. Verify snapshots
and run the isolated verifier on selected snapshots according to the backup
guide. Do not claim the 24-hour RPO until successful schedules and failures
are monitored; do not claim the four-hour RTO until measured.

## Safe validation

- `cd backend && npm run build` compiles TypeScript, but do not run it in a
  production container.
- `cd backend && npm test` invokes unit tests; inspect the runner and
  environment before running.
- Backend integration/aggregate tests reset database state. Run only against
  a positively isolated disposable test database and with explicit
  authorization.
- Frontend has `npm run build` and `npm run lint`; it does not define a test
  script in `frontend/package.json`.
- Backup shell safety tests use fakes/fixtures. Run only after reviewing their
  script contents and environment isolation.

Tests do not substitute for backup verification or a fresh-host recovery
drill.
