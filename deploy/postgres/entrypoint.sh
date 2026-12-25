#!/bin/sh
# The database container's start (M2-13). It starts as root only to read the secrets files
# (mounted read-only, mode 0600 on the server) and hands the postgres user private copies of
# the ones it needs, in a folder only that user can read:
#   postgres_password and the role passwords   for the first start (init/01-roles.sh)
#   pgbackrest_cipher_pass                     as pgBackRest's repository passphrase, so WAL
#                                              archiving (archive_command) and every backup or
#                                              restore can use the encrypted repository
# Then it runs the image's own entrypoint, or a pgBackRest command as the postgres user.
# Prints no value.
set -eu
src=/run/secrets/machinecare
dst=/run/machinecare-pg

if [ "$(id -u)" = "0" ]; then
  install -d -o postgres -g postgres -m 0700 "$dst"
  for name in postgres_password mc_owner_password mc_app_password mc_auth_password \
    mc_platform_password mc_dispatch_password; do
    if [ -r "$src/$name" ]; then
      install -o postgres -g postgres -m 0600 "$src/$name" "$dst/$name"
    fi
  done
  if [ ! -r "$src/pgbackrest_cipher_pass" ]; then
    echo "Missing secret file: pgbackrest_cipher_pass" >&2
    exit 1
  fi
  # umask only for this file: the image's entrypoint must still create the data folders normally.
  (
    umask 077
    printf '[global]\nrepo1-cipher-pass=%s\n' "$(tr -d '\r\n' < "$src/pgbackrest_cipher_pass")" \
      > /etc/pgbackrest/conf.d/cipher.conf
  )
  chown postgres:postgres /etc/pgbackrest/conf.d/cipher.conf
  if [ "${1:-}" = "pgbackrest" ]; then
    exec gosu postgres "$@"
  fi
fi
exec docker-entrypoint.sh "$@"
