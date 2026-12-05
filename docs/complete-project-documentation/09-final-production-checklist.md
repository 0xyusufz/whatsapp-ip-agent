# 9. Final production checklist

Do not mark a box complete based only on a repository example. Record the
evidence location and date, without secret values or customer data.

## Confirmed project decisions

- The intended WhatsApp provider is Evolution API only; Meta Cloud API is
  excluded from this deployment.
- n8n is disabled and excluded from the intended deployment. Production must
  use `BACKUP_N8N_ENABLED=false` and must not select the n8n Compose profile.
- The company website is planned as a later, separate root-domain
  implementation; it is not operational and does not block CRM deployment.

## Ownership and decisions

- [ ] AIC Cloud account owner, MFA, billing contact, and rescue-console access
      are recorded.
- [ ] **USER-PROVIDED** Premium 8 GB / 2 vCPU / 8 GB / 80 GB / Ubuntu 24.04 /
      dedicated IPv4 selection is confirmed at checkout.
- [ ] **USER-PROVIDED** ₹1,148/month before taxes has been checked against
      current plan and IPv4 pricing and final invoice.
- [ ] Owner selected AI provider: Gemini / Groq; privacy and account terms
      reviewed.
- [ ] CRM subdomain, registrar/DNS provider, and change owner recorded.
- [ ] Backup failure alert channel and on-call owner selected.
- [ ] RPO/RTO goals distinguished from actual measured figures.

## Host and network

- [ ] Ubuntu 24.04 verified; OS packages updated under a maintenance window.
- [ ] SSH key access verified in a second session; rescue console tested.
- [ ] SSH hardening reviewed; firewall policy and provider firewall tested.
- [ ] Docker Engine/Compose installed from the official Docker apt repository;
      Docker version and hello-world checked.
- [ ] Docker group access risk reviewed; no unapproved users have root-level
      Docker access.
- [ ] Docker external network driver, IPAM subnet, gateway, and allocation
      range are verified on the target VPS and do not overlap host, VPN,
      Docker, or routed networks.
- [ ] `DOCKER_NETWORK_NAME` exists and `CADDY_IPV4_ADDRESS` is reserved within
      the approved subnet; backend trusted-proxy configuration matches.
- [ ] Provider firewall allows only approved SSH, 80, and 443; DB/Redis/app
      ports are not public.

**Configuration note:** The committed production Compose file assigns no
static IP to app Redis.

## Application

- [ ] Exact repository commit and working-tree state recorded; uncommitted
      files are not deployed accidentally.
- [ ] Private `production.env` exists, is root-owned/mode 0600, and contains
      no placeholder values for required settings.
- [ ] Production explicitly sets `WHATSAPP_PROVIDER=evolution`, selects the
      Evolution Compose profile, and has verified Evolution credentials and
      pairing configuration.
- [ ] Production backup configuration sets `BACKUP_N8N_ENABLED=false`, and
      the deployed Compose invocation does not select the n8n profile.
- [ ] PostgreSQL user/password/database and `DATABASE_URL` agree; URL password
      characters are encoded.
- [ ] Admin bcrypt hash and JWT secret are generated and escrowed.
- [ ] CORS origin equals final app origin.
- [ ] Evolution has all required production values and its webhook endpoint
      is configured and verified.
- [ ] AI optional provider key/model tested under approved privacy policy.
- [ ] External Compose network exists and quiet config validation passes.
- [ ] Migration `backend-migrate` has completed for the approved release and
      database; migration state was reviewed.
- [ ] Admin account provisioned once; login tested.
- [ ] PostgreSQL, app Redis, backend, and selected Evolution services pass
      their health checks. Frontend and Caddy need separate HTTP/TLS checks.
- [ ] CRM subdomain DNS resolves to the VPS; HTTPS certificate is valid.
- [ ] Company website remains a later, separate root-domain implementation;
      do not announce it as hosted here.

## Backup and recovery

- [ ] R2 private bucket and bucket-scoped token created.
- [ ] R2 lifecycle rules do not delete Restic repository objects.
- [ ] Root-only `backup.env` and Restic password file created; external escrow
      copy is readable by authorized recovery operators.
- [ ] Restic installed from trusted source and repository initialized once.
- [ ] First backup exits 0; snapshot tagged `whatsapp-ip-agent` is visible.
- [ ] Selected snapshot passes `verify-restore.sh`.
- [ ] Backup systemd service/timer installed and enabled only after approval.
- [ ] Failed-run and stale-snapshot alerts are tested through an approved
      out-of-band channel.
- [ ] **BLOCKED:** trusted helper image digests and Docker platform approved
      for named-volume recovery.
- [ ] **NOT DEMONSTRATED:** full fresh-VPS recovery including PostgreSQL,
      volumes, app startup, admin login, provider, DNS, and HTTPS.
- [ ] No claim of production readiness or measured recovery guarantees until
      the complete drill is documented.

## Final go/no-go

- [ ] All blockers above are closed by evidence, not assumption.
- [ ] Recovery owner and incident escalation path are reachable.
- [ ] Old host is fenced before cutover or recovery starts a new WhatsApp
      sender.
- [ ] No secrets are stored in Git, image layers, shell history, terminal
      recordings, issue comments, or public logs.
- [ ] Final production and recovery sign-off recorded by the owner.

As of documentation creation, this checklist is a template and is not
completed. The user-provided plan and price still require checkout-time
confirmation.