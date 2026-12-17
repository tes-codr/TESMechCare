#!/bin/sh
# Local development only. The postgres image runs this once, when its volume is first created.
# Passwords come from the environment (docker-compose.yml passes them from .env) and reach
# psql as variables; the SQL quotes them itself, so no SQL is built from strings (D-065).
set -e

for name in MC_OWNER_PASSWORD MC_APP_PASSWORD MC_AUTH_PASSWORD MC_PLATFORM_PASSWORD MC_DISPATCH_PASSWORD; do
  if [ -z "$(printenv "$name" || true)" ]; then
    echo "Missing environment variable $name" >&2
    exit 1
  fi
done

psql -v ON_ERROR_STOP=1 --no-psqlrc --username "$POSTGRES_USER" --dbname postgres \
  -v owner_password="$MC_OWNER_PASSWORD" \
  -v app_password="$MC_APP_PASSWORD" \
  -v auth_password="$MC_AUTH_PASSWORD" \
  -v platform_password="$MC_PLATFORM_PASSWORD" \
  -v dispatch_password="$MC_DISPATCH_PASSWORD" \
  -f /docker-machinecare/roles.sql
