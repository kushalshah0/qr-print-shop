import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { mergeMap, Subscription } from 'rxjs';
import type { Namespace, Socket } from 'socket.io';
import { SHOP_AUDIENCE, type ShopJwtPayload } from '../auth/auth.types';
import { SessionsService } from '../auth/sessions.service';
import { config } from '../config';
import { AgentsService } from '../agent/agents.service';
import { OrderEventsService } from '../infra/order-events.service';
import { PrismaService } from '../infra/prisma.service';
import { queueItem } from './shop-orders.service';

/**
 * Live queue for the dashboard. Clients connect to /dashboard with { auth: { token } } and
 * receive "order" events (a queue card) whenever one of their shop's orders changes.
 */
@WebSocketGateway({ namespace: '/dashboard', cors: { origin: config.webOrigins } })
export class DashboardGateway implements OnGatewayConnection, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DashboardGateway.name);
  private sub?: Subscription;
  private agentSub?: Subscription;
  private revokedSub?: Subscription;

  @WebSocketServer() server!: Namespace;

  constructor(
    private readonly jwt: JwtService,
    private readonly events: OrderEventsService,
    private readonly prisma: PrismaService,
    private readonly agents: AgentsService,
    private readonly sessions: SessionsService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const token = String(client.handshake.auth?.token ?? '');
      const payload = await this.jwt.verifyAsync<ShopJwtPayload>(token, { audience: SHOP_AUDIENCE });
      const user = await this.sessions.shopUser(payload);
      client.data.shopId = user.shopId;
      client.data.userId = user.userId;
      await client.join(`shop:${user.shopId}`);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : 'Your session has ended. Log in again.';
      client.emit('auth_error', { message: message.includes('jwt') ? 'Your session has ended. Log in again.' : message });
      client.disconnect(true);
    }
  }

  /** Open dashboard connections (admin health page). */
  connectionCount(): number {
    return this.server?.sockets.size ?? 0;
  }

  onModuleInit(): void {
    this.sub = this.events.changes
      .pipe(
        mergeMap(async (orderId) => {
          const o = await this.prisma.db.order.findUnique({
            where: { id: orderId },
            include: { files: { orderBy: { createdAt: 'asc' } }, payments: true },
          });
          if (o) this.server.to(`shop:${o.shopId}`).emit('order', queueItem(o));
        }, 4),
      )
      .subscribe({ error: (err) => this.logger.error(err) });

    // Shop PCs: paired, removed, heartbeat (keeps "online" fresh), printers changed.
    this.agentSub = this.agents.shopChanges
      .pipe(mergeMap(async (shopId) => this.server.to(`shop:${shopId}`).emit('agents', await this.agents.list(shopId)), 4))
      .subscribe({ error: (err) => this.logger.error(err) });

    // A login was reset, turned off or removed, or its shop suspended: close its live boards now.
    this.revokedSub = this.sessions.revoked.subscribe(({ shopId, userId, message }) => {
      for (const socket of this.server.sockets.values()) {
        if ((shopId && socket.data.shopId === shopId) || (userId && socket.data.userId === userId)) {
          socket.emit('auth_error', { message });
          socket.disconnect(true);
        }
      }
    });
  }

  onModuleDestroy(): void {
    this.sub?.unsubscribe();
    this.agentSub?.unsubscribe();
    this.revokedSub?.unsubscribe();
  }
}
