import { Body, Controller, Delete, Get, HttpCode, Ip, MessageEvent, Param, Patch, Post, Sse } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Throttle } from '@nestjs/throttler';
import { catchError, debounceTime, defer, filter, finalize, from, interval, map, merge, Observable, of, startWith, switchMap } from 'rxjs';
import {
  CheckoutInput,
  checkoutSchema,
  CreateOrderInput,
  createOrderSchema,
  RegisterFileInput,
  registerFileSchema,
  UpdateFileOptionsInput,
  updateFileOptionsSchema,
  UploadUrlInput,
  uploadUrlSchema,
  idCardSchema,
  IdCardInput,
} from '@qrprint/shared';
import { StreamLimits } from '../common/shop-limits';
import { UuidPipe } from '../common/uuid.pipe';
import { ZodPipe } from '../common/zod.pipe';
import { OrderEventsService } from '../infra/order-events.service';
import { OrdersService } from './orders.service';

/** Public customer routes. No login: the unguessable order id is the customer's key. */
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly orderEvents: OrderEventsService,
    private readonly streams: StreamLimits,
  ) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@Body(new ZodPipe(createOrderSchema)) body: CreateOrderInput) {
    return this.orders.create(body);
  }

  @Get(':id')
  get(@Param('id', UuidPipe) id: string) {
    return this.orders.view(id);
  }

  @Post(':id/files/upload-url')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  uploadUrl(@Param('id', UuidPipe) id: string, @Body(new ZodPipe(uploadUrlSchema)) body: UploadUrlInput) {
    return this.orders.createUploadUrl(id, body);
  }

  /** ID card copy: one file with two photos. Returns two upload URLs; register with POST :id/files once both are uploaded. */
  @Post(':id/id-cards')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  idCard(@Param('id', UuidPipe) id: string, @Body(new ZodPipe(idCardSchema)) body: IdCardInput) {
    return this.orders.createIdCard(id, body);
  }

  @Post(':id/files')
  registerFile(@Param('id', UuidPipe) id: string, @Body(new ZodPipe(registerFileSchema)) body: RegisterFileInput) {
    return this.orders.registerFile(id, body);
  }

  @Patch(':id/files/:fileId')
  updateFile(
    @Param('id', UuidPipe) id: string,
    @Param('fileId', UuidPipe) fileId: string,
    @Body(new ZodPipe(updateFileOptionsSchema)) body: UpdateFileOptionsInput,
  ) {
    return this.orders.updateFile(id, fileId, body);
  }

  @Delete(':id/files/:fileId')
  removeFile(@Param('id', UuidPipe) id: string, @Param('fileId', UuidPipe) fileId: string) {
    return this.orders.removeFile(id, fileId);
  }

  @Post(':id/checkout')
  @HttpCode(200)
  checkout(@Param('id', UuidPipe) id: string, @Body(new ZodPipe(checkoutSchema)) body: CheckoutInput) {
    return this.orders.checkout(id, body);
  }

  @Post(':id/claim-paid')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  claimPaid(@Param('id', UuidPipe) id: string) {
    return this.orders.claimPaid(id);
  }

  /**
   * Live order status for the customer (Server-Sent Events). Sends the full order view now and
   * after every change, plus a ping every 25 s so proxies keep the connection open.
   */
  @Sse(':id/events')
  @SkipThrottle()
  stream(@Param('id', UuidPipe) id: string, @Ip() ip: string): Observable<MessageEvent> {
    const release = this.streams.acquire(ip);
    const views = this.orderEvents.changes.pipe(
      filter((orderId) => orderId === id),
      debounceTime(150),
      startWith(id),
      switchMap(() => from(this.orders.view(id))),
      map((view): MessageEvent => ({ type: 'order', data: view })),
      catchError(() => of<MessageEvent>({ type: 'gone', data: { message: 'This order was not found. It may have expired.' } })),
    );
    const pings = interval(25_000).pipe(map((): MessageEvent => ({ type: 'ping', data: '' })));
    return defer(() => merge(views, pings)).pipe(finalize(release));
  }
}
