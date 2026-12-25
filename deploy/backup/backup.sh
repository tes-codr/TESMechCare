#!/bin/sh
# Backups on the server (M2-13, architecture 9, D-074 4). Run by cron as the service account:
#   15 1 * * 0    /srv/machinecare/app/deploy/backup/backup.sh full
#   15 1 * * 1-6  /srv/machinecare/app/deploy/backup/backup.sh diff
#   45 1 * * *    /srv/machinecare/app/deploy/backup/backup.sh files
# WAL is archived continuously by PostgreSQL itself (archive_command), so at most 15 minutes of
# data are lost. Any failure sends an alert (alert.sh) and exits non-zero. Prints no secret.
set -eu
here="$(dirname "$0")"
# ENV_FILE: another settings file, for the local check only (deploy/test/local-check.sh).
env_file="${ENV_FILE:-$here/../.env.server}"
# shellcheck disable=SC1090
. "$env_file"
compose="docker compose -f $here/../docker-compose.prod.yml --env-file $env_file"
secrets="${SECRETS_DIR:-/srv/machinecare/secrets}"
backups="${BACKUP_DIR:-/srv/machinecare/backups}"
kind="${1:?usage: backup.sh full|diff|files}"

fail() {
  "$here/alert.sh" "MachineCare backup failed: $kind" "$1" || true
  echo "Backup failed: $1" >&2
  exit 1
}

case "$kind" in
  full | diff)
    # The repository passphrase is already in the container (postgres/entrypoint.sh).
    # The stanza is created once; this is harmless when it exists.
    $compose exec -T -u postgres postgres pgbackrest --stanza=machinecare stanza-create >/dev/null 2>&1 || true
    $compose exec -T -u postgres postgres pgbackrest --stanza=machinecare --type="$kind" backup \
      || fail "pgbackrest $kind backup"
    $compose exec -T -u postgres postgres pgbackrest --stanza=machinecare check \
      || fail "pgbackrest check after the $kind backup"
    ;;
  files)
    # The uploaded files: a consistent copy of SeaweedFS's data folder, encrypted with age.
    day="$(date -u +%Y-%m-%d)"
    mkdir -p "$backups/files"
    $compose exec -T seaweedfs tar -C /data -cf - . \
      | zstd -q \
      | age -r "$(cat "$secrets/backup_age_recipient")" > "$backups/files/seaweedfs-$day.tar.zst.age" \
      || fail "file backup"
    # Keep 14 days here; the off-site copy keeps longer.
    find "$backups/files" -name 'seaweedfs-*.tar.zst.age' -mtime +14 -delete
    ;;
  *)
    fail "unknown kind $kind"
    ;;
esac

"$here/offsite-copy.sh" || fail "off-site copy after the $kind backup"
echo "Backup $kind finished."
