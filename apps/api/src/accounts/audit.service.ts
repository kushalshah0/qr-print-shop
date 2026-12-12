import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@qrprint/db';
import { PrismaService } from '../infra/prisma.service';

/** Who did something: an admin, a shop login, or a sign-up from the public page. */
export interface Actor {
  kind: 'admin' | 'shop' | 'signup';
  id?: string;
  name: string;
}

export interface AuditEntry {
  action: string;
  shopId?: string | null;
  targetType?: string;
  targetId?: string;
  details?: Record<string, unknown>;
}

/**
 * The activity log shown in /admin: approvals, suspensions, logins added or reset, plan changes.
 * Never holds passwords or file contents. A failed write is logged, not thrown: the action
 * itself already happened.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(actor: Actor, entry: AuditEntry, tx?: Prisma.TransactionClient): Promise<void> {
    const db = tx ?? this.prisma.db;
    try {
      await db.auditLog.create({
        data: {
          actor: actor.id ? `${actor.kind}:${actor.id}` : actor.kind,
          actorName: actor.name,
          action: entry.action,
          shopId: entry.shopId ?? null,
          targetType: entry.targetType,
          targetId: entry.targetId,
          details: (entry.details ?? {}) as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if (tx) throw err;
      this.logger.error(`audit write failed for ${entry.action}: ${String(err)}`);
    }
  }

  async list(where: { shopId?: string }, page: number, pageSize = 50) {
    const [items, total] = await Promise.all([
      this.prisma.db.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.db.auditLog.count({ where }),
    ]);
    // No foreign key (entries outlive deleted shops), so names are looked up for the page shown.
    const shopIds = [...new Set(items.map((i) => i.shopId).filter((id): id is string => !!id))];
    const shops = shopIds.length ? await this.prisma.db.shop.findMany({ where: { id: { in: shopIds } }, select: { id: true, name: true } }) : [];
    const names = new Map(shops.map((s) => [s.id, s.name]));
    return { items: items.map((i) => ({ ...i, shopName: i.shopId ? (names.get(i.shopId) ?? null) : null })), total, page, pageSize };
  }
}
