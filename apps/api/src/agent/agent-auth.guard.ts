import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Agent } from '@qrprint/db';
import type { Request } from 'express';
import { AgentsService } from './agents.service';

type AgentRequest = Request & { agent?: Agent };

/** Requires an agent device token in "Authorization: Bearer <token>". */
@Injectable()
export class AgentAuthGuard implements CanActivate {
  constructor(private readonly agents: AgentsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AgentRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    const agent = scheme === 'Bearer' && token ? await this.agents.byToken(token) : null;
    if (!agent) throw new UnauthorizedException('This PC is not paired, or it was removed. Pair it again from the dashboard.');
    req.agent = agent;
    return true;
  }
}

export const CurrentAgent = createParamDecorator((_: unknown, ctx: ExecutionContext): Agent => {
  const agent = ctx.switchToHttp().getRequest<AgentRequest>().agent;
  if (!agent) throw new UnauthorizedException();
  return agent;
});
