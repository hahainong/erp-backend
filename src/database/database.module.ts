/**
 * @file database.module.ts
 * @description Global NestJS module that provides and exports {@link PrismaService}.
 *
 * Decorated with `@Global()` so that `PrismaService` is available for injection
 * in every feature module without needing to import `DatabaseModule` explicitly.
 *
 * @module Database
 */
import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

@Global()   // PrismaService available everywhere without re-importing
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class DatabaseModule {}
