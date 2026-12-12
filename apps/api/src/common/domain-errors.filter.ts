import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import { OrderTransitionError, PageRangeError, PricingError } from '@qrprint/shared';
import type { Response } from 'express';

/** Turns errors from packages/shared into plain-language 4xx responses. */
@Catch(PricingError, PageRangeError, OrderTransitionError)
export class DomainErrorsFilter implements ExceptionFilter {
  catch(err: Error, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const status = err instanceof OrderTransitionError ? HttpStatus.CONFLICT : HttpStatus.BAD_REQUEST;
    res.status(status).json({ statusCode: status, message: err.message, error: err.name });
  }
}
