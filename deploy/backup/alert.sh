#!/bin/sh
# Sends a backup alert by email through the server's SMTP relay (D-074 4). Usage:
#   alert.sh "<subject>" "<what failed>"
# Settings from deploy/.env.server: SMTP_HOST, SMTP_PORT, EMAIL_FROM, ALERT_EMAIL. Uses curl's
# SMTP support, so nothing else is installed. Never includes a secret.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "${ENV_FILE:-$here/../.env.server}"
subject="${1:?subject}"
detail="${2:-}"
message="$(printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\n\r\n%s\r\nServer: %s\r\nTime (UTC): %s\r\n' \
  "$EMAIL_FROM" "$ALERT_EMAIL" "$subject" "$detail" "$(hostname)" "$(date -u '+%Y-%m-%d %H:%M')")"
printf '%s' "$message" | curl -sS --fail "smtp://$SMTP_HOST:${SMTP_PORT:-587}" \
  --mail-from "$EMAIL_FROM" --mail-rcpt "$ALERT_EMAIL" --upload-file -
