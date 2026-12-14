import { orderTotal, PageRangeError, priceFile, PriceRule, PricingError, shopMinOrder } from '@qrprint/shared';
import type { PrismaClient } from '@prisma/client';

type Tx = Pick<PrismaClient, 'order' | 'orderFile' | 'priceRule'>;

/**
 * Recompute every processed file's price and the order total from the shop's price rules.
 * Prices are only recalculated while the order is a draft; after checkout the amount is fixed.
 */
export async function recalculateOrder(db: Tx, orderId: string): Promise<number> {
  const order = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { files: true },
  });
  if (order.status !== 'draft') return order.totalPaisa;

  const rules: PriceRule[] = await db.priceRule.findMany({ where: { shopId: order.shopId } });
  const prices: number[] = [];

  for (const file of order.files) {
    if (file.status !== 'processed' || file.pageCount == null) continue;
    let billablePages = 0;
    let pricePaisa = 0;
    let errorMessage: string | null = null;
    try {
      const price = priceFile(rules, {
        pageCount: file.pageCount,
        pageRange: file.pageRange,
        copies: file.copies,
        colorMode: file.colorMode,
        sides: file.sides,
        paperSize: file.paperSize,
        layout: file.layout,
        colorPages: file.colorPages,
      });
      billablePages = price.billablePages;
      pricePaisa = price.pricePaisa;
      prices.push(pricePaisa);
    } catch (err) {
      if (!(err instanceof PricingError || err instanceof PageRangeError)) throw err;
      errorMessage = err.message;
    }
    if (file.billablePages !== billablePages || file.pricePaisa !== pricePaisa || file.errorMessage !== errorMessage) {
      await db.orderFile.update({ where: { id: file.id }, data: { billablePages, pricePaisa, errorMessage } });
    }
  }

  const { totalPaisa } = orderTotal(prices, shopMinOrder(rules));
  if (totalPaisa !== order.totalPaisa) {
    await db.order.update({ where: { id: order.id }, data: { totalPaisa } });
  }
  return totalPaisa;
}
