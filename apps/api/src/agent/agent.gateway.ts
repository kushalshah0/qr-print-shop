import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { agentHeartbeatSchema, AGENT_HEARTBEAT_MS } from '@qrprint/shared';
import { merge, mergeMap, Subscription } from 'rxjs';
import type { Namespace, Socket } from 'socket.io';
import { OrderEventsService } from '../infra/order-events.service';
import { PrismaService } from '../infra/prisma.service';
import { AgentsService } from './agents.service';
import { PrintJobsService } from './print-jobs.service';

/**
 * The agent's live link. It connects outward to /agent with { auth: { token } }, so the shop
 * needs no port forwarding. Server → agent: "hello", "job". Agent → server: "heartbeat".
 */
@WebSocketGateway({ namespace: '/agent' })
export class AgentGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentGateway.name);
  private sub?: Subscription;

  @WebSocketServer() server!: Namespace;

  constructor(
    private readonly agents: AgentsService,
    private readonly jobs: PrintJobsService,
    private readonly events: OrderEventsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Connected shop PCs (admin health page). */
  connectionCount(): number {
    return this.server?.sockets.size ?? 0;
  }

  handleConnection(client: Socket): Promise<string | null> {
    // Messages can arrive while the token lookup is still running (an agent may heartbeat
    // right on connect), so handlers await this promise instead of reading the id directly.
    const ready = this.authenticate(client);
    client.data.agentId = ready;
    return ready;
  }

  private async authenticate(client: Socket): Promise<string | null> {
    const agent = await this.agents.byToken(String(client.handshake.auth?.token ?? '')).catch(() => null);
    if (!agent) {
      client.emit('auth_error', { message: 'This PC is not paired, or it was removed. Pair it again from the dashboard.' });
      client.disconnect(true);
      return null;
    }
    client.data.shopId = agent.shopId;
    await client.join([`shop:${agent.shopId}`, `agent:${agent.id}`]);
    this.jobs.setConnected(agent.id, true);
    await this.agents.heartbeat(agent);
    client.emit('hello', { agentId: agent.id, heartbeatMs: AGENT_HEARTBEAT_MS });
    return agent.id;
  }

  /** A PC with no socket left gets no new files; its unclaimed ones go to another PC. */
  async handleDisconnect(client: Socket): Promise<void> {
    const agentId = await (client.data.agentId as Promise<string | null> | undefined);
    if (!agentId) return;
    const others = await this.server.in(`agent:${agentId}`).fetchSockets();
    if (others.length) return;
    this.jobs.setConnected(agentId, false);
    await this.prisma.db.orderFile.updateMany({ where: { agentId, status: 'processed', filesDeletedAt: null }, data: { agentId: null, printerName: null } });
    await this.jobs.dispatch(String(client.data.shopId));
  }

  @SubscribeMessage('heartbeat')
  async heartbeat(@ConnectedSocket() client: Socket, @MessageBody() body: unknown) {
    const parsed = agentHeartbeatSchema.safeParse(body ?? {});
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message };
    const agentId = await (client.data.agentId as Promise<string | null> | undefined);
    if (!agentId) return { ok: false };
    const agent = await this.prisma.db.agent.findUnique({ where: { id: agentId } });
    if (!agent || agent.revokedAt) {
      client.emit('auth_error', { message: 'This PC was removed from the shop. Pair it again from the dashboard.' });
      client.disconnect(true);
      return { ok: false };
    }
    await this.agents.heartbeat(agent, parsed.data);
    return { ok: true, serverTime: new Date().toISOString() };
  }

  /**
   * Jobs go to the one PC the server gave them to, never to every PC of the shop.
   * Dispatch runs when an order is released or changes, and when a PC connects,
   * heartbeats, is removed or gets new printer roles.
   */
  onModuleInit(): void {
    const orderShops = this.events.changes.pipe(mergeMap((orderId) => this.jobs.releasedShop(orderId), 4));
    this.sub = merge(orderShops, this.agents.shopChanges)
      .pipe(mergeMap(async (shopId) => (shopId ? this.jobs.dispatch(shopId) : undefined), 4))
      .subscribe({ error: (err) => this.logger.error(err) });
    this.sub.add(this.jobs.assigned.subscribe(({ agentId, job }) => this.server.to(`agent:${agentId}`).emit('job', job)));
  }

  onModuleDestroy(): void {
    this.sub?.unsubscribe();
  }
}
