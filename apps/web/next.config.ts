import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  // Monorepo: trace dependencies from the repo root so the standalone build includes @qrprint/shared.
  outputFileTracingRoot: path.join(__dirname, '../../'),
  // The shared package is plain CommonJS built by tsc; let Next bundle it like app code.
  transpilePackages: ['@qrprint/shared'],
  // Server-only error reporting (src/instrumentation.ts); loaded from node_modules, not bundled.
  serverExternalPackages: ['@sentry/node'],
  // Loaded by @sentry/node at runtime, so file tracing misses it.
  outputFileTracingIncludes: { '/*': ['../../node_modules/@sentry/server-runtime-injection/**/*'] },
  // The shop login moved from /dashboard/login; old bookmarks still work.
  redirects: async () => [{ source: '/dashboard/login', destination: '/login', permanent: true }],
};

export default config;
