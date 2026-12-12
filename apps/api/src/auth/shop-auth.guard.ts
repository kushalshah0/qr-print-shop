import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { SHOP_AUDIENCE, type ShopJwtPayload, type ShopUserContext } from './auth.types';
import { SessionsService } from './sessions.service';

type AuthedRequest = Request & { shopUser?: ShopUserContext };

/** Requires a dashboard JWT in "Authorization: Bearer <token>" whose login is still valid. */
@Injectable()
export class ShopAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Log in to continue.');
    let payload: ShopJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<ShopJwtPayload>(token, { audience: SHOP_AUDIENCE });
    } catch {
      throw new UnauthorizedException('Your session has ended. Log in again.');
    }
    req.shopUser = await this.sessions.shopUser(payload);
    return true;
  }
}

export const CurrentShopUser = createParamDecorator((_: unknown, ctx: ExecutionContext): ShopUserContext => {
  const user = ctx.switchToHttp().getRequest<AuthedRequest>().shopUser;
  if (!user) throw new UnauthorizedException('Log in to continue.');
  return user;
});
