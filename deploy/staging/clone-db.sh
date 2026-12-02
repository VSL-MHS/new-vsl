#!/usr/bin/env bash
# Refresh staging data from production (run on your Mac, tunnel to prod DB up):
#   ./clone-db.sh <staging-ip> <ssh-key.pem>
# 1. pg_dump of prod vsl_funnel — READ-ONLY on production, through the local tunnel
# 2. upload to the staging box, drop + recreate vsl_staging, restore
# 3. run scrub.sql there (fake phones, no names/emails/messages/keys)
set -euo pipefail
cd "$(dirname "$0")"

HOST="${1:?usage: clone-db.sh <staging-ip> <ssh-key.pem>}"
KEY="${2:?pass the staging box ssh key (.pem) as the 2nd argument}"
PROD_URL="$(grep '^DATABASE_URL=' ../../admin-backend/.env | cut -d= -f2-)"
DUMP="${TMPDIR:-/tmp}/vsl_prod_$(date +%Y%m%d-%H%M%S).dump"

if [ "$HOST" = "3.7.61.33" ]; then echo "That is the PRODUCTION box. Aborting." >&2; exit 1; fi

echo "→ dumping production (read-only)…"
pg_dump --format=custom --no-owner --no-privileges -d "$PROD_URL" -f "$DUMP"
ls -lh "$DUMP"

echo "→ uploading to staging…"
scp -i "$KEY" -q "$DUMP" scrub.sql "ubuntu@$HOST:/tmp/"

echo "→ restoring into vsl_staging and scrubbing…"
ssh -i "$KEY" "ubuntu@$HOST" "set -euo pipefail
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='vsl_staging' AND pid<>pg_backend_pid();\" >/dev/null
  sudo -u postgres dropdb --if-exists vsl_staging
  sudo -u postgres createdb -O vsl_stg vsl_staging
  sudo -u postgres pg_restore --no-owner --role=vsl_stg -d vsl_staging /tmp/$(basename "$DUMP") || true
  sudo -u postgres psql -d vsl_staging -c 'ALTER SCHEMA public OWNER TO vsl_stg;' >/dev/null
  sudo -u postgres psql -d vsl_staging -v ON_ERROR_STOP=1 -f /tmp/scrub.sql
  rm -f /tmp/$(basename "$DUMP") /tmp/scrub.sql"

rm -f "$DUMP"
echo "✓ staging data refreshed (scrubbed)"
