import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Agent, Prisma } from '@qrprint/db';
import { AgentHeartbeatInput, AgentPairInput, isAgentOnline, PAIRING_CODE_TTL_MS, PrinterRole, printerRoles, type PrinterInfo } from '@qrprint/shared';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Subject } from 'rxjs';
import { PrismaService } from '../infra/prisma.service';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function agentView(a: Agent) {
  return {
    id: a.id,
    deviceName: a.deviceName,
    paired: !!a.tokenHash,
    online: isAgentOnline(a.lastSeenAt),
    lastSeenAt: a.lastSeenAt,
    version: a.version,
    printers: a.printers,
    settings: a.settings,
    /** Each printer's role: the shop's choice, else the agent's own B/W and colour settings. */
    roles: printerRoles((a.printers ?? []) as unknown as PrinterInfo[], (a.settings ?? {}) as Record<string, string>, (a.printerRoles ?? {}) as Record<string, unknown>),
  };
}
export type AgentView = ReturnType<typeof agentView>;

/** Pairing, device tokens and heartbeats. Tokens are stored only as SHA-256 hashes. */
@Injectable()
export class AgentsService {
  /** Shop ids whose agent list changed (paired, removed, online/offline, printers). */
  readonly shopChanges = new Subject<string>();

  constructor(private readonly prisma: PrismaService) {}

  /** "Add PC": a one-time 6-digit code, valid for 10 minutes. */
  async createPairingCode(shopId: string) {
    const now = new Date();
    // Old unused codes for this shop are replaced.
    await this.prisma.db.agent.deleteMany({ where: { shopId, tokenHash: null } });
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const clash = await this.prisma.db.agent.findFirst({
        where: { pairingCodeHash: sha256(code), pairingExpiresAt: { gt: now } },
        select: { id: true },
      });
      if (clash) continue;
      const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS);
      await this.prisma.db.agent.create({ data: { shopId, pairingCodeHash: sha256(code), pairingExpiresAt: expiresAt } });
      return { code, expiresAt };
    }
    throw new BadRequestException('Could not make a pairing code. Try again.');
  }

  /** The agent swaps the code for a long-lived device token. */
  async pair(input: AgentPairInput) {
    const agent = await this.prisma.db.agent.findFirst({
      where: { pairingCodeHash: sha256(input.code), pairingExpiresAt: { gt: new Date() }, tokenHash: null, revokedAt: null },
      include: { shop: { select: { id: true, name: true, slug: true } } },
    });
    const wrongCode = () => new BadRequestException('This code is wrong or has expired. Click "Add PC" on the dashboard for a new one.');
    if (!agent) throw wrongCode();
    const token = randomBytes(32).toString('base64url');
    // Conditional, so a code used twice at once, or replaced by "New code" meanwhile, pairs at most one PC.
    const { count } = await this.prisma.db.agent.updateMany({
      where: { id: agent.id, tokenHash: null, revokedAt: null },
      data: { tokenHash: sha256(token), pairingCodeHash: null, pairingExpiresAt: null, deviceName: input.deviceName, version: input.version },
    });
    if (!count) throw wrongCode();
    this.shopChanges.next(agent.shopId);
    return { token, agentId: agent.id, shop: agent.shop };
  }

  byToken(token: string): Promise<Agent | null> {
    return this.prisma.db.agent.findFirst({ where: { tokenHash: sha256(token), revokedAt: null } });
  }

  async heartbeat(agent: Agent, input?: AgentHeartbeatInput): Promise<void> {
    const data: Prisma.AgentUpdateInput = { lastSeenAt: new Date() };
    if (input) {
      data.version = input.version ?? agent.version;
      data.printers = input.printers as Prisma.InputJsonValue;
      data.settings = input.settings as Prisma.InputJsonValue;
    }
    await this.prisma.db.agent.update({ where: { id: agent.id }, data });
    // Every heartbeat goes to the dashboard: it shows a PC as offline 90 s after the last one.
    this.shopChanges.next(agent.shopId);
  }

  async list(shopId: string) {
    const agents = await this.prisma.db.agent.findMany({ where: { shopId, revokedAt: null, tokenHash: { not: null } }, orderBy: { createdAt: 'desc' } }); // newest first: a PC that just paired is on top
    return agents.map(agentView);
  }

  async revoke(shopId: string, agentId: string) {
    const { count } = await this.prisma.db.agent.updateMany({ where: { id: agentId, shopId, revokedAt: null }, data: { revokedAt: new Date(), tokenHash: null } });
    if (!count) throw new NotFoundException('This PC was not found.');
    // Its files not yet printing go to another PC: unclaimed ones, and claimed ("sent") ones too,
    // since a removed PC can no longer report on them and they would wait for ever. Files whose
    // server copy is gone stay: only that PC had them, and the shop can mark them failed.
    await this.prisma.db.orderFile.updateMany({
      where: { agentId, status: { in: ['processed', 'sent'] }, filesDeletedAt: null },
      data: { agentId: null, printerName: null, status: 'processed' },
    });
    this.shopChanges.next(shopId);
    return this.list(shopId);
  }

  /**
   * The shop sets what each printer is for. Unclaimed files of this PC are handed out again,
   * so a printer just turned off gets nothing new.
   */
  async setPrinterRoles(shopId: string, agentId: string, roles: Record<string, PrinterRole>) {
    const agent = await this.prisma.db.agent.findFirst({ where: { id: agentId, shopId, revokedAt: null, tokenHash: { not: null } } });
    if (!agent) throw new NotFoundException('This PC was not found.');
    const merged = { ...((agent.printerRoles ?? {}) as Record<string, string>), ...roles };
    await this.prisma.db.agent.update({ where: { id: agent.id }, data: { printerRoles: merged } });
    await this.prisma.db.orderFile.updateMany({ where: { agentId, status: 'processed', filesDeletedAt: null }, data: { agentId: null, printerName: null } });
    await this.prisma.db.orderFile.updateMany({ where: { agentId, status: 'processed', filesDeletedAt: { not: null } }, data: { printerName: null } });
    this.shopChanges.next(shopId);
    return this.list(shopId);
  }

  /** Is any paired PC of this shop online? Shown to customers before they pay. */
  async shopHasOnlineAgent(shopId: string): Promise<boolean> {
    const latest = await this.prisma.db.agent.findFirst({
      where: { shopId, revokedAt: null, tokenHash: { not: null } },
      orderBy: { lastSeenAt: { sort: 'desc', nulls: 'last' } },
      select: { lastSeenAt: true },
    });
    return isAgentOnline(latest?.lastSeenAt);
  }

  /**
   * Can this shop print colour? "none" when it has PCs but no printer set to take colour (the
   * customer isn't offered colour); "offline" when its colour printers' PCs are all offline. A shop
   * with no PCs yet prints by hand, so colour is fine.
   */
  async colourPrinter(shopId: string): Promise<'ok' | 'offline' | 'none'> {
    const agents = await this.prisma.db.agent.findMany({ where: { shopId, revokedAt: null, tokenHash: { not: null } } });
    if (!agents.length) return 'ok';
    const withColour = agents.filter((a) => {
      const printers = (a.printers ?? []) as unknown as PrinterInfo[];
      const roles = printerRoles(printers, (a.settings ?? {}) as Record<string, string>, (a.printerRoles ?? {}) as Record<string, unknown>);
      return Object.values(roles).some((r) => r === 'color' || r === 'both');
    });
    if (!withColour.length) return 'none';
    return withColour.some((a) => isAgentOnline(a.lastSeenAt)) ? 'ok' : 'offline';
  }
}
