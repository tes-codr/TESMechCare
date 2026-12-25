#!/bin/sh
# Sends a backup alert by email through the server's SMTP relay (D-074 4, D-086). Usage:
#   alert.sh "<subject>" "<what failed>"
# Settings from deploy/.env.server: SMTP_HOST, SMTP_PORT, SMTP_TLS, SMTP_FROM, ALERT_EMAIL; the
# relay's login from the secrets files smtp_user and smtp_password when they exist. Uses curl's
# SMTP support, so nothing else is installed. TLS is required and the certificate verified, as
# for the app. The login goes to curl in a temporary file (mode 0600), never on its command
# line, so it never shows in the process list. Never includes a secret.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "${ENV_FILE:-$here/../.env.server}"
secrets="${SECRETS_DIR:-/srv/machinecare/secrets}"
subject="${1:?subject}"
detail="${2:-}"

case "${SMTP_TLS:-starttls}" in
  starttls) url="smtp://$SMTP_HOST:${SMTP_PORT:-587}"; tls="--ssl-reqd" ;;
  implicit) url="smtps://$SMTP_HOST:${SMTP_PORT:-465}"; tls="--ssl-reqd" ;;
  *) echo "SMTP_TLS must be starttls or implicit on a server" >&2; exit 1 ;;
esac

# The address alone, for the SMTP envelope ("MachineCare <a@b>" gives a@b).
from_address="$(printf '%s' "$SMTP_FROM" | sed 's/.*<\(.*\)>.*/\1/')"
message="$(printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\n\r\n%s\r\nServer: %s\r\nTime (UTC): %s\r\n' \
  "$SMTP_FROM" "$ALERT_EMAIL" "$subject" "$detail" "$(hostname)" "$(date -u '+%Y-%m-%d %H:%M')")"

login=""
if [ -r "$secrets/smtp_user" ]; then
  login="$(mktemp)"
  trap 'rm -f "$login"' EXIT
  chmod 0600 "$login"
  printf 'machine %s login %s password %s\n' "$SMTP_HOST" \
    "$(tr -d '\r\n' < "$secrets/smtp_user")" "$(tr -d '\r\n' < "$secrets/smtp_password")" > "$login"
fi

printf '%s' "$message" | curl -sS --fail $tls ${login:+--netrc-file "$login"} "$url" \
  --mail-from "$from_address" --mail-rcpt "$ALERT_EMAIL" --upload-file -
