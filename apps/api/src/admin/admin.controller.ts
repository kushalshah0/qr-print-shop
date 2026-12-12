import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  AdminCreateInput,
  adminCreateSchema,
  AdminLoginInput,
  adminLoginSchema,
  AdminShopListQuery,
  adminShopListSchema,
  AdminShopStatusInput,
  adminShopStatusSchema,
  AdminShopUpdateInput,
  adminShopUpdateSchema,
  AuditQuery,
  auditQuerySchema,
  ChangePasswordInput,
  changePasswordSchema,
  ShopUserCreateInput,
  shopUserCreateSchema,
  ShopUserUpdateInput,
  shopUserUpdateSchema,
} from '@qrprint/shared';
import { z } from 'zod';
import { AuditService } from '../accounts/audit.service';
import { ShopUsersService } from '../accounts/shop-users.service';
import type { AdminContext } from '../auth/auth.types';
import { UuidPipe } from '../common/uuid.pipe';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../infra/prisma.service';
import { AdminAccountsService } from './admin-accounts.service';
import { AdminAuthGuard, CurrentAdmin } from './admin-auth.guard';
import { AdminShopsService } from './admin-shops.service';
import { AdminStatsService } from './admin-stats.service';

const disabledSchema = z.object({ disabled: z.boolean() });

/** Platform admin: sign-ups, shops and their logins, stats, health, activity, admins. */
@Controller('admin')
export class AdminController {
  constructor(
    private readonly accounts: AdminAccountsService,
    private readonly shops: AdminShopsService,
    private readonly stats: AdminStatsService,
    private readonly users: ShopUsersService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  /* ----- Admin's own login ----- */

  @Post('auth/login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  login(@Body(new ZodPipe(adminLoginSchema)) body: AdminLoginInput) {
    return this.accounts.login(body);
  }

  @Get('me')
  @UseGuards(AdminAuthGuard)
  me(@CurrentAdmin() admin: AdminContext) {
    return this.accounts.me(admin);
  }

  @Post('password')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  changePassword(@CurrentAdmin() admin: AdminContext, @Body(new ZodPipe(changePasswordSchema)) body: ChangePasswordInput) {
    return this.accounts.changePassword(admin, body);
  }

  /* ----- Overview and health ----- */

  @Get('overview')
  @UseGuards(AdminAuthGuard)
  overview() {
    return this.stats.overview();
  }

  @Get('health')
  @UseGuards(AdminAuthGuard)
  health() {
    return this.stats.health();
  }

  /* ----- Shops ----- */

  @Get('shops')
  @UseGuards(AdminAuthGuard)
  listShops(@Query(new ZodPipe(adminShopListSchema)) q: AdminShopListQuery) {
    return this.shops.list(q);
  }

  @Get('shops/:id')
  @UseGuards(AdminAuthGuard)
  shop(@Param('id', UuidPipe) id: string) {
    return this.shops.detail(id);
  }

  @Patch('shops/:id')
  @UseGuards(AdminAuthGuard)
  async updateShop(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(adminShopUpdateSchema)) body: AdminShopUpdateInput) {
    return this.shops.update(await this.accounts.actor(admin), id, body);
  }

  @Post('shops/:id/status')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  async setStatus(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(adminShopStatusSchema)) body: AdminShopStatusInput) {
    return this.shops.setStatus(await this.accounts.actor(admin), id, body);
  }

  /* ----- A shop's logins ----- */

  @Post('shops/:id/users')
  @UseGuards(AdminAuthGuard)
  async addUser(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(shopUserCreateSchema)) body: ShopUserCreateInput) {
    const shop = await this.prisma.db.shop.findUnique({ where: { id }, select: { id: true } });
    if (!shop) throw new NotFoundException('This shop was not found.');
    return this.users.create(await this.accounts.actor(admin), id, body);
  }

  private async userShop(userId: string): Promise<string> {
    const u = await this.prisma.db.shopUser.findUnique({ where: { id: userId }, select: { shopId: true } });
    if (!u) throw new NotFoundException('This login was not found.');
    return u.shopId;
  }

  @Patch('shop-users/:id')
  @UseGuards(AdminAuthGuard)
  async updateUser(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(shopUserUpdateSchema)) body: ShopUserUpdateInput) {
    return this.users.update(await this.accounts.actor(admin), await this.userShop(id), id, body);
  }

  @Post('shop-users/:id/reset-password')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  async resetUser(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string) {
    return this.users.resetPassword(await this.accounts.actor(admin), await this.userShop(id), id);
  }

  @Post('shop-users/:id/sign-out')
  @HttpCode(204)
  @UseGuards(AdminAuthGuard)
  async signOutUser(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string) {
    await this.users.signOutEverywhere(await this.accounts.actor(admin), await this.userShop(id), id);
  }

  @Delete('shop-users/:id')
  @HttpCode(204)
  @UseGuards(AdminAuthGuard)
  async removeUser(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string) {
    await this.users.remove(await this.accounts.actor(admin), await this.userShop(id), id);
  }

  /* ----- Shop PCs ----- */

  @Delete('agents/:id')
  @HttpCode(204)
  @UseGuards(AdminAuthGuard)
  async removeAgent(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string) {
    await this.shops.revokeAgent(await this.accounts.actor(admin), id);
  }

  /* ----- Activity log ----- */

  @Get('audit')
  @UseGuards(AdminAuthGuard)
  activity(@Query(new ZodPipe(auditQuerySchema)) q: AuditQuery) {
    return this.audit.list(q.shopId ? { shopId: q.shopId } : {}, q.page);
  }

  /* ----- Admins ----- */

  @Get('admins')
  @UseGuards(AdminAuthGuard)
  admins() {
    return this.accounts.list();
  }

  @Post('admins')
  @UseGuards(AdminAuthGuard)
  createAdmin(@CurrentAdmin() admin: AdminContext, @Body(new ZodPipe(adminCreateSchema)) body: AdminCreateInput) {
    return this.accounts.create(admin, body);
  }

  @Patch('admins/:id')
  @UseGuards(AdminAuthGuard)
  setAdminDisabled(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(disabledSchema)) body: { disabled: boolean }) {
    return this.accounts.setDisabled(admin, id, body.disabled);
  }

  @Post('admins/:id/reset-password')
  @HttpCode(200)
  @UseGuards(AdminAuthGuard)
  resetAdmin(@CurrentAdmin() admin: AdminContext, @Param('id', UuidPipe) id: string) {
    return this.accounts.resetPassword(admin, id);
  }
}
