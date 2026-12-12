import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PushSubscribeInput, pushSubscribeSchema } from '@qrprint/shared';
import { UuidPipe } from '../common/uuid.pipe';
import { ZodPipe } from '../common/zod.pipe';
import { PushService } from './push.service';

@Controller()
export class PushController {
  constructor(private readonly push: PushService) {}

  /** The VAPID public key browsers subscribe with; null when alerts are off. */
  @Get('push/key')
  key() {
    return { publicKey: this.push.publicKey };
  }

  /** "Tell me when it's ready" on the customer's status page. */
  @Post('orders/:id/push')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  subscribe(@Param('id', UuidPipe) id: string, @Body(new ZodPipe(pushSubscribeSchema)) body: PushSubscribeInput) {
    return this.push.subscribe(id, body);
  }
}
