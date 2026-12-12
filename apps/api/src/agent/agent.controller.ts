import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Agent } from '@qrprint/db';
import { AgentHeartbeatInput, agentHeartbeatSchema, AgentPairInput, agentPairSchema, AgentStatusInput, agentStatusSchema } from '@qrprint/shared';
import { UuidPipe } from '../common/uuid.pipe';
import { ZodPipe } from '../common/zod.pipe';
import { AgentAuthGuard, CurrentAgent } from './agent-auth.guard';
import { AgentsService } from './agents.service';
import { PrintJobsService } from './print-jobs.service';

/** Routes for the Windows print agent. Everything but /pair needs the device token. */
@Controller('agent')
export class AgentController {
  constructor(
    private readonly agents: AgentsService,
    private readonly jobs: PrintJobsService,
  ) {}

  @Post('pair')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  pair(@Body(new ZodPipe(agentPairSchema)) body: AgentPairInput) {
    return this.agents.pair(body);
  }

  /** Who am I: lets the agent check its token on start-up. */
  @Get('me')
  @UseGuards(AgentAuthGuard)
  me(@CurrentAgent() agent: Agent) {
    return { agentId: agent.id, shopId: agent.shopId, deviceName: agent.deviceName };
  }

  /** Heartbeat over HTTP, for when the socket can't connect (some proxies). */
  @Post('heartbeat')
  @HttpCode(200)
  @UseGuards(AgentAuthGuard)
  async heartbeat(@CurrentAgent() agent: Agent, @Body(new ZodPipe(agentHeartbeatSchema)) body: AgentHeartbeatInput) {
    await this.agents.heartbeat(agent, body);
    return { ok: true, serverTime: new Date().toISOString() };
  }

  /** Catch-up after a reconnect. */
  @Get('jobs/pending')
  @UseGuards(AgentAuthGuard)
  async pending(@CurrentAgent() agent: Agent) {
    await this.agents.heartbeat(agent);
    return this.jobs.pending(agent);
  }

  @Get('jobs/:id/file')
  @UseGuards(AgentAuthGuard)
  file(@CurrentAgent() agent: Agent, @Param('id', UuidPipe) id: string) {
    return this.jobs.fileUrl(agent, id);
  }

  @Post('jobs/:id/status')
  @HttpCode(200)
  @UseGuards(AgentAuthGuard)
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  status(@CurrentAgent() agent: Agent, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(agentStatusSchema)) body: AgentStatusInput) {
    return this.jobs.report(agent, id, body);
  }
}
