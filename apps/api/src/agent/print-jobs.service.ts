import { ConflictException, GoneException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Agent, fileKeys, notifyOrderChanged, Order, OrderFile, Prisma, PrintEventKind } from '@qrprint/db';
import {
  AgentJob,
  AgentStatusInput,
  formatPageList,
  isAgentOnline,
  OrderTransitionError,
  parsePageRange,
  pickPrinter,
  printerRoles,
  splitColour,
  sumatraPrintSettings,
  type PrinterInfo,
  type PrinterSlot,
} from '@qrprint/shared';
import { Subject } from 'rxjs';
import { PrismaService } from '../infra/prisma.service';
import { StorageService } from '../infra/storage.service';
import { OrderTransitionsService } from '../orders/order-transitions.service';

/** Orders whose files the agent may print. */
const RELEASED = ['queued', 'printing'] as const;
/** Files waiting for the printer (sent = the agent has it but has not started). */
const WAITING = ['processed', 'sent'] as const;

const kathmanduDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(d);

type FileWithOrder = OrderFile & { order: Order };

const printersOf = (agent: Pick<Agent, 'printers'> | null | undefined) => (agent?.printers ?? []) as unknown as PrinterInfo[];

/** SumatraPDF settings for the file on its assigned printer (`printers` = that PC's list). */
function printSettingsFor(f: Pick<OrderFile, 'copies' | 'sides' | 'colorMode' | 'printerName' | 'layout' | 'paperSize'>, kind: AgentJob['kind'], pages: string | null, printers: PrinterInfo[]) {
  const printer = printers.find((p) => p.name === f.printerName) ?? {};
  return sumatraPrintSettings({ copies: f.copies, pages, sides: f.sides, colorMode: f.colorMode, kind, layout: f.layout, paperSize: f.paperSize }, printer);
}

/** `printers` is the assigned PC's printer list (for duplex support). */
export function toAgentJob(f: FileWithOrder, printers: PrinterInfo[] = []): AgentJob {
  const printKey = f.printKey ?? '';
  // A photo with a layout prints the A4 page the worker built for it.
  const kind = f.kind === 'pdf' || printKey.endsWith('.pdf') ? 'pdf' : 'photo';
  const contentType = kind === 'pdf' ? 'application/pdf' : printKey.endsWith('.png') || f.declaredType === 'image/png' ? 'image/png' : 'image/jpeg';
  const pages =
    kind !== 'pdf' ? null : f.printPages ? f.printPages : f.pageRange && f.pageCount ? formatPageList(parsePageRange(f.pageRange, f.pageCount)) : null;
  return {
    id: f.id,
    orderId: f.orderId,
    pickupCode: f.order.pickupCode,
    fileName: f.originalName,
    kind,
    contentType,
    pageCount: f.pageCount ?? 1,
    pages,
    copies: f.copies,
    colorMode: f.colorMode,
    sides: f.sides,
    paperSize: f.paperSize,
    printer: f.printerName,
    printSettings: printSettingsFor(f, kind, pages, printers),
    fileAvailable: !f.filesDeletedAt && !!f.printKey,
    reprint: !!f.filesDeletedAt,
    releasedAt: f.order.releasedAt?.toISOString() ?? null,
  };
}

/**
 * The print side of an order. Status updates can arrive late and more than once (the agent
 * queues them while offline), so every step is idempotent: a file only ever moves forward.
 */
@Injectable()
export class PrintJobsService {
  private readonly logger = new Logger(PrintJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly transitions: OrderTransitionsService,
  ) {}

  /** A file was given to a PC: the gateway pushes it to that PC's socket. */
  readonly assigned = new Subject<{ agentId: string; job: AgentJob }>();
  private readonly dispatching = new Map<string, { again: boolean; done: Promise<void> }>();
  /**
   * PCs whose socket just closed. Their last heartbeat still looks fresh for up to 90 s, but a
   * crashed PC must not keep getting files meanwhile. (The dashboard keeps the 90 s rule, so a
   * short network blip doesn't flash "offline".)
   */
  private readonly disconnected = new Set<string>();

  setConnected(agentId: string, connected: boolean) {
    if (connected) this.disconnected.delete(agentId);
    else this.disconnected.add(agentId);
  }

  /**
   * Give every released, unclaimed file of the shop to one printer on one online PC: a printer
   * whose role takes the file's colour mode, with the fewest unprinted files. Files given to a
   * PC that went offline move to another one, unless the server's copy is gone (a same-day
   * reprint only the first PC still has).
   *
   * One run at a time per shop, and requests made during a run collapse into one more run
   * (it reads the current state, so it covers them all). Queuing a run per request backed up
   * by 30 s under a burst of order changes and heartbeats.
   */
  dispatch(shopId: string): Promise<void> {
    const running = this.dispatching.get(shopId);
    if (running) {
      running.again = true;
      return running.done;
    }
    const state = { again: false, done: Promise.resolve() };
    state.done = (async () => {
      try {
        do {
          state.again = false;
          await this.dispatchNow(shopId).catch((err) => this.logger.error(`dispatch for shop ${shopId} failed: ${String(err)}`));
        } while (state.again);
      } finally {
        this.dispatching.delete(shopId);
      }
    })();
    this.dispatching.set(shopId, state);
    return state.done;
  }

  /**
   * A mixed colour file prints in two parts: this row keeps the B/W pages, and a new part row
   * (priced at 0, the parent carries the price) prints the colour pages on a colour printer.
   */
  private async splitMixed(shopId: string) {
    const db = this.prisma.db;
    const mixed = await db.orderFile.findMany({
      where: { status: 'processed', colorPages: { not: null }, partOf: null, printPages: null, order: { shopId, status: { in: [...RELEASED] } } },
    });
    for (const f of mixed) {
      const split = splitColour(f.pageRange, f.colorPages!, f.pageCount ?? 1, f.sides);
      try {
        await db.$transaction([
          db.orderFile.create({
            data: {
              orderId: f.orderId,
              originalName: `${f.originalName} (colour pages)`,
              storageKey: f.storageKey,
              printKey: f.printKey,
              thumbnailKey: f.thumbnailKey,
              declaredType: f.declaredType,
              sizeBytes: f.sizeBytes,
              kind: f.kind,
              pageCount: f.pageCount,
              copies: f.copies,
              colorMode: 'color',
              sides: f.sides,
              paperSize: f.paperSize,
              colorPages: f.colorPages,
              printPages: formatPageList(split.colourPrint),
              partOf: f.id,
              status: 'processed',
            },
          }),
          db.orderFile.update({ where: { id: f.id }, data: { printPages: formatPageList(split.bwPrint) } }),
        ]);
      } catch (err) {
        // Another run split it first.
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      }
    }
  }

  private async dispatchNow(shopId: string) {
    const db = this.prisma.db;
    await this.splitMixed(shopId);
    const files = await db.orderFile.findMany({
      where: { status: 'processed', order: { shopId, status: { in: [...RELEASED] } } },
      include: { order: true },
      orderBy: [{ order: { releasedAt: 'asc' } }, { createdAt: 'asc' }],
    });
    if (!files.length) return;
    const agents = await db.agent.findMany({ where: { shopId, revokedAt: null, tokenHash: { not: null } }, orderBy: { createdAt: 'asc' } });
    const online = agents.filter((a) => isAgentOnline(a.lastSeenAt) && !this.disconnected.has(a.id));
    const onlineIds = new Set(online.map((a) => a.id));
    const pinned = (f: OrderFile) => !!f.filesDeletedAt && !!f.agentId;
    const todo = files.filter((f) => !f.agentId || !f.printerName || (!onlineIds.has(f.agentId) && !pinned(f)));
    if (!todo.length || !online.length) return;

    const loads = await db.orderFile.groupBy({
      by: ['agentId', 'printerName'],
      where: { agentId: { in: [...onlineIds] }, status: { in: ['processed', 'sent', 'printing'] }, order: { status: { in: [...RELEASED] } } },
      _count: { _all: true },
    });
    const loadOf = (agentId: string, printer: string) => loads.find((l) => l.agentId === agentId && l.printerName === printer)?._count._all ?? 0;
    const slots: PrinterSlot[] = online.flatMap((a) => {
      const printers = printersOf(a);
      const roles = printerRoles(printers, (a.settings ?? {}) as Record<string, string>, (a.printerRoles ?? {}) as Record<string, unknown>);
      return printers.map((p) => ({ agentId: a.id, printer: p.name, role: roles[p.name] ?? 'off', load: loadOf(a.id, p.name), paperSizes: p.paperSizes }));
    });

    for (const f of todo) {
      const candidates = pinned(f) ? slots.filter((s) => s.agentId === f.agentId) : slots;
      const slot = pickPrinter(f.colorMode, candidates, f.paperSize);
      if (!slot) continue; // no printer takes it (yet): it waits, and the board shows "Waiting for a printer"
      const { count } = await db.orderFile.updateMany({
        where: { id: f.id, status: 'processed', agentId: f.agentId, printerName: f.printerName },
        data: { agentId: slot.agentId, printerName: slot.printer },
      });
      if (!count) continue; // changed meanwhile; the next run picks it up
      slot.load++;
      const pc = online.find((a) => a.id === slot.agentId);
      this.assigned.next({ agentId: slot.agentId, job: toAgentJob({ ...f, agentId: slot.agentId, printerName: slot.printer }, printersOf(pc)) });
    }
  }

  /** Catch-up after a reconnect: this PC's files, released and not printing yet. Oldest first. */
  async pending(agent: Agent): Promise<AgentJob[]> {
    await this.dispatch(agent.shopId);
    const files = await this.prisma.db.orderFile.findMany({
      where: { agentId: agent.id, status: { in: [...WAITING] }, order: { shopId: agent.shopId, status: { in: [...RELEASED] } } },
      include: { order: true },
      orderBy: [{ order: { releasedAt: 'asc' } }, { createdAt: 'asc' }],
    });
    // The PC's printer list as of now: pending runs on connect, after the heartbeat may have changed it.
    const fresh = await this.prisma.db.agent.findUnique({ where: { id: agent.id }, select: { printers: true } });
    return files.map((f) => toAgentJob(f, printersOf(fresh ?? agent)));
  }

  /** The shop of an order that is released for printing, or null. Order changes trigger a dispatch only for these. */
  async releasedShop(orderId: string): Promise<string | null> {
    const order = await this.prisma.db.order.findUnique({ where: { id: orderId }, select: { shopId: true, status: true } });
    return order && (RELEASED as readonly string[]).includes(order.status) ? order.shopId : null;
  }

  private async fileForAgent(agent: Agent, fileId: string): Promise<FileWithOrder> {
    const file = await this.prisma.db.orderFile.findFirst({ where: { id: fileId, order: { shopId: agent.shopId } }, include: { order: true } });
    if (!file) throw new NotFoundException('This print job was not found.');
    return file;
  }

  private notMine(file: OrderFile, agent: Agent) {
    return file.agentId !== agent.id;
  }

  /** A 5-minute signed URL for the file to print. */
  async fileUrl(agent: Agent, fileId: string) {
    const file = await this.fileForAgent(agent, fileId);
    if (!(RELEASED as readonly string[]).includes(file.order.status)) throw new ConflictException('This job is not released for printing.');
    if (this.notMine(file, agent)) throw new ConflictException('This job was given to another PC. Skip it.');
    if (file.filesDeletedAt || !file.printKey) throw new GoneException('This file was already deleted from the server. Print the copy saved on this PC.');
    const job = toAgentJob(file);
    return { url: await this.storage.downloadUrl(file.printKey), contentType: job.contentType, sizeBytes: file.sizeBytes, fileName: file.originalName };
  }

  /** sent, printing, done or failed, reported by the agent. */
  async report(agent: Agent, fileId: string, input: AgentStatusInput) {
    const file = await this.fileForAgent(agent, fileId);
    const actor = `agent:${agent.id}`;
    const message = [input.message, input.printer ? `printer: ${input.printer}` : null].filter(Boolean).join(' · ') || null;

    const moves: Record<AgentStatusInput['event'], { from: OrderFile['status'][]; to: OrderFile['status'] }> = {
      sent: { from: ['processed'], to: 'sent' },
      printing: { from: ['processed', 'sent'], to: 'printing' },
      done: { from: ['processed', 'sent', 'printing'], to: 'done' },
      failed: { from: ['processed', 'sent', 'printing'], to: 'failed' },
    };
    const move = moves[input.event];

    // Only the PC the file was given to may report on it. "sent" is the claim: the agent
    // prints only after it succeeds, so two PCs never print the same file.
    if (this.notMine(file, agent)) throw new ConflictException('This job was given to another PC. Skip it.');
    const { count } = await this.prisma.db.orderFile.updateMany({
      where: { id: file.id, agentId: agent.id, status: { in: move.from } },
      data: { status: move.to, errorMessage: input.event === 'failed' ? input.message ?? 'The printer reported a problem.' : null },
    });
    // The claim answer carries the latest printer and its settings; the agent prints with these.
    const job = toAgentJob(file, printersOf(agent));
    const answer = { ok: true, printer: file.printerName, printSettings: job.printSettings };
    if (count === 0) return { ...answer, status: file.status, ignored: true }; // repeat or stale update

    await this.prisma.db.printEvent.create({
      data: { orderFileId: file.id, agentId: agent.id, event: input.event as PrintEventKind, message, createdAt: input.at ? new Date(input.at) : undefined },
    });

    // Only the first file of an order moves it to Printing; skip the transaction for the rest.
    if ((input.event === 'printing' || input.event === 'done') && file.order.status === 'queued') await this.orderMove(file.orderId, 'start_printing', actor);
    if (input.event === 'done') {
      // Deleting from R2 doesn't hold up the answer to the PC; the nightly cleanup catches failures.
      void this.deleteStoredFile(file);
      const left = await this.prisma.db.orderFile.count({ where: { orderId: file.orderId, status: { notIn: ['done', 'rejected', 'uploading'] } } });
      if (left === 0) await this.orderMove(file.orderId, 'print_done', actor);
    }
    if (input.event === 'failed') await this.orderMove(file.orderId, 'print_failed', actor, message ?? undefined);

    await notifyOrderChanged(this.prisma.db, file.orderId);
    return { ...answer, status: move.to, ignored: false };
  }

  /** Order-level move that may already have happened (another file got there first). */
  private async orderMove(orderId: string, event: 'start_printing' | 'print_done' | 'print_failed', actor: string, message?: string) {
    try {
      await this.transitions.apply({ orderId, event, actor, message });
    } catch (err) {
      if (err instanceof OrderTransitionError || err instanceof ConflictException) return;
      throw err;
    }
  }

  /** "Delete files from R2 right after the job is marked done." Page counts and prices stay for reports. */
  private async deleteStoredFile(file: OrderFile) {
    const keys = fileKeys(file);
    try {
      // The two parts of a mixed colour file share the upload: delete it once both have printed.
      const parentId = file.partOf ?? file.id;
      const parts = file.colorPages
        ? await this.prisma.db.orderFile.findMany({ where: { OR: [{ id: parentId }, { partOf: parentId }] }, select: { id: true, status: true } })
        : [{ id: file.id, status: 'done' }];
      if (parts.some((p) => p.status !== 'done')) return;
      await this.storage.deleteMany(keys);
      await this.prisma.db.orderFile.updateMany({ where: { id: { in: parts.map((p) => p.id) } }, data: { filesDeletedAt: new Date() } });
    } catch (err) {
      // The nightly cleanup and the bucket's 24-hour rule catch anything missed here.
      this.logger.warn(`Could not delete files of ${file.id}: ${String(err)}`);
    }
  }

  /**
   * Same-day reprint. Without a choice the server picks a printer again; with one, it goes to
   * that printer. Once the server's copy is deleted, only the PC that printed it has the file.
   */
  async reprint(shopId: string, userId: string, fileId: string, target?: { agentId: string; printer: string }) {
    const db = this.prisma.db;
    const file = await db.orderFile.findFirst({ where: { id: fileId, order: { shopId } }, include: { order: true, agent: true } });
    if (!file) throw new NotFoundException('This file was not found.');
    if (!['done', 'failed', 'printing', 'sent'].includes(file.status)) throw new ConflictException('This file has not been printed yet.');
    const releasedDay = file.order.releasedAt ?? file.order.createdAt;
    if (kathmanduDay(releasedDay) !== kathmanduDay(new Date())) {
      throw new ConflictException("Reprints are for today's orders. The file has been deleted and the shop PC clears its copies at the end of the day.");
    }
    const onlyOnPc = !!file.filesDeletedAt && !!file.agentId;
    let assignment: { agentId: string | null; printerName: string | null };
    let targetPrinters: PrinterInfo[] = [];
    if (target) {
      const agent = await db.agent.findFirst({ where: { id: target.agentId, shopId, revokedAt: null, tokenHash: { not: null } } });
      const printers = printersOf(agent);
      targetPrinters = printers;
      if (!agent || !printers.some((p) => p.name === target.printer)) throw new NotFoundException('That printer was not found. Check the Shop PCs list.');
      if (onlyOnPc && agent.id !== file.agentId) {
        throw new ConflictException(`The server copy is deleted; only ${file.agent?.deviceName || 'the PC that printed it'} still has this file. Pick one of its printers.`);
      }
      assignment = { agentId: agent.id, printerName: target.printer };
    } else {
      // Keep the PC if only it has the file; the printer is chosen again either way.
      assignment = { agentId: onlyOnPc ? file.agentId : null, printerName: null };
    }
    await db.orderFile.update({ where: { id: file.id }, data: { status: 'processed', errorMessage: null, ...assignment } });
    if (['ready', 'failed', 'completed'].includes(file.order.status)) {
      await this.transitions.apply({ orderId: file.orderId, shopId, event: 'reprint', actor: `shop:${userId}` });
    } else {
      await notifyOrderChanged(db, file.orderId);
    }
    if (target) {
      // A chosen printer is already assigned, so dispatch won't push it: do it here.
      const fresh = await db.orderFile.findUnique({ where: { id: file.id }, include: { order: true } });
      if (fresh) this.assigned.next({ agentId: target.agentId, job: toAgentJob(fresh, targetPrinters) });
    } else {
      await this.dispatch(shopId);
    }
  }

  /** The shop saw a jam or a bad print the agent didn't notice. */
  async markFailed(shopId: string, userId: string, fileId: string, message?: string) {
    const file = await this.prisma.db.orderFile.findFirst({ where: { id: fileId, order: { shopId } } });
    if (!file) throw new NotFoundException('This file was not found.');
    const reason = message?.trim() || 'Marked failed by the shop.';
    const { count } = await this.prisma.db.orderFile.updateMany({
      where: { id: file.id, status: { in: ['processed', 'sent', 'printing', 'done'] } },
      data: { status: 'failed', errorMessage: reason },
    });
    if (count === 0) throw new ConflictException('This file cannot be marked failed now.');
    await this.prisma.db.printEvent.create({ data: { orderFileId: file.id, event: 'failed', message: `shop:${userId}: ${reason}` } });
    await this.orderMove(file.orderId, 'print_failed', `shop:${userId}`, reason);
    await notifyOrderChanged(this.prisma.db, file.orderId);
  }
}
