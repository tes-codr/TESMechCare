#!/bin/sh
# Restores the database from pgBackRest (M2-13, D-074 4). Run as the service account:
#   restore-db.sh                                   the latest state: last backup plus all WAL
#   restore-db.sh "2026-12-24 10:00:00+05:30"       a moment before a mistake
#   restore-db.sh immediate                         the end of the last backup only
# It stops the app and the database, restores over the data folder (--delta: only changed files)
# and starts everything again. The repository passphrase is in the container already
# (postgres/entrypoint.sh). Prints no secret.
set -eu
here="$(dirname "$0")"
env_file="${ENV_FILE:-$here/../.env.server}"
compose="docker compose -f $here/../docker-compose.prod.yml --env-file $env_file"
target="${1:-}"

case "$target" in
  "") set -- ;;
  immediate) set -- --type=immediate --target-action=promote ;;
  *) set -- --type=time "--target=$target" --target-action=promote ;;
esac

$compose stop proxy worker api postgres
$compose run --rm --no-deps -T postgres pgbackrest --stanza=machinecare --delta "$@" restore
$compose up -d --wait postgres
$compose up -d --wait
echo "Database restored${target:+ to $target}."
