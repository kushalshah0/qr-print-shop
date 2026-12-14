import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { shopMinOrder } from '@qrprint/shared';
import { openState } from '../shop/shop-settings.service';
import { AgentsService } from '../agent/agents.service';
import { PrismaService } from '../infra/prisma.service';

@Controller('shops')
export class ShopsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agents: AgentsService,
  ) {}

  /** Public shop page: name, open status, prices, payment options. */
  @Get(':slug')
  async bySlug(@Param('slug') slug: string) {
    const shop = await this.prisma.db.shop.findUnique({
      where: { slug },
      include: { priceRules: true, qrCodes: { where: { enabled: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!shop || shop.status !== 'active') throw new NotFoundException('We could not find this shop. Scan the QR code again.');

    return {
      slug: shop.slug,
      name: shop.name,
      address: shop.address,
      ...openState(shop),
      // "Customer sees 'shop is offline' before paying" when the shop PC is not connected.
      printerOnline: await this.agents.shopHasOnlineAgent(shop.id),
      colourPrinter: await this.agents.colourPrinter(shop.id),
      prices: shop.priceRules.map((r) => ({
        colorMode: r.colorMode,
        sides: r.sides,
        paperSize: r.paperSize,
        layout: r.layout,
        pricePerPagePaisa: r.pricePerPagePaisa,
      })),
      minOrderPaisa: shopMinOrder(shop.priceRules),
      payment: {
        // QR images themselves are only returned at checkout, with the exact amount.
        qrLabels: shop.qrCodes.map((q) => q.label),
        payAtCounter: true,
        payAtPickup: shop.allowPayAtPickup ? { limitPaisa: shop.payAtPickupLimitPaisa } : null,
      },
    };
  }
}
