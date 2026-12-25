#!/bin/sh
# Starts the API, the worker or a tools command with its secrets (M2-13, architecture 9).
# Secrets live in files under $SECRETS_DIR (mounted read-only from /srv/machinecare/secrets,
# mode 0600, never committed). The container starts as root only to read them; the command then
# runs as an ordinary user (machinecare in the api image, node in the tools image). It never
# prints a value. A missing file stops the container with the file's name only.
set -eu

dir="${SECRETS_DIR:?SECRETS_DIR is not set}"

secret() {
  if [ ! -r "$dir/$1" ]; then
    echo "Missing secret file: $1" >&2
    exit 1
  fi
  # The file's content without a trailing newline.
  tr -d '\r\n' < "$dir/$1"
}

# Database roles (architecture 3.12): passwords are hex, so they are safe in a URL as they are.
DATABASE_URL="postgresql://mc_app:$(secret mc_app_password)@postgres:5432/machinecare"
DATABASE_AUTH_URL="postgresql://mc_auth:$(secret mc_auth_password)@postgres:5432/machinecare"
DATABASE_PLATFORM_URL="postgresql://mc_platform:$(secret mc_platform_password)@postgres:5432/machinecare"
DATABASE_DISPATCH_URL="postgresql://mc_dispatch:$(secret mc_dispatch_password)@postgres:5432/machinecare"
AUTH_EMAIL_KEYS="$(secret auth_email_keys)"
S3_ID_VALUE="$(secret s3_access_key_id)"
S3_KEY_VALUE="$(secret s3_secret_access_key)"
S3_ACCESS_KEY_ID="$S3_ID_VALUE"
S3_SECRET_ACCESS_KEY="$S3_KEY_VALUE"
export DATABASE_URL DATABASE_AUTH_URL DATABASE_PLATFORM_URL DATABASE_DISPATCH_URL
export AUTH_EMAIL_KEYS S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY

# The SMTP relay's login (D-086), when the relay needs one: both files or neither.
if [ -r "$dir/smtp_user" ] || [ -r "$dir/smtp_password" ]; then
  SMTP_USER_VALUE="$(secret smtp_user)"
  SMTP_LOGIN_VALUE="$(secret smtp_password)"
  SMTP_USER="$SMTP_USER_VALUE"
  SMTP_PASSWORD="$SMTP_LOGIN_VALUE"
  export SMTP_USER SMTP_PASSWORD
fi

run_as=machinecare
if [ "${MACHINECARE_TOOLS:-}" = "true" ]; then
  # The tools image only: migrations run as mc_owner; the staging demo command also needs the
  # demo passwords, when their files exist (docs/deploy/staging.md step 6).
  DATABASE_OWNER_URL="postgresql://mc_owner:$(secret mc_owner_password)@postgres:5432/machinecare"
  export DATABASE_OWNER_URL
  if [ -r "$dir/staging_demo_password" ]; then
    DEMO_VALUE="$(secret staging_demo_password)"
    TES_DEMO_VALUE="$(secret staging_demo_tes_admin_password)"
    STAGING_DEMO_PASSWORD="$DEMO_VALUE"
    STAGING_DEMO_TES_ADMIN_PASSWORD="$TES_DEMO_VALUE"
    export STAGING_DEMO_PASSWORD STAGING_DEMO_TES_ADMIN_PASSWORD
  fi
  run_as=node
fi

if [ "$(id -u)" = "0" ]; then
  exec su-exec "$run_as" "$@"
fi
exec "$@"
