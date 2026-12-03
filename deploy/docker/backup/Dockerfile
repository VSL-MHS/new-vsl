# Nightly VSL database backup (same rules as the old server's ~/vsl-db-backup/backup.mjs):
# pg_dump (read-only) → /backups (7 days) → S3 db-backups/ (SSE, 30 days).
# Postgres 16 image so pg_dump matches the database version exactly.
FROM postgres:16
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends nodejs npm ca-certificates >/dev/null \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /backup
RUN npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund @aws-sdk/client-s3@3 >/dev/null
COPY backup.mjs .
ENTRYPOINT ["node", "/backup/backup.mjs"]
