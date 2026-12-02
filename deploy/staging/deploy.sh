#!/usr/bin/env bash
# Ship this repo's current code to STAGING (never production):
#   ./deploy.sh <staging-ip> <ssh-key.pem>
# rsync code (no node_modules / .env / dist / .venv), install deps, build the
# frontends against the staging API, (re)start the stg-* pm2 processes.
set -euo pipefail
cd "$(dirname "$0")/../.."

HOST="${1:?usage: deploy.sh <staging-ip> <ssh-key.pem>}"
KEY="${2:?pass the staging box ssh key (.pem) as the 2nd argument}"
APP=/home/ubuntu/apps/vsl-staging
if [ "$HOST" = "3.7.61.33" ]; then echo "That is the PRODUCTION box. Aborting." >&2; exit 1; fi

APPS="admin-backend admin-frontend funnel-backend funnel-frontend 199-funnel-backend 199-funnel-frontend funnel2-backend funnel2-frontend aibot-backend"
for a in $APPS; do
  rsync -az --delete -e "ssh -i $KEY" \
    --exclude node_modules --exclude dist --exclude .venv --exclude '.env*' --exclude '__pycache__' \
    --exclude '.pytest_cache' --exclude '*.bak*' --exclude '_*.mjs' --exclude '_*.json' --exclude 'mhs-*.json' \
    --exclude uploads \
    "$a/" "ubuntu@$HOST:$APP/$a/"
done
scp -i "$KEY" -q deploy/staging/ecosystem.staging.cjs "ubuntu@$HOST:$APP/"

ssh -i "$KEY" "ubuntu@$HOST" "set -euo pipefail
  cd $APP
  for b in admin-backend funnel-backend 199-funnel-backend funnel2-backend; do
    [ -f \$b/.env ] || { echo \"missing \$b/.env — copy it from deploy/staging/env first\"; exit 1; }
    npm --prefix \$b ci --omit=dev --no-audit --no-fund
  done
  for f in admin-frontend funnel-frontend 199-funnel-frontend funnel2-frontend; do
    npm --prefix \$f ci --no-audit --no-fund && npm --prefix \$f run build
  done
  [ -d aibot-backend/.venv ] || python3.12 -m venv aibot-backend/.venv
  aibot-backend/.venv/bin/pip install -q -r aibot-backend/requirements.txt
  pm2 startOrReload ecosystem.staging.cjs --update-env
  pm2 save
  sleep 5; pm2 ls"
echo "✓ deployed to staging $HOST"
