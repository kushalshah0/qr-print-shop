import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type ShopStatus } from '@qrprint/db';
import { AGENT_OFFLINE_AFTER_MS, isAgentOnline, planState, TRIAL_DAYS, type AdminShopListQuery, type AdminShopStatusInput, type AdminShopUpdateInput } from '@qrprint/shared';
import { Actor, AuditService } from '../accounts/audit.service';
import { ShopUsersService } from '../accounts/shop-users.service';
import { AgentsService } from '../agent/agents.service';
import { shopStatusMessage, SessionsService } from '../auth/sessions.service';
import { config } from '../config';
import { PrismaService } from '../infra/prisma.service';

const PAGE_SIZE = 25;
const DAY = 86_400_000;

/** Which status each admin action moves a shop from, and to. */
const STATUS_MOVES: Record<AdminShopStatusInput['action'], { from: ShopStatus[]; to: ShopStatus }> = {
  approve: { from: ['pending', 'rejected'], to: 'active' },
  reject: { from: ['pending'], to: 'rejected' },
  suspend: { from: ['active'], to: 'suspended' },
  reactivate: { from: ['suspended'], to: 'active' },
};
const PAST: Record<AdminShopStatusInput['action'], string> = { approve: 'approved', reject: 'rejected', suspend: 'suspended', reactivate: 'reactivated' };

@Injectable()
export class AdminShopsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly users: ShopUsersService,
    private readonly agents: AgentsService,
  ) {}

  private get db() {
    return this.prisma.db;
  }

  async list(q: AdminShopListQuery) {
    const where: Prisma.ShopWhereInput = {};
    if (q.status !== 'all') where.status = q.status;
    if (q.q) {
      const term = q.q;
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { slug: { contains: term.toLowerCase() } },
        { address: { contains: term, mode: 'insensitive' } },
        { users: { some: { phone: { contains: term.replace(/\s+/g, '') } } } },
      ];
    }
    const since = new Date(Date.now() - 30 * DAY);
    const onlineSince = new Date(Date.now() - AGENT_OFFLINE_AFTER_MS);
    const [shops, total, counts] = await Promise.all([
      this.db.shop.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (q.page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: {
          users: { where: { role: 'owner' }, orderBy: { createdAt: 'asc' }, take: 1, select: { name: true, phone: true } },
          _count: { select: { agents: { where: { revokedAt: null, lastSeenAt: { gte: onlineSince } } } } },
        },
      }),
      this.db.shop.count({ where }),
      this.db.shop.groupBy({ by: ['status'], _count: true }),
    ]);
    const ids = shops.map((s) => s.id);
    const activity = ids.length
      ? await this.db.order.groupBy({ by: ['shopId'], where: { shopId: { in: ids }, releasedAt: { gte: since } }, _count: true, _max: { releasedAt: true } })
      : [];
    const byShop = new Map(activity.map((a) => [a.shopId, a]));
    return {
      page: q.page,
      pageSize: PAGE_SIZE,
      total,
      statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count])) as Partial<Record<ShopStatus, number>>,
      items: shops.map((s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        address: s.address,
        status: s.status,
        plan: s.plan,
        planExpiresAt: s.planExpiresAt,
        planState: planState(s.plan, s.planExpiresAt),
        owner: s.users[0] ?? null,
        pcsOnline: s._count.agents,
        orders30d: byShop.get(s.id)?._count ?? 0,
        lastOrderAt: byShop.get(s.id)?._max.releasedAt ?? null,
        createdAt: s.createdAt,
      })),
    };
  }

  async detail(id: string) {
    const shop = await this.db.shop.findUnique({ where: { id }, include: { priceRules: true, qrCodes: { select: { id: true, label: true, enabled: true } } } });
    if (!shop) throw new NotFoundException('This shop was not found.');
    const since = new Date(Date.now() - 30 * DAY);
    const [users, agents, orders, stats, recentActivity] = await Promise.all([
      this.users.list(id),
      this.db.agent.findMany({ where: { shopId: id, revokedAt: null }, orderBy: { createdAt: 'asc' } }),
      this.db.order.findMany({
        where: { shopId: id, status: { not: 'draft' } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: { files: { select: { billablePages: true, copies: true, status: true } } },
      }),
      this.db.$queryRaw<{ orders: bigint; paid: bigint | null; pages: bigint | null; failed: bigint }[]>(Prisma.sql`
        SELECT COUNT(*) AS orders,
               SUM(o.total_paisa) FILTER (WHERE o.payment_status = 'paid') AS paid,
               (SELECT SUM(f.billable_pages * f.copies) FROM order_files f JOIN orders o2 ON o2.id = f.order_id
                 WHERE o2.shop_id = ${id}::uuid AND o2.released_at >= ${since} AND f.status = 'done') AS pages,
               (SELECT COUNT(*) FROM print_events e JOIN order_files f ON f.id = e.order_file_id JOIN orders o3 ON o3.id = f.order_id
                 WHERE o3.shop_id = ${id}::uuid AND e.event = 'failed' AND e.created_at >= ${since}) AS failed
        FROM orders o WHERE o.shop_id = ${id}::uuid AND o.released_at >= ${since}`),
      this.audit.list({ shopId: id }, 1, 15),
    ]);
    const s = stats[0];
    return {
      shop: {
        id: shop.id,
        name: shop.name,
        slug: shop.slug,
        address: shop.address,
        phone: shop.phone,
        status: shop.status,
        statusReason: shop.statusReason,
        loginMessage: shopStatusMessage(shop.status, shop.statusReason),
        isOpen: shop.isOpen,
        plan: shop.plan,
        planExpiresAt: shop.planExpiresAt,
        planState: planState(shop.plan, shop.planExpiresAt),
        adminNotes: shop.adminNotes,
        activatedAt: shop.activatedAt,
        createdAt: shop.createdAt,
        shopUrl: `${config.webUrl}/s/${shop.slug}`,
        allowPayAtPickup: shop.allowPayAtPickup,
        payAtPickupLimitPaisa: shop.payAtPickupLimitPaisa,
        prices: shop.priceRules.map((r) => ({ colorMode: r.colorMode, sides: r.sides, pricePerPagePaisa: r.pricePerPagePaisa })),
        minOrderPaisa: Math.max(0, ...shop.priceRules.map((r) => r.minOrderPaisa)),
        qrCodes: shop.qrCodes,
      },
      stats30d: { orders: Number(s?.orders ?? 0), paidPaisa: Number(s?.paid ?? 0), pages: Number(s?.pages ?? 0), failedPrints: Number(s?.failed ?? 0) },
      users,
      agents: agents.map((a) => ({
        id: a.id,
        deviceName: a.deviceName,
        version: a.version,
        online: isAgentOnline(a.lastSeenAt),
        lastSeenAt: a.lastSeenAt,
        printers: Array.isArray(a.printers) ? (a.printers as { name: string }[]).map((p) => p.name) : [],
        paired: !!a.tokenHash,
      })),
      // Metadata only, like the shop's own board: no file names or contents.
      recentOrders: orders.map((o) => ({
        id: o.id,
        pickupCode: o.pickupCode,
        status: o.status,
        paymentStatus: o.paymentStatus,
        paymentMethod: o.paymentMethod,
        totalPaisa: o.totalPaisa,
        files: o.files.length,
        pages: o.files.reduce((n, f) => n + f.billablePages * f.copies, 0),
        createdAt: o.createdAt,
      })),
      activity: recentActivity.items,
    };
  }

  async update(actor: Actor, id: string, input: AdminShopUpdateInput) {
    const shop = await this.db.shop.findUnique({ where: { id } });
    if (!shop) throw new NotFoundException('This shop was not found.');
    try {
      await this.db.shop.update({
        where: { id },
        data: {
          name: input.name,
          slug: input.slug,
          address: input.address,
          phone: input.phone,
          plan: input.plan,
          // A date means "valid through the end of that day" in Kathmandu.
          planExpiresAt: input.planExpiresAt === undefined ? undefined : input.planExpiresAt === null ? null : new Date(`${input.planExpiresAt}T23:59:59+05:45`),
          adminNotes: input.adminNotes,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException('That web address is taken by another shop.');
      throw err;
    }
    // Notes are internal and can be long: log that they changed, not the text.
    const { adminNotes, ...logged } = input;
    const details: Record<string, unknown> = { ...logged };
    if (adminNotes !== undefined) details.notesChanged = true;
    if (input.slug && input.slug !== shop.slug) details.previousSlug = shop.slug;
    await this.audit.record(actor, { action: input.plan || input.planExpiresAt !== undefined ? 'shop.plan_changed' : 'shop.updated', shopId: id, targetType: 'shop', targetId: id, details });
    return this.detail(id);
  }

  async setStatus(actor: Actor, id: string, input: AdminShopStatusInput) {
    const shop = await this.db.shop.findUnique({ where: { id } });
    if (!shop) throw new NotFoundException('This shop was not found.');
    const move = STATUS_MOVES[input.action];
    if (!move.from.includes(shop.status)) {
      throw new ConflictException(`This shop is ${shop.status}, so it can't be ${PAST[input.action]}.`);
    }
    const now = new Date();
    const firstActivation = move.to === 'active' && !shop.activatedAt;
    const updated = await this.db.shop.updateMany({
      // Conditional on the status read, so two admins acting at once don't both apply.
      where: { id, status: shop.status },
      data: {
        status: move.to,
        statusReason: move.to === 'active' ? null : input.reason,
        activatedAt: firstActivation ? now : undefined,
        // The trial starts when the shop is approved, not when it signed up.
        planExpiresAt: firstActivation && shop.plan === 'trial' ? new Date(now.getTime() + TRIAL_DAYS * DAY) : undefined,
      },
    });
    if (updated.count === 0) throw new ConflictException('This shop just changed. Reload and try again.');
    this.sessions.forgetShop(id, move.to === 'active' ? undefined : (shopStatusMessage(move.to, input.reason ?? null) ?? undefined));
    await this.audit.record(actor, { action: `shop.${PAST[input.action]}`, shopId: id, targetType: 'shop', targetId: id, details: { from: shop.status, to: move.to, reason: input.reason } });
    return this.detail(id);
  }

  /** Remove a shop PC (lost or replaced): its token stops working at once. */
  async revokeAgent(actor: Actor, agentId: string) {
    const agent = await this.db.agent.findUnique({ where: { id: agentId } });
    if (!agent || agent.revokedAt) throw new NotFoundException('This PC was not found.');
    await this.agents.revoke(agent.shopId, agentId);
    await this.audit.record(actor, { action: 'agent.removed', shopId: agent.shopId, targetType: 'agent', targetId: agentId, details: { deviceName: agent.deviceName } });
  }
}
