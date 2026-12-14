# Multi-stage Production Dockerfile for NebulaLoom Organization OS & Central Hub
FROM node:22-bookworm-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY plugins ./plugins
COPY apps/web ./apps/web
COPY apps/desktop/package.json ./apps/desktop/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json

RUN pnpm install --frozen-lockfile --filter=!@nebulaloom/desktop --filter=!@nebulaloom/mobile && pnpm build

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ARG NEBULALOOM_VERSION=""

RUN corepack enable && corepack prepare pnpm@11.9.0 --activate \
  && mkdir -p /data/pgdata /data/blobs /data/hub-pgdata \
  && chown -R node:node /data /app

ENV NODE_ENV=production
ENV NEBULALOOM_VERSION=${NEBULALOOM_VERSION}
ENV NEBULALOOM_HOST=0.0.0.0
ENV NEBULALOOM_PORT=3100
ENV NEBULALOOM_DATA_DIR=/data/pgdata
ENV NEBULALOOM_BLOB_DIR=/data/blobs
ENV NEBULALOOM_STORAGE_DRIVER=auto
ENV NEBULALOOM_WORKER_SANDBOX=true
ENV NEBULALOOM_TELEMETRY_ENABLED=false

COPY --chown=node:node package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --chown=node:node apps/web/package.json ./apps/web/package.json
COPY --chown=node:node apps/desktop/package.json ./apps/desktop/package.json
COPY --chown=node:node apps/mobile/package.json ./apps/mobile/package.json
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/plugins ./plugins
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist

# Install lean runtime dependencies only (skips browser/desktop/mobile shells & devDependencies)
RUN pnpm install --prod --frozen-lockfile --filter=!@nebulaloom/web --filter=!@nebulaloom/desktop --filter=!@nebulaloom/mobile \
  && chown -R node:node /app

USER node

VOLUME ["/data"]
EXPOSE 3100 3200

HEALTHCHECK --interval=20s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.NEBULALOOM_PORT||3100)+'/api/ready').then(r=>r.ok?r.json():Promise.reject()).then(d=>process.exit(d&&d.ready===true?0:1)).catch(()=>process.exit(1))"

CMD ["node", "packages/server/dist/cli.js"]
