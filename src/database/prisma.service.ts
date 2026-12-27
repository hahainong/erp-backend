/**
 * @file prisma.service.ts
 * @description Prisma ORM client wrapper with NestJS lifecycle hooks.
 *
 * Extends `PrismaClient` so every Prisma model accessor (`this.prisma.user`,
 * `this.prisma.tenant`, …) is available directly on the injected service.
 *
 * Lifecycle:
 *  - `onModuleInit`    → opens the database connection pool.
 *  - `onModuleDestroy` → gracefully closes all connections on shutdown.
 *
 * Slow-query logging (>200 ms) is enabled in non-production environments to
 * surface N+1 problems and missing indexes during development.
 *
 * @module Database
 */
import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'stdout', level: 'info' },
        { emit: 'stdout', level: 'warn' },
        { emit: 'stdout', level: 'error' },
      ],
    });
  }

  /**
   * Called automatically by NestJS when the module is initialised.
   * Opens the PostgreSQL connection pool and registers a slow-query listener
   * in development mode.
   */
  async onModuleInit() {
    await this.$connect();
    this.logger.log('✅ Database connected');

    // Log slow queries in development
    if (process.env.NODE_ENV !== 'production') {
      (this.$on as any)('query', (e: any) => {
        if (e.duration > 200) {
          this.logger.warn(`Slow query (${e.duration}ms): ${e.query}`);
        }
      });
    }
  }

  /**
   * Called automatically by NestJS on application shutdown.
   * Closes all open database connections gracefully.
   */
  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('Database disconnected');
  }

  /**
   * Executes a set of Prisma operations inside a single database transaction.
   *
   * All operations within `fn` share the same transaction context (`tx`).
   * If any operation throws, the entire transaction is rolled back automatically.
   *
   * @param fn - Async callback that receives the transactional Prisma client.
   * @returns The value returned by `fn`.
   *
   * @example
   * ```typescript
   * await this.prisma.runInTransaction(async (tx) => {
   *   await tx.salesOrder.update({ where: { id }, data: { status: 'CONFIRMED' } });
   *   await tx.inventoryTxn.create({ data: { ... } });
   * });
   * ```
   */
  async runInTransaction<T>(
    fn: (tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>) => Promise<T>,
  ): Promise<T> {
    return this.$transaction(fn);
  }
}
