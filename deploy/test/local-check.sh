#!/bin/sh
# The staging kit's local check (M2-13), on a developer machine with Docker (Windows with Git
# Bash, or Linux). It starts deploy/docker-compose.prod.yml as its own project
# (machinecare-check) with made-up secrets in a temporary folder and Caddy's internal
# certificates, then checks:
#   1. the stack starts; migrations, the bucket and the staging demo command work
#   2. the app host serves the web app and the API; demo sign-in works; nothing else is published
#   3. the files host refuses unsigned, listing and other-bucket requests; signed links work
#   4. a database backup and a restore (pgBackRest, back to the end of the backup)
#   5. a file backup and a restore (backup.sh files, restore-files.sh)
# Usage: sh deploy/test/local-check.sh [work folder]. KEEP=1 leaves the stack running.
# It never reads the repository's .env and never touches other Docker projects.
set -eu
repo="$(cd "$(dirname "$0")/../.." && pwd)"
work="${1:-$(mktemp -d)}"
mkdir -p "$work"
work="$(cd "$work" && pwd)"
# Docker on Windows wants C:/... paths.
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
secrets="$work/secrets"
backups="$work/backups"
mkdir -p "$secrets" "$backups/pgbackrest" "$backups/files" "$work/bin"
# The same folders as Windows programs (Docker, curl, node) see them.
nwork="$(native "$work")"
nsecrets="$(native "$secrets")"

export COMPOSE_PROJECT_NAME=machinecare-check
# Git Bash on Windows: pass /paths to Docker unchanged.
export MSYS_NO_PATHCONV=1
export ENV_FILE="$nwork/env.server"
compose="docker compose -f $(native "$repo")/deploy/docker-compose.prod.yml --env-file $ENV_FILE"
app=app.machinecare.test
files=files.machinecare.test
port=18443
bucket=machinecare-files
failures=0
pass() { echo "  PASS $1"; }
fail() { echo "  FAIL $1"; failures=$((failures + 1)); }
expect() { # expect <description> <wanted HTTP status> <curl arguments...>
  what="$1"; want="$2"; shift 2
  got="$(curl -sk -o "$nwork/curl.out" -w '%{http_code}' "$@" || true)"
  if [ "$got" = "$want" ]; then pass "$what ($got)"; else
    fail "$what: got $got, wanted $want"
    head -c 400 "$nwork/curl.out" 2>/dev/null | tr -d '
' | sed 's/^/       /'; echo
  fi
}
on() { printf -- '--resolve\n%s:%s:127.0.0.1\n' "$1" "$port"; }

echo "Work folder: $work"
echo "0. Made-up secrets and settings (never printed)."
hex() { openssl rand -hex "$1"; }
put() { [ -s "$secrets/$1" ] || printf '%s' "$2" > "$secrets/$1"; }
put postgres_password "$(hex 32)"
for role in mc_owner mc_app mc_auth mc_platform mc_dispatch; do put "${role}_password" "$(hex 32)"; done
put auth_email_keys "k1:$(openssl rand -base64 32)"
put s3_access_key_id "$(hex 16)"
put s3_secret_access_key "$(hex 32)"
put pgbackrest_cipher_pass "$(hex 32)"
put staging_demo_password "$(hex 12)"
put staging_demo_tes_admin_password "$(hex 12)"
# As server-setup.sh writes it.
S3_ID_VALUE="$(cat "$secrets/s3_access_key_id")"
S3_KEY_VALUE="$(cat "$secrets/s3_secret_access_key")"
cat > "$secrets/seaweedfs-s3.json" <<JSON
{
  "identities": [
    {
      "name": "machinecare",
      "credentials": [
        { "accessKey": "$S3_ID_VALUE", "secretKey": "$S3_KEY_VALUE" }
      ],
      "actions": ["Read", "Write", "List", "Tagging"]
    }
  ]
}
JSON
cat > "$ENV_FILE" <<ENV
APP_ENV=staging
APP_HOST=$app
FILES_HOST=$files
TLS_MODE=internal
SMTP_HOST=smtp.invalid
SMTP_PORT=587
SMTP_TLS=starttls
SMTP_FROM='MachineCare <no-reply@machinecare.test>'
ALERT_EMAIL=alerts@machinecare.test
OFFSITE_TARGET=
ALLOW_ADMIN_WITHOUT_MFA=true
SECRETS_DIR=$(native "$secrets")
BACKUP_DIR=$(native "$backups")
HTTP_PORT=18080
HTTPS_PORT=$port
ENV

# age and zstd for the file backup, from a small image when the machine has none (Windows).
if ! command -v age >/dev/null 2>&1 || ! command -v zstd >/dev/null 2>&1; then
  printf 'FROM alpine:3.22\nRUN apk add --no-cache age zstd\n' | docker build -q -t machinecare-check-tools - >/dev/null
  for tool in age age-keygen zstd; do
    {
      echo '#!/bin/sh'
      echo "# $tool from the machinecare-check-tools image; the secrets folder is /secrets there."
      echo "p='$(native "$secrets")'"
      echo 'for a; do shift; case "$a" in "$p"/*) a="/secrets/${a#"$p"/}" ;; esac; set -- "$@" "$a"; done'
      echo "exec docker run --rm -i -v \"\$p:/secrets\" machinecare-check-tools $tool \"\$@\""
    } > "$work/bin/$tool"
    chmod +x "$work/bin/$tool"
  done
  PATH="$work/bin:$PATH"
fi
if [ ! -s "$secrets/backup_age_identity" ]; then
  age-keygen 2>/dev/null > "$secrets/backup_age_identity"
  age-keygen -y "$(native "$secrets")/backup_age_identity" > "$secrets/backup_age_recipient"
fi

echo "1. Build and start."
# A clean start: this check's own project only, never another one.
$compose --profile tools down -v >/dev/null 2>&1 || true
$compose --profile tools build -q
$compose up -d --wait postgres redis seaweedfs
$compose run --rm -T tools >/dev/null 2>&1 || true
[ "$($compose exec -T -u postgres postgres psql -X -q -t -A -d machinecare -c "SELECT count(*) > 0 FROM _prisma_migrations WHERE finished_at IS NOT NULL" 2>/dev/null)" = "t" ] \
  && pass "migrations as mc_owner" || fail "migrations"
roles="$($compose exec -T -u postgres postgres psql -X -q -t -A -d machinecare -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mc\_%' AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)" 2>/dev/null)"
[ "$roles" = "0" ] && pass "no app role is a superuser or has BYPASSRLS, CREATEDB or CREATEROLE (architecture 9.1)" \
  || fail "role attributes ($roles roles with extra rights)"
dbs="$($compose exec -T -u postgres postgres psql -X -q -t -A -d postgres -c "SELECT count(*) FROM pg_database WHERE datname IN ('machinecare_test', 'machinecare_shadow')" 2>/dev/null)"
[ "$dbs" = "0" ] && pass "no test or shadow database on the server" || fail "test or shadow database exists"
$compose exec -T seaweedfs sh -c "echo 's3.bucket.create -name $bucket' | weed shell" >/dev/null \
  && pass "bucket created" || fail "bucket"
$compose up -d --wait && pass "every service healthy" || fail "stack start"
$compose run --rm -T tools node dist/common/db/seed/run-staging-demo.js >/dev/null \
  && pass "staging demo command on APP_ENV=staging" || fail "staging demo command"
if $compose run --rm -T -e APP_ENV=production tools node dist/common/db/seed/run-staging-demo.js >/dev/null 2>&1; then
  fail "demo command ran on APP_ENV=production"
else
  pass "demo command refused on APP_ENV=production"
fi

echo "2. App host, and nothing else published."
# shellcheck disable=SC2046
expect "web app" 200 $(on $app) "https://$app:$port/"
# shellcheck disable=SC2046
expect "a deep link falls back to the app" 200 $(on $app) "https://$app:$port/machines"
# shellcheck disable=SC2046
expect "API health" 200 $(on $app) "https://$app:$port/api/v1/health"
# shellcheck disable=SC2046
expect "demo sign-in" 200 $(on $app) -X POST -H 'Content-Type: application/json' \
  -H "Origin: https://$app" \
  --data "{\"email\":\"admin@acme.seed.test\",\"password\":\"$(cat "$secrets/staging_demo_password")\"}" \
  "https://$app:$port/api/v1/auth/sign-in"
# shellcheck disable=SC2046
expect "HTTP redirects to HTTPS" 308 --resolve "$app:18080:127.0.0.1" "http://$app:18080/"
published="$($compose ps --format '{{.Service}} {{.Publishers}}' | grep -v '^proxy' | grep -c '0.0.0.0\|127.0.0.1\|::' || true)"
[ "$published" = "0" ] && pass "only the proxy publishes ports" || fail "$published other services publish ports"

echo "3. Files host."
signer="$(native "$repo")/deploy/test/presign.mjs"
endpoint="https://$files:$port"
key="00000000-0000-4000-8000-000000000001/$(hex 16)"
printf 'MachineCare file before the backup' > "$work/object.txt"
put_url="$(node "$signer" "$nsecrets" "$endpoint" $bucket "$key" put "$(wc -c < "$work/object.txt")")"
get_url="$(node "$signer" "$nsecrets" "$endpoint" $bucket "$key" get)"
# shellcheck disable=SC2046
expect "signed upload" 200 $(on $files) -X PUT -H 'Content-Type: text/plain' --data-binary "@$nwork/object.txt" "$put_url"
# shellcheck disable=SC2046
expect "signed download" 200 $(on $files) "$get_url"
# shellcheck disable=SC2046
expect "unsigned download" 403 $(on $files) "$endpoint/$bucket/$key"
# shellcheck disable=SC2046
expect "unsigned upload" 403 $(on $files) -X PUT --data-binary "@$nwork/object.txt" "$endpoint/$bucket/$key"
# shellcheck disable=SC2046
expect "bucket listing" 403 $(on $files) "$endpoint/$bucket"
# shellcheck disable=SC2046
expect "bucket listing with a slash" 403 $(on $files) "$endpoint/$bucket/"
# shellcheck disable=SC2046
expect "bucket listing, list-type=2" 403 $(on $files) "$endpoint/$bucket?list-type=2"
# shellcheck disable=SC2046
expect "list of buckets" 403 $(on $files) "$endpoint/"
# shellcheck disable=SC2046
expect "a folder, signed" 403 $(on $files) "$(node "$signer" "$nsecrets" "$endpoint" $bucket "00000000-0000-4000-8000-000000000001/" get)"
# shellcheck disable=SC2046
expect "another bucket" 403 $(on $files) "$endpoint/other-bucket/$key"
# shellcheck disable=SC2046
expect "delete, even signed" 403 $(on $files) -X DELETE "$get_url"
tampered="$(printf '%s' "$get_url" | sed 's/X-Amz-Signature=./X-Amz-Signature=0/')"
# shellcheck disable=SC2046
expect "a changed signature" 403 $(on $files) "$tampered"

echo "4. Database backup and restore."
psql() { $compose exec -T -u postgres postgres psql -X -q -t -A -d machinecare -c "$1"; }
psql "CREATE TABLE public.restore_check (note text); INSERT INTO public.restore_check VALUES ('before the backup');" >/dev/null
sh "$(native "$repo")/deploy/backup/backup.sh" full >/dev/null 2>&1 && pass "backup.sh full (pgBackRest, then check)" || fail "backup.sh full"
psql "DROP TABLE public.restore_check;" >/dev/null
sh "$(native "$repo")/deploy/backup/restore-db.sh" immediate >/dev/null 2>&1 && pass "restore-db.sh to the end of the backup" || fail "restore-db.sh"
[ "$(psql 'SELECT note FROM public.restore_check' 2>/dev/null)" = "before the backup" ] \
  && pass "the dropped table is back" || fail "restored data"
[ "$(psql 'SELECT count(*) > 0 FROM app.tenants' 2>/dev/null)" = "t" ] \
  && pass "demo tenants are back" || fail "demo tenants after the restore"
psql "DROP TABLE public.restore_check;" >/dev/null
# After a restore pgBackRest needs a new full backup on the new timeline; the WAL archive works.
sh "$(native "$repo")/deploy/backup/backup.sh" full >/dev/null 2>&1 && pass "a full backup after the restore" || fail "backup after the restore"

echo "5. File backup and restore."
sh "$(native "$repo")/deploy/backup/backup.sh" files >/dev/null 2>&1 && pass "backup.sh files (encrypted with age)" || fail "backup.sh files"
printf 'Changed after the backup' > "$work/object2.txt"
put2_url="$(node "$signer" "$nsecrets" "$endpoint" $bucket "$key" put "$(wc -c < "$work/object2.txt")")"
# shellcheck disable=SC2046
curl -sk -o "$nwork/curl.out" $(on $files) -X PUT -H 'Content-Type: text/plain' --data-binary "@$nwork/object2.txt" "$put2_url"
latest="$(ls "$backups/files"/seaweedfs-*.tar.zst.age | tail -1)"
sh "$(native "$repo")/deploy/backup/restore-files.sh" "$(native "$latest")" >/dev/null 2>&1 && pass "restore-files.sh" || fail "restore-files.sh"
# shellcheck disable=SC2046
body="$(curl -sk $(on $files) "$get_url" || true)"
[ "$body" = "MachineCare file before the backup" ] && pass "the file has its content from before the backup" \
  || fail "restored file content"

if [ "${KEEP:-}" != "1" ]; then
  $compose --profile tools down -v >/dev/null 2>&1
fi
echo
if [ "$failures" -eq 0 ]; then echo "Local check passed."; else echo "Local check: $failures failed."; exit 1; fi
