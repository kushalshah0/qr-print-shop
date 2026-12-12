// Must stay first: error reporting hooks into http before anything else loads.
import './instrument';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { config } from './config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: true });
  app.setGlobalPrefix('api');
  // Behind Cloudflare/Caddy: rate limits must see the client IP, not the proxy's.
  app.set('trust proxy', 1);
  app.useBodyParser('json', { limit: '100kb' });
  app.enableCors({ origin: config.webOrigins, credentials: false });
  // Log slow requests and ones that never answered, so a hang shows up in the logs.
  const slow = new Logger('Slow');
  app.use((req: { method: string; originalUrl: string }, res: { on: (e: string, f: () => void) => void; writableFinished: boolean }, next: () => void) => {
    const start = Date.now();
    const done = (how: string) => {
      const ms = Date.now() - start;
      if (ms > 3000 && !req.originalUrl.includes('/events')) slow.warn(`${req.method} ${req.originalUrl} ${how} after ${ms} ms`);
    };
    res.on('finish', () => done('answered'));
    res.on('close', () => !res.writableFinished && done('closed unanswered'));
    next();
  });
  app.enableShutdownHooks();
  await app.listen(config.port);
  // Customer SSE streams and agent/dashboard sockets never end by themselves, so the HTTP
  // server's close() would wait forever and SIGTERM would hang (docker stop, deploys).
  // Drop them on shutdown (clients reconnect to the new process) and force exit as a backstop.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      app.getHttpServer().closeAllConnections();
      setTimeout(() => process.exit(0), 8000).unref();
    });
  }
  new Logger('Bootstrap').log(`API listening on :${config.port}`);
}

void bootstrap();
