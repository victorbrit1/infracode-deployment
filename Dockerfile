FROM node:24-alpine AS migrations

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev && npm cache clean --force

COPY --chown=node:node src/api ./src/api

ENV NODE_ENV=production
USER node

CMD ["./node_modules/.bin/sequelize-cli", "db:migrate", "--config", "src/api/config/config.cjs", "--migrations-path", "src/api/migrations"]

FROM node:24-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node src/api ./src/api
COPY --chown=node:node src/worker ./src/worker
COPY --chown=node:node src/monitoring ./src/monitoring
COPY --chown=node:node src/front ./src/front

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/api/server.js"]

FROM runtime AS worker
USER root
RUN apk add --no-cache git docker-cli docker-cli-buildx
RUN mkdir -p /runtime/proxy /app/workspaces && chown -R node:node /runtime /app/workspaces
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 CMD node src/worker/health.js
CMD ["node", "src/worker/index.js"]

# Preserva docker build . como imagem da API; o worker exige --target worker.
FROM runtime AS application
