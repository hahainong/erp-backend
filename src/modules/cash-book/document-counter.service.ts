/**
 * @file document-counter.service.ts
 * @description Race-free document numbering for Phiếu thu / Phiếu chi.
 *
 * The previous generator read the highest existing code and added one, so two
 * cashiers saving in the same instant could mint the same number. Numbering now
 * lives in `document_counters`, bumped by a single INSERT … ON CONFLICT DO
 * UPDATE whose conflict branch takes a row lock.
 *
 * The series is keyed on the DOCUMENT date, not the wall clock, so a back-dated
 * phiếu joins the right day's sequence.
 *
 * @module CashBook
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { dateKey, TxClient } from './cash-book.util';

@Injectable()
export class DocumentCounterService {
  /**
   * Increments and returns the counter for `key`, creating it at 1 on first use.
   * Must run inside the transaction that will consume the number, so a rolled
   * back document does not burn one.
   */
  async next(tx: TxClient, tenantId: string, key: string): Promise<number> {
    const rows = await tx.$queryRaw<{ value: number }[]>(Prisma.sql`
      INSERT INTO "document_counters" ("counter_id", "tenant_id", "key", "value", "updated_at")
      VALUES (${randomUUID()}, ${tenantId}, ${key}, 1, NOW())
      ON CONFLICT ("tenant_id", "key")
      DO UPDATE SET "value" = "document_counters"."value" + 1, "updated_at" = NOW()
      RETURNING "value"
    `);
    return Number(rows[0].value);
  }

  /**
   * Builds `PT-YYYYMMDD-NNN` (receipt) or `PC-YYYYMMDD-NNN` (payment).
   * Uniqueness is also enforced by `@@unique([tenantId, code])`, so a code
   * collision surfaces as a failed transaction rather than a silent duplicate.
   */
  async nextCode(
    tx: TxClient,
    tenantId: string,
    prefix: string,
    docDate: Date,
  ): Promise<string> {
    const key = `${prefix}-${dateKey(docDate)}`;
    const seq = await this.next(tx, tenantId, key);
    return `${key}-${String(seq).padStart(3, '0')}`;
  }
}
