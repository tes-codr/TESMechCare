#!/bin/sh
# One-time setup of a new Ubuntu 24.04 server for MachineCare (M2-13, architecture 9, D-074 5).
# Run as root once: sudo sh deploy/server-setup.sh
# It installs Docker and the server basics, makes the service account and folders, and writes
# the secrets files with random values (never printed). It does not start MachineCare; follow
# docs/deploy/staging.md after it. Safe to run again: existing secrets are never replaced.
set -eu

SERVICE_USER=machinecare
BASE=/srv/machinecare
SECRETS="$BASE/secrets"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

echo "1. Packages: Docker, time sync, firewall, automatic security updates, backup tools."
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg ufw unattended-upgrades chrony zstd age rsync openssl
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi
dpkg-reconfigure -f noninteractive unattended-upgrades
systemctl enable --now chrony

echo "2. Firewall: HTTPS (and HTTP for certificates) from anywhere; SSH only from ADMIN_SSH_FROM."
ufw default deny incoming
ufw default allow outgoing
ufw allow 80/tcp
ufw allow 443/tcp
if [ -n "${ADMIN_SSH_FROM:-}" ]; then
  ufw allow from "$ADMIN_SSH_FROM" to any port 22 proto tcp
else
  echo "   ADMIN_SSH_FROM is not set: SSH stays open to all. Set it and run again." >&2
  ufw allow 22/tcp
fi
ufw --force enable
# Docker publishes ports past ufw; MachineCare publishes only the proxy's 80 and 443.

echo "3. Service account and folders."
id "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash "$SERVICE_USER"
usermod -aG docker "$SERVICE_USER"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$BASE" "$BASE/backups" "$BASE/backups/pgbackrest" "$BASE/backups/files"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0700 "$SECRETS"
# pgBackRest runs as the postgres user (uid 999) inside the database container.
chown 999:999 "$BASE/backups/pgbackrest"

echo "4. Secrets (random, written once, mode 0600, never printed)."
new_secret() {
  file="$SECRETS/$1"
  if [ ! -s "$file" ]; then
    umask 077
    printf '%s' "$2" > "$file"
  fi
  chown "$SERVICE_USER":"$SERVICE_USER" "$file"
  chmod 0600 "$file"
}
hex() { openssl rand -hex "$1"; }
new_secret postgres_password "$(hex 32)"
for role in mc_owner mc_app mc_auth mc_platform mc_dispatch; do
  new_secret "${role}_password" "$(hex 32)"
done
new_secret auth_email_keys "k1:$(openssl rand -base64 32)"
new_secret s3_access_key_id "$(hex 16)"
new_secret s3_secret_access_key "$(hex 32)"
new_secret pgbackrest_cipher_pass "$(hex 32)"
if [ ! -s "$SECRETS/backup_age_identity" ]; then
  age-keygen -o "$SECRETS/backup_age_identity" 2>/dev/null
  age-keygen -y "$SECRETS/backup_age_identity" > "$SECRETS/backup_age_recipient"
fi
chown "$SERVICE_USER":"$SERVICE_USER" "$SECRETS"/backup_age_*
chmod 0600 "$SECRETS"/backup_age_*
# The containers read the secrets as root when they start and then run as ordinary users
# (deploy/app-entrypoint.sh, deploy/postgres/entrypoint.sh), so the folder stays 0700.

echo "5. SeaweedFS identity file from the storage secrets (S3-only; listing allowed only to"
echo "   the app's identity, and the proxy refuses listing from outside)."
S3_ID_VALUE="$(cat "$SECRETS/s3_access_key_id")"
S3_KEY_VALUE="$(cat "$SECRETS/s3_secret_access_key")"
cat > "$SECRETS/seaweedfs-s3.json" <<JSON
{
  "identities": [
    {
      "name": "machinecare",
      "credentials": [
        { "accessKey": "$S3_ID_VALUE", "secretKey": "$S3_KEY_VALUE" }
      ],
      "actions": ["Read", "Write", "List", "Tagging"]
    }
  ]
}
JSON
# The SeaweedFS image reads it as its own user, not root.
chown "$SERVICE_USER":"$SERVICE_USER" "$SECRETS/seaweedfs-s3.json"
chmod 0644 "$SECRETS/seaweedfs-s3.json"

echo
echo "Done. Copy the encryption keys offline now (D-074 1): $SECRETS/auth_email_keys,"
echo "$SECRETS/pgbackrest_cipher_pass and $SECRETS/backup_age_identity. Without them backups"
echo "cannot be read. Then continue with docs/deploy/staging.md step 4."
