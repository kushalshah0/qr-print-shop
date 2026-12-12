import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { prisma, PrismaClient } from '@qrprint/db';

/** Nest handle on the shared PrismaClient. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db: PrismaClient = prisma;

  async onModuleDestroy(): Promise<void> {
    await this.db.$disconnect();
  }
}
