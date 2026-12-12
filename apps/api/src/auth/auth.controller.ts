import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ChangePasswordInput, changePasswordSchema, LoginInput, loginSchema, SignupInput, signupSchema } from '@qrprint/shared';
import { ZodPipe } from '../common/zod.pipe';
import { config } from '../config';
import { PrismaService } from '../infra/prisma.service';
import { AuthService } from './auth.service';
import type { ShopUserContext } from './auth.types';
import { CurrentShopUser, ShopAuthGuard } from './shop-auth.guard';

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  login(@Body(new ZodPipe(loginSchema)) body: LoginInput) {
    return this.auth.login(body);
  }

  /** Public: a new shop and its owner, waiting for an admin's approval. */
  @Post('auth/signup')
  @Throttle({ default: { limit: config.limits.signupsPerIp, ttl: 10 * 60_000 } })
  signup(@Body(new ZodPipe(signupSchema)) body: SignupInput) {
    return this.auth.signup(body);
  }

  /** Public: the sign-up form's live "is this web address free?" check. */
  @Get('auth/slug-available')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  slugAvailable(@Query('slug') slug = '') {
    return this.auth.slugAvailable(String(slug).trim().toLowerCase().slice(0, 60));
  }

  /** The logged-in user's own password. Returns a new token; other sessions end. */
  @Post('auth/password')
  @HttpCode(200)
  @UseGuards(ShopAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  changePassword(@CurrentShopUser() user: ShopUserContext, @Body(new ZodPipe(changePasswordSchema)) body: ChangePasswordInput) {
    return this.auth.changePassword(user.userId, body);
  }

  /** The logged-in user and their shop; the dashboard calls this on load. */
  @Get('shop/me')
  @UseGuards(ShopAuthGuard)
  async me(@CurrentShopUser() user: ShopUserContext) {
    const u = await this.prisma.db.shopUser.findUniqueOrThrow({ where: { id: user.userId }, include: { shop: true } });
    return {
      user: { id: u.id, name: u.name, phone: u.phone, role: u.role, mustChangePassword: u.mustChangePassword },
      shop: { id: u.shop.id, slug: u.shop.slug, name: u.shop.name, plan: u.shop.plan, planExpiresAt: u.shop.planExpiresAt },
    };
  }
}
