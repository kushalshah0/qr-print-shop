import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fileKeys, notifyOrderChanged, OrderFile, Prisma, recalculateOrder, storageKeys } from '@qrprint/db';
import {
  type CardInfo,
  CheckoutInput,
  IdCardInput,
  type ColorMode,
  type Layout,
  type PaperSize,
  type Sides,
  CreateOrderInput,
  formatRupees,
  PAYMENT_CLAIM_TTL_MS,
  DRAFT_TTL_MS,
  defaultPerPage,
  findRule,
  isBuiltLayout,
  perPageError,
  generatePickupCode,
  MAX_FILES_PER_ORDER,
  parsePageRange,
  splitColour,
  RegisterFileInput,
  UpdateFileOptionsInput,
  UploadUrlInput,
} from '@qrprint/shared';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../infra/prisma.service';
import { QueueService } from '../infra/queue.service';
import { StorageService } from '../infra/storage.service';
import { OrderTransitionsService } from './order-transitions.service';
import { ShopLimits } from '../common/shop-limits';
import { AgentsService } from '../agent/agents.service';

const NO_COLOUR = 'This shop has no colour printer right now. Choose B/W.';
import { shopOpenNow } from '../shop/shop-settings.service';

/** Orders whose pickup code must not be reused. */
const ACTIVE_STATUSES = ['draft', 'awaiting_payment', 'payment_claimed', 'queued', 'printing', 'ready', 'failed'] as const;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly queue: QueueService,
    private readonly limits: ShopLimits,
    private readonly transitions: OrderTransitionsService,
    private readonly agents: AgentsService,
  ) {}

  /** Colour needs a printer set up for it, once the shop has PCs. */
  private async requireColour(shopId: string) {
    if ((await this.agents.colourPrinter(shopId)) === 'none') throw new BadRequestException(NO_COLOUR);
  }

  private get db() {
    return this.prisma.db;
  }

  async create(input: CreateOrderInput) {
    const shop = await this.db.shop.findUnique({ where: { slug: input.shopSlug } });
    if (!shop || shop.status !== 'active') throw new NotFoundException('We could not find this shop. Scan the QR code again.');
    if (!shopOpenNow(shop)) throw new ConflictException('This shop is closed right now. Try again when it opens.');
    this.limits.order(shop.id);

    const pickupCode = await this.uniquePickupCode(shop.id);
    const order = await this.db.order.create({
      data: {
        shopId: shop.id,
        pickupCode,
        customerPhone: input.customerPhone?.replace(/\s+/g, ''),
        expiresAt: new Date(Date.now() + DRAFT_TTL_MS),
      },
    });
    return this.view(order.id);
  }

  private async uniquePickupCode(shopId: string): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = generatePickupCode();
      const clash = await this.db.order.findFirst({
        where: { shopId, pickupCode: code, status: { in: [...ACTIVE_STATUSES] } },
        select: { id: true },
      });
      if (!clash) return code;
    }
    throw new ConflictException('The shop is very busy. Try again in a minute.');
  }

  private async draftOrder(orderId: string) {
    const order = await this.db.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('This order was not found. It may have expired.');
    if (order.status !== 'draft') throw new ConflictException('This order has been sent to the shop and can no longer be changed.');
    return order;
  }

  /** Step 1 of an upload: create the file row and hand back a signed PUT URL straight to R2. */
  async createUploadUrl(orderId: string, input: UploadUrlInput) {
    const order = await this.draftOrder(orderId);
    const count = await this.db.orderFile.count({ where: { orderId, status: { not: 'rejected' } } });
    if (count >= MAX_FILES_PER_ORDER) throw new BadRequestException(`An order can have up to ${MAX_FILES_PER_ORDER} files.`);
    this.limits.upload(order.shopId);

    const fileId = randomUUID();
    const key = storageKeys.upload(order.id, fileId);
    await this.db.orderFile.create({
      data: {
        id: fileId,
        orderId: order.id,
        originalName: input.fileName.slice(0, 200),
        storageKey: key,
        declaredType: input.contentType,
        sizeBytes: input.size,
        status: 'uploading',
      },
    });
    const uploadUrl = await this.storage.uploadUrl(key, input.contentType);
    return { fileId, uploadUrl, method: 'PUT' as const, headers: { 'Content-Type': input.contentType } };
  }

  /** ID card copy, step 1: one file row with both photos' keys and corners, and a signed PUT URL for each photo. */
  async createIdCard(orderId: string, input: IdCardInput) {
    const order = await this.draftOrder(orderId);
    const count = await this.db.orderFile.count({ where: { orderId, status: { not: 'rejected' } } });
    if (count >= MAX_FILES_PER_ORDER) throw new BadRequestException(`An order can have up to ${MAX_FILES_PER_ORDER} files.`);
    // Two photos count as two uploads against the shop's hourly limit.
    this.limits.upload(order.shopId);
    this.limits.upload(order.shopId);

    const rules = await this.db.priceRule.findMany({ where: { shopId: order.shopId } });
    findRule(rules, { colorMode: input.colorMode, sides: 'single', paperSize: input.paperSize, layout: 'id_card' }); // throws if not offered
    if (input.colorMode === 'color') await this.requireColour(order.shopId);

    const fileId = randomUUID();
    const frontKey = storageKeys.upload(order.id, fileId);
    const backKey = storageKeys.back(order.id, fileId);
    const cardInfo: CardInfo = { doc: input.doc, front: input.front.corners, back: input.back.corners };
    await this.db.orderFile.create({
      data: {
        id: fileId,
        orderId: order.id,
        originalName: input.doc === 'card' ? 'ID card copy' : 'Certificate copy',
        storageKey: frontKey,
        backKey,
        cardInfo: cardInfo as unknown as Prisma.InputJsonValue,
        layout: 'id_card',
        paperSize: input.paperSize,
        colorMode: input.colorMode,
        declaredType: input.front.contentType,
        sizeBytes: input.front.size + input.back.size,
        status: 'uploading',
      },
    });
    const [front, back] = await Promise.all([
      this.storage.uploadUrl(frontKey, input.front.contentType),
      this.storage.uploadUrl(backKey, input.back.contentType),
    ]);
    return {
      fileId,
      front: { uploadUrl: front, method: 'PUT' as const, headers: { 'Content-Type': input.front.contentType } },
      back: { uploadUrl: back, method: 'PUT' as const, headers: { 'Content-Type': input.back.contentType } },
    };
  }

  /** Step 2: the browser finished the PUT; check it landed and start processing. */
  async registerFile(orderId: string, input: RegisterFileInput) {
    await this.draftOrder(orderId);
    const file = await this.db.orderFile.findFirst({ where: { id: input.fileId, orderId } });
    if (!file) throw new NotFoundException('This file was not found.');
    if (file.status !== 'uploading') return this.view(orderId);

    const head = file.storageKey ? await this.storage.head(file.storageKey) : null;
    const back = file.backKey ? await this.storage.head(file.backKey) : null;
    if (!head || (file.backKey && !back)) throw new BadRequestException('The upload did not finish. Try uploading the file again.');

    await this.db.orderFile.update({ where: { id: file.id }, data: { status: 'processing', sizeBytes: head.size + (back?.size ?? 0) } });
    await this.queue.processFile({ fileId: file.id });
    return this.view(orderId);
  }

  /**
   * Copies, colour, sides, page range, and a photo's layout. Validated here so the customer gets
   * the error straight away. A new layout sends the photo back to the worker to build its page.
   */
  async updateFile(orderId: string, fileId: string, input: UpdateFileOptionsInput) {
    const order = await this.draftOrder(orderId);
    const file = await this.db.orderFile.findFirst({ where: { id: fileId, orderId } });
    if (!file) throw new NotFoundException('This file was not found.');
    if (file.status === 'rejected') throw new ConflictException('This file could not be used. Remove it and upload another.');

    if (file.layout === 'id_card') {
      if (input.layout !== undefined && input.layout !== 'id_card') throw new BadRequestException('An ID card copy keeps its layout. Remove it to print the photos another way.');
      if (input.sides === 'double') throw new BadRequestException('An ID card copy prints front and back on one side of the page.');
      if (input.pageRange) throw new BadRequestException('An ID card copy is a single page, so it has no page range.');
      if (input.perPage != null) throw new BadRequestException('An ID card copy has one front and one back on the page.');
    } else if (input.layout === 'id_card') {
      throw new BadRequestException('Use "ID card copy" to add the front and back of a card.');
    }
    const layout = input.layout ?? file.layout;
    const layoutChanged = layout !== file.layout;
    const next = {
      copies: input.copies ?? file.copies,
      colorMode: input.colorMode ?? file.colorMode,
      // Layouts print on one side.
      sides: isBuiltLayout(layout) ? ('single' as const) : (input.sides ?? file.sides),
      paperSize: input.paperSize ?? file.paperSize,
      layout,
      perPage: input.perPage !== undefined ? input.perPage : layoutChanged ? defaultPerPage(layout) : file.perPage,
      pageRange: input.pageRange === undefined ? file.pageRange : input.pageRange?.trim() || null,
      // Choosing B/W or Colour for every page ends mixed colour.
      colorPages: input.colorPages !== undefined ? input.colorPages?.trim() || null : input.colorMode ? null : file.colorPages,
    };
    if (next.colorPages) {
      if (file.kind !== 'pdf' || (file.pageCount ?? 0) < 2 || next.layout !== 'fit') {
        throw new BadRequestException('Mixed colour is for PDFs with more than one page.');
      }
      // The rest of the pages print B/W.
      next.colorMode = 'bw';
    }
    if (next.paperSize !== 'A4' && (next.layout === 'passport' || next.layout === 'n_up')) {
      throw new BadRequestException('Photo layouts print on A4. Choose A4, or print the photo on its own page.');
    }
    if (isBuiltLayout(next.layout) && next.layout !== 'id_card') {
      // `kind` is set once the photo is first checked; a later change while its page is being rebuilt is fine.
      if (file.kind !== 'photo') throw new BadRequestException(file.kind ? 'Layouts are for photos.' : 'Wait until the photo is checked, then choose a layout.');
      if (input.sides === 'double') throw new BadRequestException('Photo layouts print on one side.');
    }
    const perPageMessage = perPageError(next.layout, next.perPage);
    if (perPageMessage) throw new BadRequestException(perPageMessage);
    if (file.kind === 'photo' && next.pageRange) {
      throw new BadRequestException('A photo is a single page, so it has no page range.');
    }
    const rules = await this.db.priceRule.findMany({ where: { shopId: order.shopId } });
    findRule(rules, next); // throws PricingError if the shop has no price for this combination
    if (file.pageCount != null) parsePageRange(next.pageRange, file.pageCount); // throws PageRangeError
    // Checked when the customer picks colour, so a file chosen earlier can still change its copies.
    if (input.colorMode === 'color' || input.colorPages?.trim()) await this.requireColour(order.shopId);
    if (next.colorPages) {
      findRule(rules, { ...next, colorMode: 'color' });
      splitColour(next.pageRange, next.colorPages, file.pageCount!, next.sides); // throws PageRangeError
    }

    // A new layout rebuilds a photo's page; a new paper size rebuilds an ID card copy's page.
    const rebuild =
      next.layout === 'id_card' ? next.paperSize !== file.paperSize : next.layout !== file.layout || next.perPage !== file.perPage;
    // Write only what this request changed: concurrent taps on different options must not
    // overwrite each other with stale values.
    const changed = new Set(Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined));
    if (next.colorPages !== file.colorPages) ['colorPages', 'colorMode'].forEach((k) => changed.add(k));
    if (rebuild && next.layout !== 'id_card') ['layout', 'perPage', 'sides'].forEach((k) => changed.add(k));
    const changes: Record<string, unknown> = Object.fromEntries(Object.entries(next).filter(([k]) => changed.has(k)));
    if (rebuild) changes.status = 'processing';
    await this.db.$transaction(async (tx) => {
      await tx.orderFile.update({ where: { id: file.id }, data: changes });
      await recalculateOrder(tx, orderId);
      await notifyOrderChanged(tx, orderId);
    });
    if (rebuild) await this.queue.processFile({ fileId: file.id });
    return this.view(orderId);
  }

  async removeFile(orderId: string, fileId: string) {
    await this.draftOrder(orderId);
    const file = await this.db.orderFile.findFirst({ where: { id: fileId, orderId } });
    if (!file) throw new NotFoundException('This file was not found.');
    await this.db.$transaction(async (tx) => {
      await tx.orderFile.delete({ where: { id: file.id } });
      await recalculateOrder(tx, orderId);
      await notifyOrderChanged(tx, orderId);
    });
    await this.storage.deleteMany(fileKeys(file));
    return this.view(orderId);
  }

  /**
   * Customer picks how to pay. Shop QR and cash at the counter hold the job until the shop
   * confirms; pay at pickup sends it straight to the printer (if the shop allows it and the
   * amount is under its limit). Choosing again while still unpaid switches the method.
   */
  async checkout(orderId: string, input: CheckoutInput) {
    let order = await this.db.order.findUnique({ where: { id: orderId }, include: { shop: true, files: true } });
    if (!order) throw new NotFoundException('This order was not found. It may have expired.');

    if (order.status === 'awaiting_payment' && order.paymentStatus === 'unpaid') {
      // Switching method: back to draft first, so the same checks run again.
      await this.transitions.apply({ orderId, event: 'reopen', actor: 'customer', data: { paymentMethod: null } });
      order = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: { shop: true, files: true } });
    }
    if (order.status !== 'draft') throw new ConflictException('This order has already been sent to the shop.');

    const files = order.files.filter((f) => f.status !== 'rejected');
    if (files.some((f) => f.status === 'uploading' || f.status === 'processing')) {
      throw new ConflictException('Some files are still being checked. Wait a moment, then try again.');
    }
    if (files.length === 0) throw new BadRequestException('Add at least one file to print.');
    if (files.some((f) => f.errorMessage)) throw new BadRequestException('Fix the files marked in red before paying.');

    const total = await recalculateOrder(this.db, orderId);
    const now = new Date();

    if (input.choice === 'pickup') {
      if (!order.shop.allowPayAtPickup) throw new BadRequestException('This shop does not take payment at pickup. Pay by QR or at the counter.');
      if (total > order.shop.payAtPickupLimitPaisa) {
        throw new BadRequestException(`Pay at pickup is for orders up to ${formatRupees(order.shop.payAtPickupLimitPaisa)}. Pay by QR or at the counter.`);
      }
      await this.transitions.apply({
        orderId,
        event: 'checkout_pay_at_pickup',
        actor: 'customer',
        paymentMode: 'pay_at_pickup',
        data: { paymentMethod: 'pickup', releasedAt: now, customerMessage: null },
      });
    } else {
      if (input.choice === 'qr') {
        const qrCount = await this.db.shopQrCode.count({ where: { shopId: order.shopId, enabled: true } });
        if (qrCount === 0) throw new BadRequestException('This shop has not added a payment QR yet. Pay at the counter.');
      }
      await this.transitions.apply({
        orderId,
        event: 'checkout_pay_first',
        actor: 'customer',
        paymentMode: 'pay_first',
        data: {
          paymentMethod: input.choice === 'qr' ? 'static_qr' : 'counter',
          customerMessage: null,
          expiresAt: new Date(now.getTime() + PAYMENT_CLAIM_TTL_MS),
        },
      });
    }
    return this.view(orderId);
  }

  /** "I've paid": the customer paid the shop's QR. Nothing prints until the shop confirms. */
  async claimPaid(orderId: string) {
    const order = await this.db.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('This order was not found. It may have expired.');
    if (order.status === 'payment_claimed') return this.view(orderId); // double tap
    if (order.paymentMethod !== 'static_qr') throw new ConflictException('Pay at the counter. The shop will confirm your payment there.');

    await this.transitions.apply({
      orderId,
      event: 'claim_paid',
      payment: 'claim',
      actor: 'customer',
      data: { customerMessage: null, expiresAt: new Date(Date.now() + PAYMENT_CLAIM_TTL_MS) },
      effects: async (tx, before) => {
        await tx.payment.create({ data: { orderId, method: 'static_qr', amountPaisa: before.totalPaisa, status: 'claimed' } });
      },
    });
    return this.view(orderId);
  }

  /** The customer's view of an order. Storage keys never leave the server; thumbnails are 5-minute signed URLs. */
  async view(orderId: string) {
    const order = await this.db.order.findUnique({
      where: { id: orderId },
      include: { shop: { select: { id: true, slug: true, name: true, address: true } }, files: { orderBy: { createdAt: 'asc' } } },
    });
    if (!order) throw new NotFoundException('This order was not found. It may have expired.');

    const files = await Promise.all(order.files.filter((f) => !f.partOf).map((f) => this.fileView(f)));

    let queuePosition: number | null = null;
    if (order.status === 'queued' && order.releasedAt) {
      queuePosition =
        (await this.db.order.count({
          where: { shopId: order.shopId, status: { in: ['queued', 'printing'] }, releasedAt: { lt: order.releasedAt } },
        })) + 1;
    }

    // The shop's QR images: while paying by QR, and again on the Ready screen for pay at pickup.
    const showQr =
      (order.paymentMethod === 'static_qr' && (order.status === 'awaiting_payment' || order.status === 'payment_claimed')) ||
      (order.paymentMode === 'pay_at_pickup' && order.paymentStatus === 'unpaid' && order.status === 'ready');
    const qrCodes = showQr
      ? await Promise.all(
          (await this.db.shopQrCode.findMany({ where: { shopId: order.shopId, enabled: true }, orderBy: { createdAt: 'asc' } })).map(
            async (q) => ({ id: q.id, label: q.label, imageUrl: await this.storage.downloadUrl(q.imageKey) }),
          ),
        )
      : [];

    // Payment options, for the "How do you want to pay?" screen.
    let payAtPickup: { limitPaisa: number } | null = null;
    let qrLabels: string[] = [];
    // Photo layouts the shop prices per sheet (passport), for the options screen.
    let layoutPrices: { layout: Layout; colorMode: ColorMode; pricePerPagePaisa: number }[] = [];
    // Page prices by paper size, for the paper choice and the ID card copy screen.
    let pagePrices: { paperSize: PaperSize; colorMode: ColorMode; sides: Sides; pricePerPagePaisa: number }[] = [];
    let colourPrinter: 'ok' | 'offline' | 'none' = 'ok';
    if (order.status === 'draft') {
      colourPrinter = await this.agents.colourPrinter(order.shopId);
      const shop = await this.db.shop.findUniqueOrThrow({
        where: { id: order.shopId },
        select: {
          allowPayAtPickup: true,
          payAtPickupLimitPaisa: true,
          qrCodes: { where: { enabled: true }, select: { label: true } },
          priceRules: { select: { layout: true, colorMode: true, sides: true, paperSize: true, pricePerPagePaisa: true } },
        },
      });
      payAtPickup = shop.allowPayAtPickup ? { limitPaisa: shop.payAtPickupLimitPaisa } : null;
      qrLabels = shop.qrCodes.map((q) => q.label);
      layoutPrices = shop.priceRules
        .filter((r) => r.layout !== 'fit' && r.paperSize === 'A4')
        .map(({ layout, colorMode, pricePerPagePaisa }) => ({ layout, colorMode, pricePerPagePaisa }));
      pagePrices = shop.priceRules
        .filter((r) => r.layout === 'fit')
        .map(({ paperSize, colorMode, sides, pricePerPagePaisa }) => ({ paperSize, colorMode, sides, pricePerPagePaisa }));
    }

    return {
      id: order.id,
      shop: { slug: order.shop.slug, name: order.shop.name, address: order.shop.address },
      pickupCode: order.pickupCode,
      status: order.status,
      paymentMode: order.paymentMode,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      totalPaisa: order.totalPaisa,
      customerMessage: order.customerMessage,
      queuePosition,
      qrCodes,
      payAtPickup,
      qrLabels,
      layoutPrices,
      pagePrices,
      colourPrinter,
      createdAt: order.createdAt,
      expiresAt: order.expiresAt,
      files,
    };
  }

  private async fileView(f: OrderFile) {
    const showThumb = f.thumbnailKey && !f.filesDeletedAt;
    return {
      id: f.id,
      name: f.originalName,
      kind: f.kind,
      status: f.status,
      pageCount: f.pageCount,
      copies: f.copies,
      colorMode: f.colorMode,
      sides: f.sides,
      paperSize: f.paperSize,
      layout: f.layout,
      perPage: f.perPage,
      doc: (f.cardInfo as unknown as CardInfo | null)?.doc ?? null,
      pageRange: f.pageRange,
      colorPages: f.colorPages,
      detectedColorPages: f.detectedColorPages,
      billablePages: f.billablePages,
      pricePaisa: f.pricePaisa,
      error: f.errorMessage,
      thumbnailUrl: showThumb ? await this.storage.downloadUrl(f.thumbnailKey!) : null,
    };
  }
}

export type OrderView = Awaited<ReturnType<OrdersService['view']>>;
