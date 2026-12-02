#!/usr/bin/env bash
# One-time setup of a FRESH Ubuntu 24.04 box as VSL staging. Run as root:
#   sudo bash setup-server.sh
# Installs Node 24 + pm2, Postgres 16, nginx + certbot, python3.12-venv, creates
# the vsl_staging database/role, the app folder and the nginx site.
# Never run this on the production box.
set -euo pipefail

if [ -d /home/ubuntu/apps/vsl/admin-backend ]; then
  echo "This looks like the PRODUCTION box (/home/ubuntu/apps/vsl exists). Aborting." >&2
  exit 1
fi

APP_DIR=/home/ubuntu/apps/vsl-staging
DB_NAME=vsl_staging
DB_USER=vsl_stg
DB_PASS="$(openssl rand -hex 18)"

apt-get update -y
apt-get install -y curl ca-certificates gnupg rsync nginx certbot python3-certbot-nginx \
  python3.12-venv python3-pip apache2-utils postgresql-16 postgresql-client-16

# Node 24 (matches production v24.x) + pm2
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs
npm install -g pm2@7

# Postgres: local only, own role + database
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE ${DB_USER} PASSWORD '${DB_PASS}';
  END IF;
END \$\$;
SQL
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1 \
  || sudo -u postgres createdb -O "${DB_USER}" "${DB_NAME}"

mkdir -p "$APP_DIR"
chown -R ubuntu:ubuntu /home/ubuntu/apps

# nginx site (HTTP first; certbot adds HTTPS once DNS points here)
cp "$(dirname "$0")/nginx-staging.conf" /etc/nginx/sites-available/vsl-staging
ln -sf /etc/nginx/sites-available/vsl-staging /etc/nginx/sites-enabled/vsl-staging
rm -f /etc/nginx/sites-enabled/default
if [ ! -f /etc/nginx/.htpasswd-staging ]; then
  STG_PASS="$(openssl rand -hex 8)"
  htpasswd -bc /etc/nginx/.htpasswd-staging staging "$STG_PASS"
  echo "Funnel basic-auth: user 'staging' / password '$STG_PASS'"
fi
nginx -t && systemctl reload nginx

# pm2 on boot as ubuntu
env PATH="$PATH:/usr/bin" pm2 startup systemd -u ubuntu --hp /home/ubuntu >/dev/null

echo
echo "==== staging box ready ===="
echo "DATABASE_URL=postgres://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}"
echo "(put that in each backend .env; it is not stored anywhere else)"
