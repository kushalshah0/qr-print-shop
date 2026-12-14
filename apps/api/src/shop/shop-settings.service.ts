import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Shop, storageKeys } from '@qrprint/db';
import {
  type Layout,
  nextOpening,
  OpenHours,
  QrCodeUpdateInput,
  shopMinOrder,
  ShopPricesInput,
  ShopSettingsInput,
  withinHours,
} from '@qrprint/shared';
import { randomUUID } from 'node:crypto';
import type { ShopUserContext } from '../auth/auth.types';
import { config } from '../config';
import { PrismaService } from '../infra/prisma.service';
import { StorageService } from '../infra/storage.service';

export const MAX_QR_CODES = 6;
export const MAX_QR_BYTES = 2 * 1024 * 1024;

/** Is the shop taking orders right now: the switch is on and it is inside its hours. */
export function shopOpenNow(shop: Pick<Shop, 'isOpen' | 'openHours'>, now = new Date()): boolean {
  return shop.isOpen && withinHours(shop.openHours as OpenHours | null, now);
}

/** Open/closed facts the customer page and dashboard show. */
export function openState(shop: Pick<Shop, 'isOpen' | 'openHours'>, now = new Date()) {
  const hours = (shop.openHours ?? null) as OpenHours | null;
  return {
    isOpen: shopOpenNow(shop, now),
    takingOrders: shop.isOpen,
    openHours: hours,
    // Only meaningful when closed by the schedule; when the switch is off nobody knows when it reopens.
    nextOpening: shop.isOpen && !withinHours(hours, now) ? nextOpening(hours, now) : null,
  };
}

/** PNG or JPEG, by file signature. */
function imageType(buf: Buffer): { ext: 'png' | 'jpg'; contentType: string } | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', contentType: 'image/png' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', contentType: 'image/jpeg' };
  return null;
}

/** Shop details, hours, prices and payment setup, edited from the dashboard's Settings page. */
@Injectable()
export class ShopSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private ownerOnly(user: ShopUserContext) {
    if (user.role !== 'owner') throw new ForbiddenException('Only the shop owner can change settings.');
  }

  async get(shopId: string) {
    const shop = await this.prisma.db.shop.findUniqueOrThrow({
      where: { id: shopId },
      include: { priceRules: true, qrCodes: { orderBy: { createdAt: 'asc' } } },
    });
    const pageRules = shop.priceRules.filter((r) => r.layout === 'fit' && r.paperSize === 'A4');
    return {
      slug: shop.slug,
      name: shop.name,
      address: shop.address,
      phone: shop.phone,
      shopUrl: `${config.webUrl}/s/${shop.slug}`,
      ...openState(shop),
      allowPayAtPickup: shop.allowPayAtPickup,
      payAtPickupLimitPaisa: shop.payAtPickupLimitPaisa,
      minOrderPaisa: shopMinOrder(pageRules),
      prices: pageRules.map((r) => ({ colorMode: r.colorMode, sides: r.sides, pricePerPagePaisa: r.pricePerPagePaisa })),
      // Per sheet; a missing one is not offered to customers.
      // Page prices on A3 and Legal; a missing one is not offered.
      sizePrices: shop.priceRules
        .filter((r) => r.layout === 'fit' && r.paperSize !== 'A4')
        .map((r) => ({ paperSize: r.paperSize, colorMode: r.colorMode, sides: r.sides, pricePerPagePaisa: r.pricePerPagePaisa })),
      layoutPrices: shop.priceRules
        .filter((r) => r.layout !== 'fit' && r.paperSize === 'A4')
        .map((r) => ({ layout: r.layout, colorMode: r.colorMode, pricePerPagePaisa: r.pricePerPagePaisa })),
      qrCodes: await Promise.all(
        shop.qrCodes.map(async (q) => ({ id: q.id, label: q.label, enabled: q.enabled, imageUrl: await this.storage.downloadUrl(q.imageKey, 3600) })),
      ),
    };
  }

  async update(user: ShopUserContext, input: ShopSettingsInput) {
    // Staff may open and close the shop; everything else is the owner's.
    const { isOpen, ...rest } = input;
    if (Object.keys(rest).length) this.ownerOnly(user);
    const data: Prisma.ShopUpdateInput = { ...rest, openHours: undefined };
    if (isOpen !== undefined) data.isOpen = isOpen;
    if ('openHours' in input) data.openHours = input.openHours === null ? Prisma.DbNull : (input.openHours as Prisma.InputJsonValue);
    try {
      await this.prisma.db.shop.update({ where: { id: user.shopId }, data });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('That web address is taken. Try adding your area, for example -thapathali.');
      }
      throw err;
    }
    return this.get(user.shopId);
  }

  /**
   * The four A4 rates, the minimum order, and optional per-sheet prices for passport sheets and
   * ID card copies (null removes one). New prices apply to orders not yet checked out.
   */
  async setPrices(user: ShopUserContext, input: ShopPricesInput) {
    this.ownerOnly(user);
    const { shopId } = user;
    const db = this.prisma.db;
    const key = (colorMode: 'bw' | 'color', sides: 'single' | 'double', layout: Layout) => ({
      shopId_colorMode_sides_paperSize_layout: { shopId, colorMode, sides, paperSize: 'A4' as const, layout },
    });
    await db.$transaction([
      ...input.rules.map((r) =>
        db.priceRule.upsert({
          where: key(r.colorMode, r.sides, 'fit'),
          create: { shopId, colorMode: r.colorMode, sides: r.sides, paperSize: 'A4', layout: 'fit', pricePerPagePaisa: r.pricePerPagePaisa, minOrderPaisa: input.minOrderPaisa },
          update: { pricePerPagePaisa: r.pricePerPagePaisa, minOrderPaisa: input.minOrderPaisa },
        }),
      ),
      ...(input.layoutPrices ?? []).map((r) =>
        r.pricePerPagePaisa == null
          ? db.priceRule.deleteMany({ where: { shopId, colorMode: r.colorMode, sides: 'single', paperSize: 'A4', layout: r.layout } })
          : db.priceRule.upsert({
              where: key(r.colorMode, 'single', r.layout),
              create: { shopId, colorMode: r.colorMode, sides: 'single', paperSize: 'A4', layout: r.layout, pricePerPagePaisa: r.pricePerPagePaisa, minOrderPaisa: input.minOrderPaisa },
              update: { pricePerPagePaisa: r.pricePerPagePaisa },
            }),
      ),
      ...(input.sizeRules ?? []).map((r) =>
        r.pricePerPagePaisa == null
          ? db.priceRule.deleteMany({ where: { shopId, colorMode: r.colorMode, sides: r.sides, paperSize: r.paperSize, layout: 'fit' } })
          : db.priceRule.upsert({
              where: { shopId_colorMode_sides_paperSize_layout: { shopId, colorMode: r.colorMode, sides: r.sides, paperSize: r.paperSize, layout: 'fit' } },
              create: { shopId, colorMode: r.colorMode, sides: r.sides, paperSize: r.paperSize, layout: 'fit', pricePerPagePaisa: r.pricePerPagePaisa, minOrderPaisa: input.minOrderPaisa },
              update: { pricePerPagePaisa: r.pricePerPagePaisa },
            }),
      ),
      // Every rule carries the same minimum order (the shop's minimum is the highest of them).
      db.priceRule.updateMany({ where: { shopId }, data: { minOrderPaisa: input.minOrderPaisa } }),
    ]);
    return this.get(shopId);
  }

  /** The shop's own payment QR (Fonepay, eSewa, Khalti, bank). Stored privately; customers see it only at checkout. */
  async addQr(user: ShopUserContext, label: string, file: { buffer: Buffer; size: number } | undefined) {
    this.ownerOnly(user);
    const name = label?.trim();
    if (!name || name.length > 40) throw new BadRequestException('Name the wallet or bank, for example Fonepay or eSewa.');
    if (!file?.buffer?.length) throw new BadRequestException('Choose a photo or screenshot of the QR code.');
    if (file.size > MAX_QR_BYTES) throw new BadRequestException('The QR image is larger than 2 MB. Crop it or take a smaller screenshot.');
    const type = imageType(file.buffer);
    if (!type) throw new BadRequestException('Use a PNG or JPG image of the QR code.');
    const count = await this.prisma.db.shopQrCode.count({ where: { shopId: user.shopId } });
    if (count >= MAX_QR_CODES) throw new ConflictException(`A shop can have up to ${MAX_QR_CODES} QR codes. Remove one first.`);

    const id = randomUUID();
    const key = storageKeys.shopQr(user.shopId, id, type.ext);
    await this.storage.put(key, file.buffer, type.contentType);
    await this.prisma.db.shopQrCode.create({ data: { id, shopId: user.shopId, label: name, imageKey: key } });
    return this.get(user.shopId);
  }

  async updateQr(user: ShopUserContext, qrId: string, input: QrCodeUpdateInput) {
    this.ownerOnly(user);
    const { count } = await this.prisma.db.shopQrCode.updateMany({ where: { id: qrId, shopId: user.shopId }, data: input });
    if (!count) throw new NotFoundException('This QR code was not found.');
    return this.get(user.shopId);
  }

  async removeQr(user: ShopUserContext, qrId: string) {
    this.ownerOnly(user);
    const qr = await this.prisma.db.shopQrCode.findFirst({ where: { id: qrId, shopId: user.shopId } });
    if (!qr) throw new NotFoundException('This QR code was not found.');
    await this.prisma.db.shopQrCode.delete({ where: { id: qr.id } });
    await this.storage.deleteMany([qr.imageKey]).catch(() => undefined);
    return this.get(user.shopId);
  }
}
