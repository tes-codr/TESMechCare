#!/bin/sh
# First start of an empty data volume only (the image's init step): the server's roles and
# database from roles-server.sql, with passwords read from the secrets files (architecture 9.1).
# Also allows only scram-sha-256 connections from the internal Docker network. Prints no values.
set -eu
# Private copies made by entrypoint.sh, readable by the postgres user only.
dir=/run/machinecare-pg
read_secret() { tr -d '\r\n' < "$dir/$1"; }

psql -v ON_ERROR_STOP=1 --no-psqlrc -q -U "$POSTGRES_USER" -d postgres \
  -v owner_password="$(read_secret mc_owner_password)" \
  -v app_password="$(read_secret mc_app_password)" \
  -v auth_password="$(read_secret mc_auth_password)" \
  -v platform_password="$(read_secret mc_platform_password)" \
  -v dispatch_password="$(read_secret mc_dispatch_password)" \
  -f /docker-machinecare/roles-server.sql

# Only the app containers and the backup step connect, by password; the superuser only from
# inside the container.
cat > "$PGDATA/pg_hba.conf" <<'HBA'
local   all  postgres                 peer
local   all  all                      scram-sha-256
host    all  postgres  127.0.0.1/32   scram-sha-256
host    machinecare  mc_owner,mc_app,mc_auth,mc_platform,mc_dispatch  172.30.0.0/24  scram-sha-256
HBA
echo "MachineCare roles and database created."
