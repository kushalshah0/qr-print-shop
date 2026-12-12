# Next.js customer app and dashboard (standalone output).
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
# Only what the web build needs: not the API's or worker's packages (NestJS, sharp, Prisma, ...).
RUN npm ci --no-audit --no-fund -w @qrprint/shared -w @qrprint/web --include-workspace-root
COPY packages/shared packages/shared
COPY apps/web apps/web
# Baked into the browser bundle at build time.
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ARG NEXT_PUBLIC_DEV_TOOLS=false
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_DEV_TOOLS=$NEXT_PUBLIC_DEV_TOOLS NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w @qrprint/shared && npm run build -w @qrprint/web

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
# sw.js (web push) and other files served from the site root.
COPY --from=build /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
