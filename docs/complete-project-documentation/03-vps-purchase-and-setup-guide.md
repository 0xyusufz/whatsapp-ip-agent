# 3. VPS purchase and setup guide

This is an operator procedure, not evidence that a VPS has been purchased or
secured.

## Purchase decision

- **USER-PROVIDED target:** AIC Cloud India, Mumbai; Premium 8 GB; 2 vCPU,
  8 GB RAM, 80 GB storage, Ubuntu 24.04 LTS, dedicated IPv4, and LXC
  virtualization.
- **PROVIDER-CONFIRMED (USER-REPORTED):** The provider reportedly confirmed
  OverlayFS, nesting, and Docker compatibility for its LXC offering. This is
  not independent verification of the provisioned VPS or its networking,
  firewall, storage driver, or restart behavior.
- **USER-PROVIDED expected cost:** ₹1,049/month plan + ₹99/month IPv4 =
  ₹1,148/month before applicable taxes.
- **OWNER CONFIRMATION REQUIRED at checkout:** availability in Mumbai, exact
  CPU/storage allocation, bandwidth/backup charges, billing term, tax, IPv4
  allocation, console/rescue access, and final total. This repository does
  not verify provider pricing or console screens.
- Confirm the plan has sufficient storage for Docker images, PostgreSQL,
  Redis, temporary backup dumps, Restic staging, and recovery. The backup
  scripts estimate working space but do not guarantee it; 80 GB is a
  user-selected capacity, not a validated sizing result.

Use an account controlled by the organization, enable MFA, set billing
contacts, and record who can access the provider's recovery console.

## SSH key and first login

**Run on the operator's Mac, not the VPS.** Choose a new key path only if one
does not already exist. The private key remains on the Mac.

```bash
ssh-keygen -t ed25519 -a 100 -C "<operator-email>" -f ~/.ssh/whatsapp-ip-agent
```

Replace `<operator-email>` with an organizational contact. Set a strong
passphrase when prompted. This creates a private key and `.pub` public key;
never upload or send the private key. Add the public key in the AIC console
using its current documented workflow. Provider UI is not repository-verified.

After the VPS is provisioned, connect from the Mac:

```bash
ssh -i ~/.ssh/whatsapp-ip-agent <provisioned-ssh-user>@<vps-ipv4>
```

Replace the SSH user and IPv4 with the provider's assigned values. First
connection may ask you to verify a host key; verify its fingerprint using a
trusted provider console before accepting. A successful login opens a shell on
the VPS. If it fails, do not disable SSH checks; confirm the public key, user,
address, and provider firewall in the console.

## Initial Ubuntu update and operator account

Run after first login on the VPS. Keep the current SSH session open until a
second key-authenticated session has been tested.

```bash
sudo apt update
sudo apt full-upgrade
```

Review package changes before confirming. This updates Ubuntu and may require
a reboot. After the upgrade and reboot, reconnect and check:

```bash
cat /etc/os-release
uname -a
id
```

Expected OS: Ubuntu 24.04 LTS. Do not assume the provider image is correct
without checking. Use the provider's existing sudo-capable user. If it
provides only root access, create a named administrator following Ubuntu's
account guidance; that procedure is provider/owner-specific and not defined by
this repository.

## SSH hardening

Before changing SSH policy, confirm key login works in a second terminal and
the provider rescue console works. Use `sudoedit` to create a drop-in:

```bash
sudoedit /etc/ssh/sshd_config.d/60-whatsapp-ip-agent.conf
```

After owner review, the intended policy is:

```text
PubkeyAuthentication yes
PasswordAuthentication no
PermitRootLogin no
```

This is a security policy recommendation, not a repository setting. Verify
Ubuntu's active SSH configuration and provider access model first. Then run:

```bash
sudo sshd -t
sudo systemctl reload ssh
```

Expected: `sshd -t` prints nothing and exits successfully. Open a new SSH
session before closing the original. If access fails, use the provider console
to restore the previous drop-in or correct the policy; do not lock out all
administrators.

## Firewall and Docker port safety

In the AIC provider firewall, allow only the confirmed SSH port plus TCP 80
and 443. The repository's production Compose publishes 80/443 for Caddy;
Evolution's 8080 is bound to loopback only. Do not open PostgreSQL 5432,
Redis 6379, backend 3000, or frontend 3001 to the public Internet.

If using UFW, confirm the SSH port and provider access first. Example for the
standard OpenSSH profile:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw status verbose
```

Review the pending rules before enabling UFW. Enable it only after confirming
SSH access:

```bash
sudo ufw enable
sudo ufw status verbose
```

Docker warns that published container ports can bypass UFW filtering. The
provider firewall and host Docker firewall policy must therefore both be
reviewed; do not treat UFW alone as proof that a port is private. Docker
membership in the `docker` group grants root-equivalent access. These guides
use `sudo docker`; do not add ordinary users to that group without an explicit
security decision.

## Install Docker Engine from Docker's official Ubuntu repository

**VERIFIED official instructions:** <https://docs.docker.com/engine/install/ubuntu/>.
Docker's current repository instructions list Ubuntu 24.04 (Noble) as
supported. Run as a `sudo`-capable operator on the VPS. This adds Docker's
official signing key and apt source, then installs Docker Engine, CLI,
containerd, Buildx, and the Compose v2 plugin.

```bash
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

The command changes apt sources and installs system packages. If apt fails,
check Ubuntu release, architecture, network access, and official Docker
instructions; do not run an unofficial convenience script.

Verify installation with these non-production checks:

```bash
sudo systemctl status docker --no-pager
sudo docker version
sudo docker compose version
sudo docker run --rm hello-world
```

Expected: daemon active, client/server versions shown, Compose v2 version,
and `hello-world` prints a success message then exits. `hello-world` downloads
and runs a test image. Do not run Docker prune commands to resolve disk space.

## Prepare host paths and source checkout

Production Compose references `/opt/whatsapp-ip-agent` in the backup example
and expects `postgres/init.sh` relative to the project directory. Clone the
approved release—not an unreviewed working tree—under that path. As a normal
deployment operator:

```bash
sudo git clone https://github.com/0xyusufz/whatsapp-ip-agent.git /opt/whatsapp-ip-agent
cd /opt/whatsapp-ip-agent
git status --short
git log -1 --oneline
```

Expected for a clean release checkout: no modifications. Pin and record the
approved release commit before deployment; `main` may change. Never overwrite
an existing checkout or user files. If the target directory already exists,
stop and inspect it instead of deleting it.

## DNS preparation

The CRM is intended to use a dedicated subdomain. The exact CRM hostname,
registrar/DNS provider, and change owner are **OWNER CONFIRMATION REQUIRED**.
The current Caddy site label `app.example.com` is a placeholder
(`caddy/Caddyfile:1`), not production routing. The company website is planned
for the root domain as a later, separate implementation; its absence does not
block CRM deployment.

At the DNS provider, create an A record for the CRM hostname pointing to the
dedicated VPS IPv4. Add an AAAA record only if the VPS has working IPv6 and the
firewall permits the required web ports. Do not publish a stale or unconfigured
AAAA record. Do not point the root domain at the CRM until its separate website
service and Caddy route are implemented.

From the Mac, verify DNS after propagation:

```bash
dig +short A <crm-hostname>
dig +short AAAA <crm-hostname>
```

Replace `<crm-hostname>` with the chosen CRM subdomain. The A answer should be the
assigned VPS IPv4; no AAAA answer is required unless IPv6 was configured.
DNS changes can take time according to the provider's TTL. If records disagree,
check authoritative DNS and do not start HTTPS troubleshooting until they
resolve correctly.

## Network prerequisite (do not guess a subnet)

Production Compose requires a pre-created external network and a reserved
Caddy IP, but does not declare the network driver or its IPAM subnet, gateway,
or dynamic allocation range. Verify that the chosen network is a dedicated
Docker bridge network with approved IPAM before deployment; do not infer its
values from a local machine. Before selecting a network or address, inspect
the VPS routes and existing Docker network subnets. Use the read-only commands in
`docs/handoff/DOCKER_AND_DEPLOYMENT.md` only after checking that file against
current state. A read-only inventory is:

```bash
sudo docker network ls
for network_id in $(sudo docker network ls -q); do
  sudo docker network inspect "$network_id" \
    --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} gateway={{.Gateway}} {{end}}'
done
ip -4 route
```

Compare every Docker subnet with host routes and any VPN/private network
ranges. Have the network owner approve a subnet, gateway, and dynamic
allocation range that overlap none of them. Reserve `CADDY_IPV4_ADDRESS`
within the network subnet and outside conflicting allocations; Compose assigns
this address to Caddy and passes it to the backend as `TRUSTED_PROXY_IP`.
`app-redis` has no static IP assignment in the committed Compose file.

**BLOCKED until verified on the target VPS:** Docker networking, LXC bridge
and NAT behavior, host/provider firewall behavior for published ports, and
available storage. The external network's actual driver and IPAM must be
inspected on that VPS. Select `DOCKER_NETWORK_NAME` and
`CADDY_IPV4_ADDRESS` only from the approved network plan; do not run
`docker network create` with guessed values or edit an existing network to
match an unreviewed configuration.

## References

- Docker installation: <https://docs.docker.com/engine/install/ubuntu/>
- Docker post-install security: <https://docs.docker.com/engine/install/linux-postinstall/>
- Docker firewall behavior: <https://docs.docker.com/engine/network/packet-filtering-firewalls/>
- Project Compose: `docker-compose.prod.yml`
- Existing external-network notes: `docs/handoff/DOCKER_AND_DEPLOYMENT.md`
