# Staging on a new Ubuntu server

How to put MachineCare's staging environment on a new server (M2-13, architecture 9, D-074,
D-071). A person with administrator (sudo) access to the server can follow it top to bottom.
Staging holds **demo data only, never real customer data** (D-071 4).

The kit is in `deploy/`:

| File | What it is |
|---|---|
| `server-setup.sh` | One-time server setup: Docker, firewall, time sync, automatic security updates, the service account, folders and the secrets files |
| `docker-compose.prod.yml` | The services. Only the proxy publishes ports (80, 443); everything else is on an internal network |
| `caddy/Caddyfile` | The reverse proxy: HTTPS, the app host, and the files host that passes only signed object requests |
| `Dockerfile`, `app-entrypoint.sh` | The images (api and worker, tools for migrations and the demo command, proxy with the web app built in), and how the app reads the secrets files |
| `postgres/` | PostgreSQL 18 with pgBackRest, the server settings, and the one-time roles bootstrap (architecture 9.1) |
| `backup/` | `backup.sh` (database full or differential, files), `restore-db.sh`, `restore-files.sh`, `alert.sh` (email when a backup fails), `offsite-copy.sh` |
| `test/local-check.sh` | The local check of the whole kit on a developer machine (see the end) |
| `.env.server.example` | The settings that are not secret, to copy to `deploy/.env.server` |

## Before you start: what is needed from TES

See the checklist at the end. At least: the server or VM (T6), two host names pointing at it,
an SMTP relay, an address for backup alerts, and a second machine for backup copies (T10).

## 1. Prepare the server

1. Install Ubuntu Server 24.04 LTS with **disk encryption** (LUKS) chosen in the installer.
2. Create named administrator accounts with SSH keys; turn off password login for SSH
   (`PasswordAuthentication no` in `/etc/ssh/sshd_config`), then `sudo systemctl reload ssh`.
3. Get the code: `sudo git clone https://github.com/tes-codr/TESMechCare.git /srv/machinecare/app`
   and check out the release to deploy.

## 2. Run the one-time setup

```sh
cd /srv/machinecare/app
sudo ADMIN_SSH_FROM=<office IP address or range> sh deploy/server-setup.sh
```

It installs Docker, `ufw` (only 80, 443 and SSH from your address), `chrony`,
`unattended-upgrades`, `age`, `zstd` and `rsync`; creates the `machinecare` service account and
`/srv/machinecare/{secrets,backups}`; and writes every secret with a random value, mode 0600,
never printed. Running it again never replaces an existing secret.

**Copy the encryption keys offline now** (D-074 1): `secrets/auth_email_keys`,
`secrets/pgbackrest_cipher_pass` and `secrets/backup_age_identity`, onto an encrypted USB key
kept in a safe. Without them the backups cannot be read.

## 3. Settings

```sh
sudo -u machinecare cp deploy/.env.server.example deploy/.env.server
sudo -u machinecare nano deploy/.env.server
```

Fill in `APP_HOST`, `FILES_HOST`, `TLS_MODE` (an email address for Let's Encrypt, or `internal`
when the server has no public DNS), `SMTP_HOST`, `SMTP_PORT`, `SMTP_TLS`, `SMTP_FROM`, `ALERT_EMAIL`,
`OFFSITE_TARGET` and `APP_ENV=staging`. Leave `ALLOW_ADMIN_WITHOUT_MFA=true` on staging only
until MFA arrives (D-071); it stops production from starting.

**SMTP login** (D-086), when the relay needs one: put its user name and password in two secrets
files. They are read when the app and the backup alert start, and are never logged or shown in an
error. TLS (`SMTP_TLS=starttls` or `implicit`) is always required on a server and the relay's
certificate is always verified; plain SMTP is refused outside local, test and CI.

```sh
sudo sh -c 'umask 077; read -r v; printf "%s" "$v" > /srv/machinecare/secrets/smtp_user'      # type the user name
sudo sh -c 'umask 077; stty -echo; read -r v; stty echo; printf "%s" "$v" > /srv/machinecare/secrets/smtp_password'  # type the password
sudo chown machinecare:machinecare /srv/machinecare/secrets/smtp_*
```

## 4. Build and start the data services

The server needs only Docker: the images build the API and the web app themselves.

```sh
cd /srv/machinecare/app
alias mc='sudo -u machinecare docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.server'
mc --profile tools build
mc up -d --wait postgres redis seaweedfs
```

The first start of PostgreSQL runs the roles bootstrap (`postgres/init/01-roles.sh` with
`roles-server.sql`): the roles and the `machinecare` database, passwords from the secrets files.
Every container reads the secrets as root when it starts and then runs as an ordinary user.

## 5. Migrations, bucket, then the app

```sh
# Migrations, as mc_owner, before the app starts (architecture 9). The tools image's default.
mc run --rm tools
# The files bucket, once.
mc exec seaweedfs sh -c 'echo "s3.bucket.create -name machinecare-files" | weed shell'
# Everything else.
mc up -d --wait
```

For a new release: `git pull`, check out the release, `mc --profile tools build`, `mc run --rm tools`,
then `mc up -d --wait`.

## 6. Demo users (T5)

```sh
for f in staging_demo_password staging_demo_tes_admin_password; do
  sudo sh -c "umask 077; [ -s /srv/machinecare/secrets/$f ] || openssl rand -hex 12 > /srv/machinecare/secrets/$f"
done
sudo chown machinecare:machinecare /srv/machinecare/secrets/staging_demo_*
mc run --rm tools node dist/common/db/seed/run-staging-demo.js
```

The command refuses to run unless `APP_ENV=staging`, and takes no arguments, so it can never read
real data. It creates the same made-up tenants and people as the local seed (`*.seed.test`).
Running it again resets the demo passwords to the files' values. Give the demo passwords to the
testers by a separate channel.

## 7. Backups

As the service account, `crontab -e`:

```
15 1 * * 0    /srv/machinecare/app/deploy/backup/backup.sh full
15 1 * * 1-6  /srv/machinecare/app/deploy/backup/backup.sh diff
45 1 * * *    /srv/machinecare/app/deploy/backup/backup.sh files
```

WAL is archived continuously (the repository passphrase is given to PostgreSQL at each start),
so at most 15 minutes of data are lost. A failed backup sends an email to `ALERT_EMAIL` and the
script exits with an error. Run `backup.sh full` once by hand now and check that
`mc exec -u postgres postgres pgbackrest info` lists it.

The file backup is a copy of SeaweedFS's data folder taken while it runs. SeaweedFS only appends
to its volume files, so a file uploaded during the copy may be missing from it but the others
are whole.

### Restoring the database

On the same or a new server with the kit, the secrets and the backup folder, as the service account:

```sh
deploy/backup/restore-db.sh                               # the latest state
deploy/backup/restore-db.sh "2026-12-24 10:00:00+05:30"   # a moment before a mistake
```

It stops the app, restores, and starts everything again. Take a full backup afterwards.

### Restoring the files

```sh
deploy/backup/restore-files.sh /srv/machinecare/backups/files/seaweedfs-<date>.tar.zst.age
```

M6 proves a full restore on a different machine within 4 hours (D-074 4).

## 8. Check it (M2-13 done-when)

- From a phone on mobile internet: sign in at `https://<APP_HOST>`, upload a document to a model
  and download it (the link goes to `https://<FILES_HOST>`).
- From outside the server: `curl -I https://<FILES_HOST>/machinecare-files/` and
  `curl -I https://<FILES_HOST>/machinecare-files/anything` both answer 403; an `nmap` scan shows
  only 22 (from your address), 80 and 443.
- `docker compose ... exec api node -e ""` and the privilege checks of architecture 9.1.
- Run the M2 Playwright journeys against `https://<APP_HOST>` with the demo users.

## Checklist: still needed from TES

| Ref | Needed | Why |
|---|---|---|
| T6 | The staging server or VM: CPU, memory, disk; who runs it; its address | Where staging runs |
| T7 | Two host names (`APP_HOST`, `FILES_HOST`) and whether they are public (Let's Encrypt) or internal (`TLS_MODE=internal`) | HTTPS and signed file links from a phone |
| T8 | The SMTP relay: host, port, STARTTLS or implicit TLS, the sender address, and its user name and password if it needs a login | Sign-in emails and backup alerts (login from `smtp_user` and `smtp_password`, D-086) |
| T9 | The office IP address or range for SSH | The firewall |
| T10 | A second machine (and a second place) for backup copies, with SSH access for the service account | D-074 4 |
| T11 | Who receives backup alerts (`ALERT_EMAIL`) and who may read the offline keys | Alerts and key custody |
| T5 | Confirm the demo command as the way staging gets its users, and who gets the demo passwords | First users on staging |

## Local check of the kit

On a developer machine with Docker (Windows with Git Bash, or Linux), from the repository root:

```sh
sh deploy/test/local-check.sh
```

It starts the whole kit as its own Docker project (`machinecare-check`, ports 18080 and 18443)
with made-up secrets in a temporary folder and Caddy's internal certificates, and checks that the
stack starts, migrations and the demo command work, only the proxy publishes ports, the files
host refuses unsigned, listing, other-bucket and delete requests while signed links work, and
that a database and a file backup can each be restored. It removes the project afterwards
(`KEEP=1` leaves it running). It never reads the repository's `.env`.
