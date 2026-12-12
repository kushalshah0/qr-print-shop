import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ADMIN_AUDIENCE, type AdminContext, type AdminJwtPayload } from '../auth/auth.types';
import { SessionsService } from '../auth/sessions.service';

type AdminRequest = Request & { admin?: AdminContext };

/** Requires an admin token (audience "admin"); shop tokens are refused. */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AdminRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Log in to continue.');
    let payload: AdminJwtPayload;
    try {
      payload = await this.jwt.verifyAsync<AdminJwtPayload>(token, { audience: ADMIN_AUDIENCE });
    } catch {
      throw new UnauthorizedException('Your session has ended. Log in again.');
    }
    req.admin = await this.sessions.admin(payload);
    return true;
  }
}

export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext): AdminContext => {
  const admin = ctx.switchToHttp().getRequest<AdminRequest>().admin;
  if (!admin) throw new UnauthorizedException('Log in to continue.');
  return admin;
});
