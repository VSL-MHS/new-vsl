# One image recipe for every VSL Node backend (admin, consult/₹199, ₹50 funnel, funnel2).
# Built with the backend's own folder as the build context, e.g.
#   build: { context: ../app/admin-backend, dockerfile: ../../docker/node.Dockerfile }
# Settings (.env) are NOT baked in — compose passes them at run time.
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

# Dependencies first, so a code-only change reuses this layer.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY . .
# Never ship a settings file inside the image.
RUN rm -f .env .env.* && mkdir -p logs adfarmer-data uploads && chown -R node:node /app

USER node
CMD ["node", "src/index.js"]
