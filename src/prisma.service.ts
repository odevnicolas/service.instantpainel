import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { env } from './env';
import { PrismaClient } from './generated/prisma/client';

/**
 * Pool limits and timeouts: a slow query or an exhausted pool fails in seconds instead of holding requests forever.
 * TLS comes from DATABASE_URL (`sslmode=…`), not forced here: Railway's private network connection doesn't use it.
 */
export const POOL_OPTIONS = {
  max: 10,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 15_000,
  query_timeout: 20_000,
} as const;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({
      adapter: new PrismaPg({
        connectionString: env.DATABASE_URL,
        ...POOL_OPTIONS,
      }),
    });
  }

  onModuleDestroy() {
    return this.$disconnect();
  }
}
