import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { checkPassword, DUMMY_PASSWORD_HASH, hashPassword, newPassword, Prisma, type AdminUser } from '@qrprint/db';
import type { AdminCreateInput, AdminLoginInput, ChangePasswordInput } from '@qrprint/shared';
import { Actor, AuditService } from '../accounts/audit.service';
import { ADMIN_AUDIENCE, type AdminContext, type AdminJwtPayload } from '../auth/auth.types';
import { SessionsService } from '../auth/sessions.service';
import { PrismaService } from '../infra/prisma.service';

/** Admin sessions are shorter than the counter's: 8 hours. */
const ADMIN_SESSION = '8h';

export function adminView(a: AdminUser) {
  return { id: a.id, email: a.email, name: a.name, disabled: !!a.disabledAt, mustChangePassword: a.mustChangePassword, lastLoginAt: a.lastLoginAt, createdAt: a.createdAt };
}

/** Admin logins: sign in, own password, and the list of admins. */
@Injectable()
export class AdminAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
  ) {}

  private get db() {
    return this.prisma.db;
  }

  private token(a: AdminUser): Promise<string> {
    const payload: AdminJwtPayload = { sub: a.id, v: a.tokenVersion };
    return this.jwt.signAsync(payload, { audience: ADMIN_AUDIENCE, expiresIn: ADMIN_SESSION });
  }

  /** The admin as an actor for the activity log. */
  async actor(ctx: AdminContext): Promise<Actor> {
    const a = await this.db.adminUser.findUnique({ where: { id: ctx.adminId }, select: { name: true, email: true } });
    return { kind: 'admin', id: ctx.adminId, name: a?.name || a?.email || 'admin' };
  }

  async login(input: AdminLoginInput) {
    const admin = await this.db.adminUser.findUnique({ where: { email: input.email } });
    const ok = await checkPassword(input.password, admin?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!admin || !ok || admin.disabledAt) throw new UnauthorizedException('Wrong email or password.');
    void this.db.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } }).catch(() => undefined);
    return { accessToken: await this.token(admin), admin: adminView(admin) };
  }

  async me(ctx: AdminContext) {
    return adminView(await this.db.adminUser.findUniqueOrThrow({ where: { id: ctx.adminId } }));
  }

  async changePassword(ctx: AdminContext, input: ChangePasswordInput) {
    const admin = await this.db.adminUser.findUniqueOrThrow({ where: { id: ctx.adminId } });
    if (!(await checkPassword(input.currentPassword, admin.passwordHash))) throw new ForbiddenException('The current password is not right.');
    const updated = await this.db.adminUser.update({
      where: { id: admin.id },
      data: { passwordHash: await hashPassword(input.newPassword), mustChangePassword: false, tokenVersion: { increment: 1 } },
    });
    this.sessions.forgetAdmin(admin.id);
    await this.audit.record(await this.actor(ctx), { action: 'admin.password_changed', targetType: 'admin', targetId: admin.id });
    return { accessToken: await this.token(updated), admin: adminView(updated) };
  }

  async list() {
    return (await this.db.adminUser.findMany({ orderBy: { createdAt: 'asc' } })).map(adminView);
  }

  async create(ctx: AdminContext, input: AdminCreateInput) {
    const temporaryPassword = newPassword(14);
    try {
      const admin = await this.db.adminUser.create({
        data: { email: input.email, name: input.name, passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true },
      });
      await this.audit.record(await this.actor(ctx), { action: 'admin.created', targetType: 'admin', targetId: admin.id, details: { email: admin.email } });
      return { admin: adminView(admin), temporaryPassword };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException('This email is already an admin.');
      throw err;
    }
  }

  /** Turn another admin's login off or on. Turning off ends their sessions. */
  async setDisabled(ctx: AdminContext, adminId: string, disabled: boolean) {
    if (adminId === ctx.adminId) throw new BadRequestException('You cannot turn off your own login.');
    const target = await this.db.adminUser.findUnique({ where: { id: adminId } });
    if (!target) throw new NotFoundException('This admin was not found.');
    if (disabled) {
      const others = await this.db.adminUser.count({ where: { disabledAt: null, id: { not: adminId } } });
      if (others === 0) throw new BadRequestException('At least one admin must keep a working login.');
    }
    const updated = await this.db.adminUser.update({
      where: { id: adminId },
      data: { disabledAt: disabled ? (target.disabledAt ?? new Date()) : null, tokenVersion: disabled ? { increment: 1 } : undefined },
    });
    this.sessions.forgetAdmin(adminId);
    await this.audit.record(await this.actor(ctx), { action: disabled ? 'admin.disabled' : 'admin.enabled', targetType: 'admin', targetId: adminId, details: { email: target.email } });
    return adminView(updated);
  }

  /** A temporary password for another admin, changed at their next login. */
  async resetPassword(ctx: AdminContext, adminId: string) {
    if (adminId === ctx.adminId) throw new BadRequestException('Change your own password under Your account.');
    const target = await this.db.adminUser.findUnique({ where: { id: adminId } });
    if (!target) throw new NotFoundException('This admin was not found.');
    const temporaryPassword = newPassword(14);
    const updated = await this.db.adminUser.update({
      where: { id: adminId },
      data: { passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true, tokenVersion: { increment: 1 } },
    });
    this.sessions.forgetAdmin(adminId);
    await this.audit.record(await this.actor(ctx), { action: 'admin.password_reset', targetType: 'admin', targetId: adminId, details: { email: target.email } });
    return { admin: adminView(updated), temporaryPassword };
  }
}
