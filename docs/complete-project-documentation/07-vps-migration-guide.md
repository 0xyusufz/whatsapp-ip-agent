# 7. VPS migration guide

This guide applies to an intentional move from the current host to a
replacement VPS. Treat it as a controlled disaster-recovery event: the target
host must be independent, the old host must be fenced at cutover, and
duplicate WhatsApp senders must be avoided.

## Migration readiness

Before setting a date, confirm:

- A verified recent v3 snapshot exists if named volumes must be recovered.
- The replacement VPS, CRM subdomain, DNS, external Docker network, and
  release commit are approved. Company website root-domain work is a later,
  separate implementation and is not required for CRM migration.
- Private production/backup configuration and recovery escrow are available.
- The intended WhatsApp provider is Evolution API only; set
  `WHATSAPP_PROVIDER=evolution` because the source default is Meta. Production
  values and Evolution pairing are **NOT YET VERIFIED**.
- n8n is disabled and excluded; set `BACKUP_N8N_ENABLED=false` and do not
  select its Compose profile. The AI provider remains an owner decision.
- The approved `RESTORE_HELPER_IMAGE`, `RESTORE_ALPINE_IMAGE`, and
  `RESTORE_HELPER_PLATFORM` values and their provenance/platform approval
  records are available; the matching helper images are already local on the
  target Docker daemon. Otherwise named-volume recovery is **BLOCKED**.
- A safe, reviewed and tested handoff from isolated recovery-project volumes
  to the production Compose project's volumes exists. **BLOCKED:** the
  repository currently has no such handoff; do not start the application
  against the isolated recovery-project volumes.
- Owners have approved downtime, rollback trigger, DNS changes, and who fences
  the old host.

RPO and RTO remain unmeasured; daily backups and four hours are targets only.

## Before the maintenance window

1. Review the current release and working-tree changes; deploy only an
   explicitly approved repository revision.
2. Lower DNS TTL in advance only if the DNS provider supports it and owner
   approves. Existing resolvers may cache the prior TTL.
3. Run and verify a fresh backup. Record its full Restic snapshot ID.
4. Confirm the new VPS can read the same R2 repository and pass the isolated
   verifier.
5. Restore PostgreSQL logical data using the disaster-recovery guide. Named
   volume restoration and production application startup remain blocked until
   both the helper approvals and a safe, tested handoff to production volumes
   exist.
6. Keep target ingress private and outbound WhatsApp/Evolution actions
   controlled until the go/no-go review.

Do not use file-level `scp` of a live PostgreSQL or Redis data directory as a
replacement for the documented backup/recovery scripts.

## Cutover sequence

1. Announce maintenance and pause inbound traffic using the approved
   provider/domain method.
2. Fence the old VPS before starting the new Evolution workers. Do not
   pair/reconnect the same WhatsApp identity on both systems.
3. Confirm the target database, volumes, environment, and release. Do not
   treat isolated recovery-project volumes as production volumes.
4. **BLOCKED:** do not start selected application services until a safe,
   reviewed and tested handoff to the production Compose project's volumes
   has been implemented. No such procedure is currently verified in this
   repository.
5. Point the CRM subdomain A record at the new IPv4; add AAAA only if target IPv6 is
   actually configured.
6. Confirm DNS answers and HTTPS certificate availability.
7. Resume webhook delivery under owner approval and monitor durable inbound
   queue, outbound delivery state, login, and service health.
8. Keep the old VPS powered but fenced for the agreed rollback interval.

Exact provider-side traffic pause and WhatsApp webhook steps are
**OWNER CONFIRMATION REQUIRED**; they are not automated by this repository.

## Rollback

Rollback is not “start both servers.” If the new host fails:

1. Fence the new host's public ingress and WhatsApp outbound activity.
2. Decide which database contains the authoritative post-cutover writes.
3. Do not point DNS back until the old host's data is reconciled or the owner
   accepts a defined loss window.
4. Restore the selected host from a verified snapshot if necessary.
5. Change DNS only after one active sender/database is selected.

Do not run database migrations backwards or copy a newer database over an
older release without an explicit schema rollback plan. PostgreSQL restore and
named-volume restore are separate procedures.

## After migration

- Confirm source DNS and HTTPS for every approved hostname.
- Confirm all required services and health checks.
- Verify a new backup on the replacement host and schedule installation.
- Confirm R2 lifecycle protects the repository and credentials are rotated if
  the old VPS could have been compromised.
- Retain old disks/volumes and recovery resources until cleanup is approved.
- Record cutover time, snapshot ID, data gap, actual downtime, and recovery
  durations. Update operational targets only after owner review.
