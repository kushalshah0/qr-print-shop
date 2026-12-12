import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Subject } from 'rxjs';
import { PrismaService } from '../infra/prisma.service';
import type { AdminContext, AdminJwtPayload, ShopJwtPayload, ShopUserContext } from './auth.types';

/** How long a login's state is trusted before it is read again. Changes made here clear it at once. */
const TTL_MS = 30_000;

interface ShopUserState {
  at: number;
  exists: boolean;
  version: number;
  disabled: boolean;
  role: ShopUserContext['role'];
  shopId: string;
  shopStatus: string;
  shopReason: string | null;
}

interface AdminState {
  at: number;
  exists: boolean;
  version: number;
  disabled: boolean;
}

/** Why a shop's logins don't work, in words the owner sees. Null when the shop is active. */
export function shopStatusMessage(status: string, rawReason: string | null): string | null {
  const reason = rawReason?.trim().replace(/[.!]+$/, '') || null; // the sentence adds its own full stop
  switch (status) {
    case 'active':
      return null;
    case 'pending':
      return 'Your shop is waiting for approval. You can log in as soon as it is activated.';
    case 'rejected':
      return `Your sign-up was not approved${reason ? `: ${reason}.` : '.'}`;
    default:
      return `This shop is suspended${reason ? `: ${reason}.` : '.'} Contact support to turn it back on.`;
  }
}

/**
 * Checks that a token still matches its login: the user exists and is not turned off, the shop
 * is active, and the token version is current (bumped by password changes, resets and "sign
 * out everywhere"). Cached in memory per user; anything that changes a login clears it and
 * tells the dashboard gateway to drop that login's sockets.
 */
@Injectable()
export class SessionsService {
  private readonly shopUsers = new Map<string, ShopUserState>();
  private readonly admins = new Map<string, AdminState>();
  /** Sessions ended right now: the dashboard gateway disconnects matching sockets. */
  readonly revoked = new Subject<{ shopId?: string; userId?: string; message: string }>();

  constructor(private readonly prisma: PrismaService) {}

  async shopUser(payload: ShopJwtPayload): Promise<ShopUserContext> {
    let s = this.shopUsers.get(payload.sub);
    if (!s || Date.now() - s.at > TTL_MS) {
      const u = await this.prisma.db.shopUser.findUnique({ where: { id: payload.sub }, include: { shop: { select: { status: true, statusReason: true } } } });
      s = u
        ? { at: Date.now(), exists: true, version: u.tokenVersion, disabled: !!u.disabledAt, role: u.role, shopId: u.shopId, shopStatus: u.shop.status, shopReason: u.shop.statusReason }
        : { at: Date.now(), exists: false, version: -1, disabled: true, role: 'staff', shopId: payload.shopId, shopStatus: 'active', shopReason: null };
      this.shopUsers.set(payload.sub, s);
    }
    if (!s.exists) throw new UnauthorizedException('This login was removed. Ask the shop owner.');
    if (s.disabled) throw new UnauthorizedException('This login has been turned off. Ask the shop owner.');
    const blocked = shopStatusMessage(s.shopStatus, s.shopReason);
    if (blocked) throw new UnauthorizedException(blocked);
    if (payload.v !== s.version) throw new UnauthorizedException('You were signed out. Log in again.');
    // Role from the database, so a change applies without logging in again.
    return { userId: payload.sub, shopId: s.shopId, role: s.role };
  }

  async admin(payload: AdminJwtPayload): Promise<AdminContext> {
    let s = this.admins.get(payload.sub);
    if (!s || Date.now() - s.at > TTL_MS) {
      const a = await this.prisma.db.adminUser.findUnique({ where: { id: payload.sub } });
      s = a ? { at: Date.now(), exists: true, version: a.tokenVersion, disabled: !!a.disabledAt } : { at: Date.now(), exists: false, version: -1, disabled: true };
      this.admins.set(payload.sub, s);
    }
    if (!s.exists || s.disabled) throw new UnauthorizedException('This admin login is turned off.');
    if (payload.v !== s.version) throw new UnauthorizedException('You were signed out. Log in again.');
    return { adminId: payload.sub };
  }

  /** A login changed: re-read it next time; with `end`, its open sessions close now. */
  forgetUser(userId: string, end?: string): void {
    this.shopUsers.delete(userId);
    if (end) this.revoked.next({ userId, message: end });
  }

  /** A shop's status changed: every login of it is re-read; with `end`, all its sessions close now. */
  forgetShop(shopId: string, end?: string): void {
    for (const [id, s] of this.shopUsers) if (s.shopId === shopId) this.shopUsers.delete(id);
    if (end) this.revoked.next({ shopId, message: end });
  }

  forgetAdmin(adminId: string): void {
    this.admins.delete(adminId);
  }
}
