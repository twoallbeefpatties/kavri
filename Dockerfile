FROM node:24-alpine AS base
WORKDIR /app
# npm needs every workspace's package.json to read the lockfile.
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/client/package.json packages/client/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY apps/vscode/package.json apps/vscode/

FROM base AS build
RUN npm ci --include-workspace-root -w @tymora/core -w @tymora/server -w @tymora/web
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build -w @tymora/core -w @tymora/server -w @tymora/web

FROM base
ENV NODE_ENV=production NODE_NO_WARNINGS=1 TYMORA_HOST=0.0.0.0 TYMORA_PORT=4170 TYMORA_DB=/data/tymora.sqlite TYMORA_BACKUPS=/backups
RUN npm ci --omit=dev -w @tymora/server && npm cache clean --force
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -m 700 /data /backups && chown node:node /data /backups
USER node
VOLUME /data /backups
EXPOSE 4170
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD wget -q -O /dev/null http://127.0.0.1:4170/health
ENTRYPOINT ["node", "apps/server/dist/main.js"]
