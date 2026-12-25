#!/bin/sh
# Copies the backup folder to another machine (D-074 4: one copy on another machine, one at
# another place). The target is OFFSITE_TARGET in deploy/.env.server, for example
#   backup@10.0.0.20:/srv/backups/machinecare
# reached with the service account's SSH key. Both pgBackRest's repository and the file backups
# are already encrypted, so the other machine never holds readable data. Empty target: skipped
# with a warning (the checklist in docs/deploy/staging.md asks for one, T10).
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "${ENV_FILE:-$here/../.env.server}"
if [ -z "${OFFSITE_TARGET:-}" ]; then
  echo "OFFSITE_TARGET is not set: the backup stays on this server only." >&2
  exit 0
fi
rsync -a --delete "${BACKUP_DIR:-/srv/machinecare/backups}/" "$OFFSITE_TARGET/"
