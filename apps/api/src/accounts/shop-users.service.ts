import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { checkPassword, hashPassword, newPassword, Prisma, type ShopUser } from '@qrprint/db';
import type { ChangePasswordInput, ShopUserCreateInput, ShopUserUpdateInput } from '@qrprint/shared';
import { SessionsService } from '../auth/sessions.service';
import { PrismaService } from '../infra/prisma.service';
import { Actor, AuditService } from './audit.service';

export function shopUserView(u: ShopUser) {
  return {
    id: u.id,
    phone: u.phone,
    name: u.name,
    role: u.role,
    disabled: !!u.disabledAt,
    mustChangePassword: u.mustChangePassword,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
  };
}
export type ShopUserView = ReturnType<typeof shopUserView>;

const PHONE_TAKEN = 'This phone number already has a login. Each phone can log in to one shop.';

/**
 * Logins of a shop, managed by its owner (Settings → Staff) or by an admin. Every change is
 * logged; resets, removals and turning a login off end its open sessions at once.
 */
@Injectable()
export class ShopUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
  ) {}

  private get db() {
    return this.prisma.db;
  }

  async list(shopId: string): Promise<ShopUserView[]> {
    const users = await this.db.shopUser.findMany({ where: { shopId }, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }] });
    return users.map(shopUserView);
  }

  private async get(shopId: string, userId: string): Promise<ShopUser> {
    const u = await this.db.shopUser.findFirst({ where: { id: userId, shopId } });
    if (!u) throw new NotFoundException('This login was not found.');
    return u;
  }

  /** A new login with a temporary password, shown once and changed at the first login. */
  async create(actor: Actor, shopId: string, input: ShopUserCreateInput) {
    const temporaryPassword = newPassword();
    try {
      const user = await this.db.shopUser.create({
        data: { shopId, phone: input.phone, name: input.name, role: input.role, passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true },
      });
      await this.audit.record(actor, { action: 'user.created', shopId, targetType: 'shop_user', targetId: user.id, details: { phone: user.phone, role: user.role } });
      return { user: shopUserView(user), temporaryPassword };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException(PHONE_TAKEN);
      throw err;
    }
  }

  /** Rename, change role, turn off or on. `selfId`: the login making the change can't lock itself out. */
  async update(actor: Actor, shopId: string, userId: string, input: ShopUserUpdateInput, selfId?: string) {
    const user = await this.get(shopId, userId);
    if (selfId === userId && (input.disabled === true || input.role === 'staff')) {
      throw new BadRequestException('You cannot turn off or demote your own login. Ask another owner.');
    }
    const losesOwner = user.role === 'owner' && !user.disabledAt && (input.role === 'staff' || input.disabled === true);
    if (losesOwner) await this.keepAnOwner(shopId, userId);

    const updated = await this.db.shopUser.update({
      where: { id: userId },
      data: {
        name: input.name,
        role: input.role,
        disabledAt: input.disabled === undefined ? undefined : input.disabled ? (user.disabledAt ?? new Date()) : null,
        // Turning a login off ends its sessions for good (turning it back on needs a new login).
        tokenVersion: input.disabled === true ? { increment: 1 } : undefined,
      },
    });
    // Clearing the cache makes a role change apply to the next request; the token keeps working.
    this.sessions.forgetUser(userId, input.disabled ? 'This login has been turned off. Ask the shop owner.' : undefined);
    await this.audit.record(actor, { action: 'user.updated', shopId, targetType: 'shop_user', targetId: userId, details: { phone: user.phone, ...input } });
    return shopUserView(updated);
  }

  /** A new temporary password; the user must change it at the next login. Ends their sessions. */
  async resetPassword(actor: Actor, shopId: string, userId: string) {
    const user = await this.get(shopId, userId);
    const temporaryPassword = newPassword();
    const updated = await this.db.shopUser.update({
      where: { id: userId },
      data: { passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true, tokenVersion: { increment: 1 } },
    });
    this.sessions.forgetUser(userId, 'Your password was reset. Log in with the new one.');
    await this.audit.record(actor, { action: 'user.password_reset', shopId, targetType: 'shop_user', targetId: userId, details: { phone: user.phone } });
    return { user: shopUserView(updated), temporaryPassword };
  }

  /** Ends every open session of this login (a lost phone, a shared PC). */
  async signOutEverywhere(actor: Actor, shopId: string, userId: string) {
    const user = await this.get(shopId, userId);
    await this.db.shopUser.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
    this.sessions.forgetUser(userId, 'You were signed out. Log in again.');
    await this.audit.record(actor, { action: 'user.signed_out', shopId, targetType: 'shop_user', targetId: userId, details: { phone: user.phone } });
  }

  async remove(actor: Actor, shopId: string, userId: string, selfId?: string) {
    if (selfId === userId) throw new BadRequestException('You cannot remove your own login.');
    const user = await this.get(shopId, userId);
    if (user.role === 'owner' && !user.disabledAt) await this.keepAnOwner(shopId, userId);
    await this.db.shopUser.delete({ where: { id: userId } });
    this.sessions.forgetUser(userId, 'This login was removed. Ask the shop owner.');
    await this.audit.record(actor, { action: 'user.removed', shopId, targetType: 'shop_user', targetId: userId, details: { phone: user.phone, role: user.role } });
  }

  /** The logged-in user's own password. Other sessions end; the caller gets a fresh token version. */
  async changeOwnPassword(userId: string, input: ChangePasswordInput): Promise<ShopUser> {
    const user = await this.db.shopUser.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Log in to continue.');
    if (!(await checkPassword(input.currentPassword, user.passwordHash))) throw new ForbiddenException('The current password is not right.');
    if (input.newPassword.includes(user.phone)) throw new BadRequestException('Do not use your phone number in the password.');
    const updated = await this.db.shopUser.update({
      where: { id: userId },
      data: { passwordHash: await hashPassword(input.newPassword), mustChangePassword: false, tokenVersion: { increment: 1 } },
    });
    this.sessions.forgetUser(userId, 'Your password was changed. Log in with the new one.');
    await this.audit.record({ kind: 'shop', id: userId, name: user.name || user.phone }, { action: 'user.password_changed', shopId: user.shopId, targetType: 'shop_user', targetId: userId });
    return updated;
  }

  private async keepAnOwner(shopId: string, exceptUserId: string): Promise<void> {
    const others = await this.db.shopUser.count({ where: { shopId, role: 'owner', disabledAt: null, id: { not: exceptUserId } } });
    if (others === 0) throw new BadRequestException('A shop needs at least one owner with a working login. Make someone else owner first.');
  }
}
