import { Body, Controller, HttpCode, Logger, Param, Post } from '@nestjs/common';
import { UuidPipe } from '../common/uuid.pipe';
import { PrismaService } from '../infra/prisma.service';
import { OrderTransitionsService } from '../orders/order-transitions.service';

/**
 * Development only (ENABLE_DEV_ROUTES=true, never in production): stands in for the
 * Windows print agent until Sprint 3, so a queued order can reach Ready.
 */
@Controller('dev')
export class DevController {
  private readonly logger = new Logger(DevController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: OrderTransitionsService,
  ) {}

  /** Throws an unexpected error, to check error reporting (SENTRY_DSN) end to end. */
  @Post('crash')
  crash(@Body() _body: unknown) {
    throw new Error('Test crash from /api/dev/crash');
  }

  @Post('orders/:id/simulate-print')
  @HttpCode(202)
  async simulatePrint(@Param('id', UuidPipe) id: string) {
    await this.transitions.apply({
      orderId: id,
      event: 'start_printing',
      actor: 'system:dev',
      effects: async (tx) => {
        await tx.orderFile.updateMany({ where: { orderId: id, status: { in: ['processed', 'sent'] } }, data: { status: 'printing' } });
      },
    });
    setTimeout(() => {
      this.transitions
        .apply({
          orderId: id,
          event: 'print_done',
          actor: 'system:dev',
          effects: async (tx) => {
            await tx.orderFile.updateMany({ where: { orderId: id, status: 'printing' }, data: { status: 'done' } });
          },
        })
        .catch((err) => this.logger.warn(`simulate print_done failed: ${err.message}`));
    }, 4000);
    return { ok: true, message: 'Printing now; ready in about 4 seconds.' };
  }
}
