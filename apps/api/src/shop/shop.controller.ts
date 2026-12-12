import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ReportQuery, reportQuerySchema, QrCodeUpdateInput, qrCodeUpdateSchema, ShopPricesInput, shopPricesSchema, PrinterRolesInput, printerRolesSchema, RejectPaymentInput, rejectPaymentSchema, ReprintInput, reprintSchema, ShopSettingsInput, shopSettingsSchema } from '@qrprint/shared';
import type { Response } from 'express';
import type { ShopUserContext } from '../auth/auth.types';
import { CurrentShopUser, ShopAuthGuard } from '../auth/shop-auth.guard';
import { UuidPipe } from '../common/uuid.pipe';
import { ZodPipe } from '../common/zod.pipe';
import { config } from '../config';
import { PrismaService } from '../infra/prisma.service';
import { AgentsService } from '../agent/agents.service';
import { PrintJobsService } from '../agent/print-jobs.service';
import { buildPoster } from './poster';
import { ShopOrdersService } from './shop-orders.service';
import { MAX_QR_BYTES, ShopSettingsService } from './shop-settings.service';
import { ReportsService } from './reports.service';

@Controller('shop')
@UseGuards(ShopAuthGuard)
export class ShopController {
  constructor(
    private readonly orders: ShopOrdersService,
    private readonly prisma: PrismaService,
    private readonly agents: AgentsService,
    private readonly printJobs: PrintJobsService,
    private readonly shopSettings: ShopSettingsService,
    private readonly reports: ReportsService,
  ) {}

  @Get('queue')
  queue(@CurrentShopUser() user: ShopUserContext) {
    return this.orders.queue(user.shopId);
  }

  @Get('to-collect')
  toCollect(@CurrentShopUser() user: ShopUserContext) {
    return this.orders.toCollect(user.shopId);
  }

  @Post('orders/:id/confirm-payment')
  @HttpCode(200)
  confirm(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.orders.confirmPayment(user.shopId, user.userId, id);
  }

  @Post('orders/:id/reject-payment')
  @HttpCode(200)
  reject(
    @CurrentShopUser() user: ShopUserContext,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(rejectPaymentSchema)) body: RejectPaymentInput,
  ) {
    return this.orders.rejectPayment(user.shopId, user.userId, id, body ?? {});
  }

  @Post('orders/:id/mark-paid')
  @HttpCode(200)
  markPaid(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.orders.settlePickup(user.shopId, user.userId, id, 'mark_paid');
  }

  @Post('orders/:id/write-off')
  @HttpCode(200)
  writeOff(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.orders.settlePickup(user.shopId, user.userId, id, 'write_off');
  }

  @Post('orders/:id/hand-over')
  @HttpCode(200)
  handOver(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.orders.handOver(user.shopId, user.userId, id);
  }

  @Get('settings')
  settings(@CurrentShopUser() user: ShopUserContext) {
    return this.shopSettings.get(user.shopId);
  }

  /** Shop details, open hours, pay at pickup. Staff may only flip "Taking orders". */
  @Patch('settings')
  updateSettings(@CurrentShopUser() user: ShopUserContext, @Body(new ZodPipe(shopSettingsSchema)) body: ShopSettingsInput) {
    return this.shopSettings.update(user, body);
  }

  @Put('prices')
  setPrices(@CurrentShopUser() user: ShopUserContext, @Body(new ZodPipe(shopPricesSchema)) body: ShopPricesInput) {
    return this.shopSettings.setPrices(user, body);
  }

  /** Upload one payment QR image (multipart: "image" file, "label" text). */
  @Post('qr-codes')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_QR_BYTES + 1, files: 1 } }))
  addQr(@CurrentShopUser() user: ShopUserContext, @UploadedFile() file: { buffer: Buffer; size: number } | undefined, @Body('label') label: string) {
    return this.shopSettings.addQr(user, label, file);
  }

  @Patch('qr-codes/:id')
  updateQr(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(qrCodeUpdateSchema)) body: QrCodeUpdateInput) {
    return this.shopSettings.updateQr(user, id, body);
  }

  @Delete('qr-codes/:id')
  removeQr(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.shopSettings.removeQr(user, id);
  }

  /** Orders, pages and money by day or month (Kathmandu time). */
  @Get('reports')
  report(@CurrentShopUser() user: ShopUserContext, @Query(new ZodPipe(reportQuerySchema)) q: ReportQuery) {
    return this.reports.report(user.shopId, q);
  }

  @Get('reports.csv')
  async reportCsv(@CurrentShopUser() user: ShopUserContext, @Query(new ZodPipe(reportQuerySchema)) q: ReportQuery, @Res() res: Response) {
    const csv = await this.reports.csv(user.shopId, q);
    res
      .status(200)
      .set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="report-${q.from}-to-${q.to}.csv"` })
      .send(csv);
  }

  /** A4 PDF for the counter. */
  @Get('poster.pdf')
  async poster(@CurrentShopUser() user: ShopUserContext, @Res() res: Response) {
    const shop = await this.prisma.db.shop.findUniqueOrThrow({ where: { id: user.shopId } });
    const pdf = await buildPoster(shop, `${config.webUrl}/s/${shop.slug}`);
    res
      .status(200)
      .set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${shop.slug}-qr-poster.pdf"` })
      .send(Buffer.from(pdf));
  }

  /** "Add PC": a one-time 6-digit code to type into the agent. */
  @Post('agents/pair')
  @HttpCode(200)
  pairCode(@CurrentShopUser() user: ShopUserContext) {
    return this.agents.createPairingCode(user.shopId);
  }

  @Get('agents')
  listAgents(@CurrentShopUser() user: ShopUserContext) {
    return this.agents.list(user.shopId);
  }

  @Delete('agents/:id')
  removeAgent(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.agents.revoke(user.shopId, id);
  }

  /** What each printer of a PC is for: B/W, colour, both or off. */
  @Patch('agents/:id/printers')
  setPrinterRoles(
    @CurrentShopUser() user: ShopUserContext,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(printerRolesSchema)) body: PrinterRolesInput,
  ) {
    return this.agents.setPrinterRoles(user.shopId, id, body.roles);
  }

  /** Same-day reprint of one file, optionally on a chosen printer. */
  @Post('files/:id/reprint')
  @HttpCode(200)
  async reprint(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string, @Body(new ZodPipe(reprintSchema)) body: ReprintInput) {
    const target = body.agentId && body.printer ? { agentId: body.agentId, printer: body.printer } : undefined;
    await this.printJobs.reprint(user.shopId, user.userId, id, target);
    return { ok: true };
  }

  @Post('files/:id/fail')
  @HttpCode(200)
  async fail(
    @CurrentShopUser() user: ShopUserContext,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(rejectPaymentSchema)) body: RejectPaymentInput,
  ) {
    await this.printJobs.markFailed(user.shopId, user.userId, id, body?.message);
    return { ok: true };
  }

  /** A failed order the shop won't reprint: money returned, order closed. */
  @Post('orders/:id/close')
  @HttpCode(200)
  close(@CurrentShopUser() user: ShopUserContext, @Param('id', UuidPipe) id: string) {
    return this.orders.closeFailed(user.shopId, user.userId, id);
  }
}
