import { Injectable } from '@nestjs/common';
import { Prisma, QUEUES } from '@qrprint/db';
import { AGENT_OFFLINE_AFTER_MS } from '@qrprint/shared';
import { AgentGateway } from '../agent/agent.gateway';
import { StreamLimits } from '../common/shop-limits';
import { config } from '../config';
import { PrismaService } from '../infra/prisma.service';
import { DashboardGateway } from '../shop/dashboard.gateway';

const DAY = 86_400_000;
const STARTED_AT = Date.now();

type Count = bigint | number | null;
const n = (v: Count | undefined) => Number(v ?? 0);

/** Platform-wide numbers for /admin. All day boundaries are Kathmandu days. */
@Injectable()
export class AdminStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly streams: StreamLimits,
    private readonly dashboards: DashboardGateway,
    private readonly agentSockets: AgentGateway,
  ) {}

  private get db() {
    return this.prisma.db;
  }

  async overview() {
    const now = new Date();
    const since30 = new Date(now.getTime() - 30 * DAY);
    const onlineSince = new Date(now.getTime() - AGENT_OFFLINE_AFTER_MS);

    const [shopCounts, signups7d, activeShops7d, totals, series, agents, failed7d, topShops, plans, pendingShops] = await Promise.all([
      this.db.shop.groupBy({ by: ['status'], _count: true }),
      this.db.shop.count({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY) } } }),
      this.db.order.findMany({ where: { releasedAt: { gte: new Date(now.getTime() - 7 * DAY) } }, distinct: ['shopId'], select: { shopId: true } }),
      // Orders sent to a printer (released), by Kathmandu day boundaries.
      this.db.$queryRaw<{ today: Count; d7: Count; d30: Count; paid30: Count; pages30: Count }[]>(Prisma.sql`
        WITH o AS (
          SELECT o.id, o.total_paisa, o.payment_status, (o.released_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kathmandu' AS local_at
          FROM orders o WHERE o.released_at >= ${since30}
        ), today AS (SELECT (now() AT TIME ZONE 'Asia/Kathmandu')::date AS d)
        SELECT COUNT(*) FILTER (WHERE local_at::date = (SELECT d FROM today)) AS today,
               COUNT(*) FILTER (WHERE local_at::date > (SELECT d FROM today) - 7) AS d7,
               COUNT(*) AS d30,
               SUM(total_paisa) FILTER (WHERE payment_status = 'paid') AS paid30,
               (SELECT SUM(f.billable_pages * f.copies) FROM order_files f JOIN o ON o.id = f.order_id WHERE f.status = 'done') AS pages30
        FROM o`),
      this.db.$queryRaw<{ day: string; orders: Count; paid: Count }[]>(Prisma.sql`
        WITH days AS (
          SELECT generate_series((now() AT TIME ZONE 'Asia/Kathmandu')::date - 29, (now() AT TIME ZONE 'Asia/Kathmandu')::date, interval '1 day')::date AS d
        ), o AS (
          SELECT ((o.released_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kathmandu')::date AS d, o.total_paisa, o.payment_status
          FROM orders o WHERE o.released_at >= ${new Date(now.getTime() - 31 * DAY)}
        )
        SELECT to_char(days.d, 'YYYY-MM-DD') AS day, COUNT(o.d) AS orders, COALESCE(SUM(o.total_paisa) FILTER (WHERE o.payment_status = 'paid'), 0) AS paid
        FROM days LEFT JOIN o ON o.d = days.d GROUP BY days.d ORDER BY days.d`),
      Promise.all([
        this.db.agent.count({ where: { revokedAt: null, tokenHash: { not: null } } }),
        this.db.agent.count({ where: { revokedAt: null, lastSeenAt: { gte: onlineSince } } }),
      ]),
      this.db.printEvent.count({ where: { event: 'failed', createdAt: { gte: new Date(now.getTime() - 7 * DAY) } } }),
      this.db.order.groupBy({ by: ['shopId'], where: { releasedAt: { gte: since30 } }, _count: true, orderBy: { _count: { shopId: 'desc' } }, take: 5 }),
      Promise.all([
        this.db.shop.count({ where: { status: 'active', plan: { not: 'free' }, planExpiresAt: { lt: now } } }),
        this.db.shop.count({ where: { status: 'active', plan: { not: 'free' }, planExpiresAt: { gte: now, lt: new Date(now.getTime() + 7 * DAY) } } }),
      ]),
      this.db.shop.findMany({ where: { status: 'pending' }, orderBy: { createdAt: 'asc' }, take: 10, include: { users: { where: { role: 'owner' }, take: 1, select: { name: true, phone: true } } } }),
    ]);

    const names = new Map(
      (await this.db.shop.findMany({ where: { id: { in: topShops.map((t) => t.shopId) } }, select: { id: true, name: true, slug: true } })).map((s) => [s.id, s]),
    );
    const t = totals[0];
    return {
      shops: {
        byStatus: Object.fromEntries(shopCounts.map((c) => [c.status, c._count])),
        total: shopCounts.reduce((sum, c) => sum + c._count, 0),
        signups7d,
        active7d: activeShops7d.length,
        planExpired: plans[0],
        planExpiringSoon: plans[1],
      },
      orders: { today: n(t?.today), last7d: n(t?.d7), last30d: n(t?.d30), paid30dPaisa: n(t?.paid30), pages30d: n(t?.pages30) },
      pcs: { paired: agents[0], online: agents[1] },
      failedPrints7d: failed7d,
      series: series.map((r) => ({ day: r.day, orders: n(r.orders), paidPaisa: n(r.paid) })),
      topShops: topShops.map((x) => ({ id: x.shopId, name: names.get(x.shopId)?.name ?? '?', slug: names.get(x.shopId)?.slug ?? '', orders30d: x._count })),
      pending: pendingShops.map((s) => ({ id: s.id, name: s.name, slug: s.slug, address: s.address, owner: s.users[0] ?? null, createdAt: s.createdAt })),
    };
  }

  async health() {
    const t0 = Date.now();
    await this.db.$queryRaw`SELECT 1`;
    const dbMs = Date.now() - t0;

    const [jobs, lastRuns, stored] = await Promise.all([
      this.db.$queryRaw<{ name: string; state: string; n: Count }[]>(Prisma.sql`
        SELECT name, state, COUNT(*) AS n FROM pgboss.job
        WHERE name NOT LIKE '__pgboss%' AND (state IN ('created', 'retry', 'active') OR created_on >= now() - interval '24 hours')
        GROUP BY name, state`),
      this.db.$queryRaw<{ name: string; last: Date | null }[]>(Prisma.sql`
        SELECT name, MAX(completed_on) AS last FROM pgboss.job WHERE state = 'completed' AND name NOT LIKE '__pgboss%' GROUP BY name`),
      this.db.orderFile.aggregate({ where: { storageKey: { not: null }, filesDeletedAt: null }, _count: true, _sum: { sizeBytes: true } }),
    ]);

    const queues = Object.values(QUEUES).map((name) => {
      const of = (state: string) => n(jobs.find((j) => j.name === name && j.state === state)?.n);
      return {
        name,
        waiting: of('created') + of('retry'),
        active: of('active'),
        failed24h: of('failed'),
        completed24h: of('completed'),
        lastCompletedAt: lastRuns.find((r) => r.name === name)?.last ?? null,
      };
    });
    // The expiry job runs every minute; if it hasn't finished in 3 minutes the worker is down or stuck.
    const expiry = queues.find((q) => q.name === QUEUES.expireOrders)?.lastCompletedAt;
    const workerAlive = !!expiry && Date.now() - new Date(expiry).getTime() < 3 * 60_000;
    const cleanup = queues.find((q) => q.name === QUEUES.cleanupFiles)?.lastCompletedAt;

    return {
      checkedAt: new Date(),
      api: {
        uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
        version: process.env.APP_VERSION || 'dev',
        node: process.version,
        memoryMb: Math.round(process.memoryUsage().rss / 1_048_576),
        environment: config.isProduction ? 'production' : 'development',
      },
      database: { ok: true, latencyMs: dbMs },
      worker: { alive: workerAlive, lastExpiryRun: expiry ?? null, lastCleanupRun: cleanup ?? null },
      queues,
      connections: { customerStreams: this.streams.total, dashboards: this.dashboards.connectionCount(), pcs: this.agentSockets.connectionCount() },
      storage: { filesStored: stored._count, bytesStored: stored._sum.sizeBytes ?? 0 },
      features: { webPush: !!config.vapid, errorReports: !!process.env.SENTRY_DSN, devRoutes: config.devRoutes },
    };
  }
}
