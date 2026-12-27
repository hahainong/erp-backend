/**
 * @file partner-ledger.service.ts
 * @description Append-only debt sub-ledger for dual-role partners.
 *
 * This service is the ONLY writer of `partner_ledger_entries` and the single
 * source of truth for partner debt balances.
 *
 * Design rules (enforced here and by a DB trigger, see the
 * `20260830124510_add_dual_role_partners` migration):
 *  - Entries are append-only: never updated, never deleted. A correction is a
 *    new, opposite entry.
 *  - `amount` is SIGNED: `> 0` increases the balance of `direction`, `< 0`
 *    decreases it. Balance = `SUM(amount)` per `(partner, direction)`.
 *  - Receivable and payable are two SEPARATE balances. They are never netted
 *    into one number at the data layer — only `debt_netting_records` may
 *    offset them, and it does so by writing two explicit entries.
 *  - There is no cached balance column on `partners`. Balances are always
 *    recomputed from this table. `balanceAfter` is a denormalised running
 *    total written at insert time for statement rendering only; it is never
 *    read back as the source of truth.
 *  - Every read-then-write path takes a `SELECT … FOR UPDATE` row lock on the
 *    partner, so concurrent writers for the same partner are serialised.
 *
 * All write methods take an explicit transaction client so callers (Sales,
 * Purchasing, Cash) can post debt inside the SAME transaction as the document
 * that caused it — if the invoice rolls back, so does the ledger entry.
 *
 * @module Partners
 */
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { LedgerDirection, LedgerSourceType, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

/** Prisma client that works both stand-alone and inside `$transaction`. */
export type TxClient = Prisma.TransactionClient;

/** Two separate balances — never summed into a single "net" figure. */
export interface PartnerBalances {
  receivable: Prisma.Decimal;
  payable: Prisma.Decimal;
}

export interface PostLedgerEntryInput {
  tenantId: string;
  partnerId: string;
  direction: LedgerDirection;
  sourceType: LedgerSourceType;
  sourceId?: string | null;
  /** SIGNED: positive increases the balance, negative decreases it. */
  amount: Prisma.Decimal | number | string;
  note?: string | null;
  /** User id, or `'system'` for machine-generated entries. */
  createdBy: string;
}

export interface LedgerEntryQuery {
  partnerId?: string;
  direction?: LedgerDirection;
  sourceType?: LedgerSourceType;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

const ZERO = new Prisma.Decimal(0);

@Injectable()
export class PartnerLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Current debt balances of a partner, recomputed from the ledger.
   *
   * Returns TWO independent numbers. Callers must not add or subtract them
   * from each other — offsetting is only legal through a netting record.
   *
   * @param client pass the transaction client when reading inside a
   *   transaction that already holds the partner row lock.
   */
  async getBalances(
    tenantId: string,
    partnerId: string,
    client: TxClient | PrismaService = this.prisma,
  ): Promise<PartnerBalances> {
    const grouped = await client.partnerLedgerEntry.groupBy({
      by: ['direction'],
      where: { tenantId, partnerId },
      _sum: { amount: true },
    });

    const sumOf = (direction: LedgerDirection): Prisma.Decimal =>
      grouped.find((row) => row.direction === direction)?._sum.amount ?? ZERO;

    return {
      receivable: sumOf(LedgerDirection.RECEIVABLE),
      payable: sumOf(LedgerDirection.PAYABLE),
    };
  }

  /**
   * Takes a `SELECT … FOR UPDATE` row lock on the partner.
   *
   * This is the only raw SQL in the codebase: Prisma's fluent API cannot
   * express `FOR UPDATE`. Two concurrent transactions touching the same
   * partner queue up here, so the balance read that follows the lock always
   * sees every entry the other transaction committed (the default
   * READ COMMITTED isolation re-snapshots per statement, so the loser of the
   * race re-reads the updated balance instead of failing on serialisation).
   *
   * Re-entrant within one transaction: taking the same lock twice is a no-op.
   */
  async lockPartner(
    tx: TxClient,
    tenantId: string,
    partnerId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<{ partner_id: string }[]>`
      SELECT "partner_id" FROM "partners"
      WHERE "partner_id" = ${partnerId} AND "tenant_id" = ${tenantId}
      FOR UPDATE
    `;

    if (rows.length === 0) {
      throw new NotFoundException('Partner not found');
    }
  }

  /**
   * Appends ONE entry to the sub-ledger. The single legal way to change a
   * debt balance anywhere in the system.
   *
   * Must be called with the transaction client of the business document that
   * causes the debt (invoice, receipt, payment, netting) so both commit or
   * both roll back.
   *
   * A resulting negative balance is allowed on purpose: a customer advance
   * (receipt with no invoice yet) legitimately drives receivable below zero.
   * Only netting caps the amount against the current balance.
   */
  async postEntry(tx: TxClient, input: PostLedgerEntryInput) {
    const amount = new Prisma.Decimal(input.amount);

    if (amount.isZero()) {
      throw new BadRequestException('Ledger entry amount must not be zero');
    }

    // Serialise concurrent writers for this partner and make the running
    // total below consistent.
    await this.lockPartner(tx, input.tenantId, input.partnerId);

    const balances = await this.getBalances(
      input.tenantId,
      input.partnerId,
      tx,
    );
    const current =
      input.direction === LedgerDirection.RECEIVABLE
        ? balances.receivable
        : balances.payable;

    return tx.partnerLedgerEntry.create({
      data: {
        tenantId: input.tenantId,
        partnerId: input.partnerId,
        direction: input.direction,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? null,
        amount,
        balanceAfter: current.plus(amount),
        note: input.note ?? null,
        createdBy: input.createdBy,
      },
    });
  }

  /**
   * Maps a legacy `customers` row to its Partner identity, provisioning one
   * lazily the first time the customer takes part in a debt movement.
   *
   * Sales/Purchasing still reference `customers`/`suppliers` — this keeps the
   * ledger addressable by a single partner id without touching those FKs.
   *
   * The generated code is DETERMINISTIC (derived from the source id) so two
   * concurrent invoices for the same new customer cannot collide on
   * `partners_tenant_id_code_key` and abort an invoice transaction.
   */
  async resolvePartnerIdForCustomer(
    tx: TxClient,
    tenantId: string,
    customerId: string,
  ): Promise<string> {
    const customer = await tx.customer.findFirst({
      where: { id: customerId, tenantId },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }
    if (customer.partnerId) {
      return customer.partnerId;
    }

    const partner = await tx.partner.create({
      data: {
        tenantId,
        code: `AUTO-KH-${customerId.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
        name: customer.name,
        phone: customer.phone,
        address: customer.address,
        isCustomer: true,
      },
    });

    await tx.customer.update({
      where: { id: customerId },
      data: { partnerId: partner.id },
    });

    return partner.id;
  }

  /** Supplier counterpart of {@link resolvePartnerIdForCustomer}. */
  async resolvePartnerIdForSupplier(
    tx: TxClient,
    tenantId: string,
    supplierId: string,
  ): Promise<string> {
    const supplier = await tx.supplier.findFirst({
      where: { id: supplierId, tenantId },
    });

    if (!supplier) {
      throw new NotFoundException('Supplier not found');
    }
    if (supplier.partnerId) {
      return supplier.partnerId;
    }

    const partner = await tx.partner.create({
      data: {
        tenantId,
        code: `AUTO-NCC-${supplierId.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
        name: supplier.name,
        phone: supplier.phone,
        address: supplier.address,
        isSupplier: true,
      },
    });

    await tx.supplier.update({
      where: { id: supplierId },
      data: { partnerId: partner.id },
    });

    return partner.id;
  }

  /**
   * Ledger report: entries filtered by partner / direction / source / date
   * range, newest first, paginated the same way as every other list endpoint.
   */
  async findEntries(tenantId: string, query: LedgerEntryQuery = {}) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const where: Prisma.PartnerLedgerEntryWhereInput = { tenantId };
    if (query.partnerId) where.partnerId = query.partnerId;
    if (query.direction) where.direction = query.direction;
    if (query.sourceType) where.sourceType = query.sourceType;
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(query.dateTo);
    }

    const [data, total] = await Promise.all([
      this.prisma.partnerLedgerEntry.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          partner: { select: { id: true, code: true, name: true } },
        },
      }),
      this.prisma.partnerLedgerEntry.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, pages: Math.ceil(total / limit) },
    };
  }
}
