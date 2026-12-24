FROM node:26-alpine AS node

FROM node AS base
WORKDIR /app
# npm needs every workspace's package.json to read the lockfile.
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/client/package.json packages/client/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/browser/package.json apps/browser/
COPY apps/cli/package.json apps/cli/
COPY apps/vscode/package.json apps/vscode/

FROM base AS build
RUN npm ci --include-workspace-root -w @kavri/core -w @kavri/server -w @kavri/web
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build -w @kavri/core -w @kavri/server -w @kavri/web

FROM base AS deps
RUN npm ci --omit=dev -w @kavri/server

FROM node
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1 KAVRI_HOST=0.0.0.0 KAVRI_PORT=4170 KAVRI_DB=/data/kavri.sqlite KAVRI_BACKUPS=/backups
# The server never runs npm, which brings packages of its own with known vulnerabilities.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
COPY --from=deps /app ./
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -m 700 /data /backups /backup-copy && chown node:node /data /backups /backup-copy
USER node
VOLUME /data /backups
EXPOSE 4170
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD wget -q -O /dev/null http://127.0.0.1:4170/health
ENTRYPOINT ["node", "apps/server/dist/main.js"]
