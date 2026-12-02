// pm2 process list for VSL STAGING. Names are stg-* and ports 9801-9804 / 9000,
// so even if this ever ran on the wrong box it could not collide with the
// production vsl-* processes (8801-8804 / 8000).
const APP = '/home/ubuntu/apps/vsl-staging'

module.exports = {
  apps: [
    { name: 'stg-funnel-api',  cwd: `${APP}/funnel-backend`,     script: 'src/index.js' },
    { name: 'stg-admin-api',   cwd: `${APP}/admin-backend`,      script: 'src/index.js' },
    { name: 'stg-consult-api', cwd: `${APP}/199-funnel-backend`, script: 'src/index.js' },
    { name: 'stg-funnel2-api', cwd: `${APP}/funnel2-backend`,    script: 'src/index.js' },
    {
      name: 'stg-aibot-api',
      cwd: `${APP}/aibot-backend`,
      script: '.venv/bin/uvicorn',
      args: 'main:app --host 127.0.0.1 --port 9000 --workers 1',
      interpreter: 'none',
    },
  ].map((a) => ({ max_memory_restart: '400M', ...a })),
}
