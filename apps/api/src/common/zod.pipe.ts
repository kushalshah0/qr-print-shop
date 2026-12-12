import { BadRequestException, PipeTransform } from '@nestjs/common';
import type { ZodSchema } from 'zod';

/** Validates a request body against a shared zod schema. */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      const first = result.error.issues[0];
      const field = first.path.join('.');
      throw new BadRequestException({
        message: field ? `${field}: ${first.message}` : first.message,
        issues: result.error.issues,
      });
    }
    return result.data;
  }
}
