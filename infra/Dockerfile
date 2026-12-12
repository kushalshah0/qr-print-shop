# One image for API, worker and migrations; docker compose picks the command.
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
# Only the workspaces this image runs: no Next.js/React (the web image has its own).
ARG WORKSPACES="-w @qrprint/shared -w @qrprint/db -w @qrprint/api -w @qrprint/worker --include-workspace-root"
RUN npm ci --no-audit --no-fund $WORKSPACES
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN npm run build -w @qrprint/shared -w @qrprint/db \
 && npm run build -w @qrprint/api -w @qrprint/worker \
 && npm prune --omit=dev --no-audit --no-fund $WORKSPACES

FROM node:22-bookworm-slim AS runtime
# openssl for Prisma, poppler-utils (pdftoppm) for PDF thumbnails.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates poppler-utils && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node
