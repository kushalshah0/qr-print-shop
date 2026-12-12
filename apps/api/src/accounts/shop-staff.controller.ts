import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ShopUserCreateInput, shopUserCreateSchema, ShopUserUpdateInput, shopUserUpdateSchema } from '@qrprint/shared';
import type { ShopUserContext } from '../auth/auth.types';
import { CurrentShopUser, ShopAuthGuard } from '../auth/shop-auth.guard';
import { UuidPipe } from '../common/uuid.pipe';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../infra/prisma.service';
import type { Actor } from './audit.service';
import { ShopUsersService } from './shop-users.service';

/** Settings → Staff: the owner manages the shop's logins. Staff can only see the list. */
@Controller('shop/users')
@UseGuards(ShopAuthGuard)
export class ShopStaffController {
  constructor(
    private readonly users: ShopUsersService,
    private readonly prisma: PrismaService,
  ) {}

  private async owner(user: ShopUserContext): Promise<Actor> {
    if (user.role !== 'owner') throw new ForbiddenException('Only the shop owner can manage logins.');
    const u = await this.prisma.db.shopUser.findUniqueOrThrow({ where: { id: user.userId }, select: { name: true, phone: true } });
    return { kind: 'shop', id: user.userId, name: u.name || u.phone };
  }

  @Get()
  list(@CurrentShopUser() user: ShopUserContext) {
    return this.users.list(user.shopId);
  }

  @Post()
  async create(@CurrentShopUser() user: ShopUserContext, @Body(new ZodPipe(shopUserCreateSchema)) body: ShopUserCreateInput) {
    return this.users.create(await this.owner(user), user.shopId, body);
  }

  @Patch(':id')
  async update(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(shopUserUpdateSchema)) body: ShopUserUpdateInput) {
    return this.users.update(await this.owner(user), user.shopId, id, body, user.userId);
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  async reset(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    if (id === user.userId) throw new ForbiddenException('Change your own password under Your password.');
    return this.users.resetPassword(await this.owner(user), user.shopId, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    await this.users.remove(await this.owner(user), user.shopId, id, user.userId);
  }
}
