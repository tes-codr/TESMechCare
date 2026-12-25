#!/bin/sh
# Restores the uploaded files from a backup made by `backup.sh files` (M2-13, D-074 4):
#   restore-files.sh /srv/machinecare/backups/files/seaweedfs-2026-12-24.tar.zst.age
# Needs the age identity from the secrets folder (or the offline copy). It stops the proxy, the
# app and SeaweedFS, replaces SeaweedFS's data folder with the backup, and starts them again.
# Files uploaded after that backup are lost; their database rows still point at them.
set -eu
here="$(dirname "$0")"
env_file="${ENV_FILE:-$here/../.env.server}"
# shellcheck disable=SC1090
. "$env_file"
compose="docker compose -f $here/../docker-compose.prod.yml --env-file $env_file"
secrets="${SECRETS_DIR:-/srv/machinecare/secrets}"
backup="${1:?usage: restore-files.sh <seaweedfs-YYYY-MM-DD.tar.zst.age>}"
[ -r "$backup" ] || { echo "Cannot read $backup" >&2; exit 1; }

$compose stop proxy worker api seaweedfs
age -d -i "$secrets/backup_age_identity" < "$backup" \
  | zstd -d -q \
  | $compose run --rm --no-deps -T --entrypoint sh seaweedfs -c 'rm -rf /data/* && tar -C /data -xf -'
$compose up -d --wait
echo "Files restored from $(basename "$backup")."
