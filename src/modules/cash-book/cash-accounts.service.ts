/**
 * @file cash-accounts.service.ts
 * @description Quỹ (funds): tills, safes and bank accounts whose balance the
 * cash book tracks.
 *
 * Two things live here that the rest of the module depends on:
 *
 *  1. **Resolution** — every movement must name a fund. Callers may pass one
 *     explicitly, pass a bank account (its fund is provisioned on demand), or
 *     pass nothing and get the tenant's default cash fund. Provisioning is done
 *     with `upsert` on `@@unique([tenantId, code])`, never insert-then-catch:
 *     a failed insert would poison the surrounding PostgreSQL transaction.
 *
 *  2. **Slot allocation** — `seq` and `balanceAfter` are assigned while holding
 *     a `SELECT … FOR UPDATE` lock on the fund, so two concurrent phiếu cannot
 *     read the same running total. This mirrors PartnerLedgerService.
 *
 * Balances are `openingBalance + SUM(signed movements)` computed by an indexed
 * `groupBy`. Voided rows are NEVER filtered out — the reversal is what cancels
 * them, and excluding either row would double-count the void.
 *
 * @module CashBook
 */
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CashAccountKind, CashTxnType, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateCashAccountDto } from './dto/create-cash-account.dto';
import { UpdateCashAccountDto } from './dto/update-cash-account.dto';
import { QueryCashAccountDto } from './dto/query-cash-account.dto';
import { netOfGroups, signedAmount, toUtcDate, TxClient, ZERO } from './cash-book.util';

const DEFAULT_CASH_CODE = 'QUY-TIENMAT';
const DEFAULT_CASH_NAME = 'Quỹ tiền mặt';

/** A fund plus its computed balance, as returned by the balances endpoints. */
export interface CashAccountBalance {
  id: string;
  code: string;
  name: string;
  kind: CashAccountKind;
  branchId: string | null;
  openingBalance: Prisma.Decimal;
  totalReceipts: Prisma.Decimal;
  totalPayments: Prisma.Decimal;
  balance: Prisma.Decimal;
}

@Injectable()
export class CashAccountsService {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * The tenant's default cash fund, created on first use. Deterministic code +
   * `upsert` means two concurrent first-ever receipts converge on one row
   * instead of racing on the unique index.
   */
  async ensureDefault(tx: TxClient, tenantId: string) {
    const existing = await tx.cashAccount.findFirst({
      where: { tenantId, isDefault: true, isActive: true },
    });
    if (existing) return existing;

    return tx.cashAccount.upsert({
      where: { tenantId_code: { tenantId, code: DEFAULT_CASH_CODE } },
      update: {},
      create: {
        tenantId,
        code: DEFAULT_CASH_CODE,
        name: DEFAULT_CASH_NAME,
        kind: CashAccountKind.CASH,
        isDefault: true,
      },
    });
  }

  /** The fund mirroring a bank account, provisioned on demand. */
  async ensureForBankAccount(tx: TxClient, tenantId: string, bankAccountId: string) {
    const existing = await tx.cashAccount.findFirst({
      where: { tenantId, bankAccountId },
    });
    if (existing) return existing;

    const bank = await tx.bankAccount.findFirst({
      where: { id: bankAccountId, tenantId },
    });
    if (!bank) throw new NotFoundException('Bank account not found');

    const suffix =
      bank.accountNumber.replace(/\W/g, '').slice(-6) || bankAccountId.slice(0, 6);
    return tx.cashAccount.upsert({
      where: { tenantId_code: { tenantId, code: `QUY-NH-${suffix}` } },
      update: {},
      create: {
        tenantId,
        code: `QUY-NH-${suffix}`,
        name: `Quỹ ${bank.bankName} - ${bank.accountNumber}`,
        kind: CashAccountKind.BANK,
        bankAccountId,
      },
    });
  }
  /**
   * Picks the fund a movement belongs to: explicit id wins, then the fund of a
   * named bank account, then the tenant's default cash fund.
   */
  async resolve(
    tx: TxClient,
    tenantId: string,
    input: { cashAccountId?: string | null; bankAccountId?: string | null },
  ) {
    if (input.cashAccountId) {
      const fund = await tx.cashAccount.findFirst({
        where: { id: input.cashAccountId, tenantId },
      });
      if (!fund) throw new NotFoundException('Cash account (quỹ) not found');
      if (!fund.isActive) {
        throw new BadRequestException(`Cash account ${fund.code} is inactive`);
      }
      return fund;
    }

    if (input.bankAccountId) {
      return this.ensureForBankAccount(tx, tenantId, input.bankAccountId);
    }

    return this.ensureDefault(tx, tenantId);
  }

  /**
   * Takes the fund's row lock. Every writer serialises here before reading the
   * last `balanceAfter`, which is what keeps the running total from tearing.
   */
  async lock(tx: TxClient, tenantId: string, cashAccountId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ cash_account_id: string }[]>(Prisma.sql`
      SELECT "cash_account_id"
      FROM "cash_accounts"
      WHERE "cash_account_id" = ${cashAccountId}
        AND "tenant_id" = ${tenantId}
      FOR UPDATE
    `);
    if (rows.length === 0) {
      throw new NotFoundException('Cash account (quỹ) not found');
    }
  }
  /**
   * Next `seq` and the `balanceAfter` it carries. Call only while holding
   * {@link lock}; the first movement of a fund starts from its openingBalance.
   */
  async allocateSlot(
    tx: TxClient,
    fund: { id: string; openingBalance: Prisma.Decimal | number | string },
    type: CashTxnType,
    amount: Prisma.Decimal | number | string,
  ): Promise<{ seq: number; balanceAfter: Prisma.Decimal }> {
    const last = await tx.cashTransaction.findFirst({
      where: { cashAccountId: fund.id },
      orderBy: { seq: 'desc' },
      select: { seq: true, balanceAfter: true },
    });

    const base = last
      ? new Prisma.Decimal(last.balanceAfter)
      : new Prisma.Decimal(fund.openingBalance ?? ZERO);

    return {
      seq: (last?.seq ?? 0) + 1,
      balanceAfter: base.plus(signedAmount(type, amount)),
    };
  }

  /**
   * `openingBalance + SUM(signed movements)` for one fund, as of `asOf` when
   * given. Two aggregate rows, no history fetched into JS, Decimal throughout.
   */
  async getBalance(
    tenantId: string,
    cashAccountId: string,
    asOf?: Date,
  ): Promise<Prisma.Decimal> {
    const fund = await this.findOne(tenantId, cashAccountId);
    const groups = await this.prisma.cashTransaction.groupBy({
      by: ['type'],
      where: {
        tenantId,
        cashAccountId,
        ...(asOf ? { txnDate: { lte: asOf } } : {}),
      },
      _sum: { amount: true },
    });
    return new Prisma.Decimal(fund.openingBalance).plus(netOfGroups(groups));
  }
  /**
   * Balance of every fund in one pass: one query for the funds, one grouped
   * aggregate for their movements. Used by the fund overview and the
   * "tổng tiền mặt / tiền gửi" tiles.
   */
  async getBalances(
    tenantId: string,
    filter: {
      branchId?: string;
      kind?: CashAccountKind;
      asOf?: Date;
      includeInactive?: boolean;
    } = {},
  ): Promise<{
    data: CashAccountBalance[];
    totals: { cash: Prisma.Decimal; bank: Prisma.Decimal; all: Prisma.Decimal };
  }> {
    const funds = await this.prisma.cashAccount.findMany({
      where: {
        tenantId,
        ...(filter.branchId ? { branchId: filter.branchId } : {}),
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.includeInactive ? {} : { isActive: true }),
      },
      orderBy: [{ kind: 'asc' }, { code: 'asc' }],
    });

    const groups = funds.length
      ? await this.prisma.cashTransaction.groupBy({
          by: ['cashAccountId', 'type'],
          where: {
            tenantId,
            cashAccountId: { in: funds.map((f) => f.id) },
            ...(filter.asOf ? { txnDate: { lte: filter.asOf } } : {}),
          },
          _sum: { amount: true },
        })
      : [];

    const sums = new Map<string, { receipts: Prisma.Decimal; payments: Prisma.Decimal }>();
    for (const group of groups) {
      const entry =
        sums.get(group.cashAccountId) ?? { receipts: ZERO, payments: ZERO };
      const amount = new Prisma.Decimal(group._sum.amount ?? ZERO);
      if (group.type === CashTxnType.RECEIPT) entry.receipts = entry.receipts.plus(amount);
      else entry.payments = entry.payments.plus(amount);
      sums.set(group.cashAccountId, entry);
    }
    let cash = ZERO;
    let bank = ZERO;
    const data: CashAccountBalance[] = funds.map((fund) => {
      const entry = sums.get(fund.id) ?? { receipts: ZERO, payments: ZERO };
      const opening = new Prisma.Decimal(fund.openingBalance);
      const balance = opening.plus(entry.receipts).minus(entry.payments);
      if (fund.kind === CashAccountKind.BANK) bank = bank.plus(balance);
      else cash = cash.plus(balance);
      return {
        id: fund.id,
        code: fund.code,
        name: fund.name,
        kind: fund.kind,
        branchId: fund.branchId,
        openingBalance: opening,
        totalReceipts: entry.receipts,
        totalPayments: entry.payments,
        balance,
      };
    });

    return { data, totals: { cash, bank, all: cash.plus(bank) } };
  }
  async create(tenantId: string, dto: CreateCashAccountDto) {
    this.assertKindConsistent(dto.kind ?? CashAccountKind.CASH, dto.bankAccountId);

    return this.prisma.runInTransaction(async (tx) => {
      if (dto.isDefault) await this.clearDefault(tx, tenantId);
      return tx.cashAccount.create({
        data: {
          tenantId,
          code: dto.code,
          name: dto.name,
          kind: dto.kind ?? CashAccountKind.CASH,
          branchId: dto.branchId,
          bankAccountId: dto.bankAccountId,
          glAccountId: dto.glAccountId,
          openingBalance: dto.openingBalance ?? 0,
          openingDate: dto.openingDate ? toUtcDate(new Date(dto.openingDate)) : undefined,
          isDefault: dto.isDefault ?? false,
        },
      });
    });
  }

  async update(tenantId: string, id: string, dto: UpdateCashAccountDto) {
    const fund = await this.findOne(tenantId, id);
    this.assertKindConsistent(
      dto.kind ?? fund.kind,
      dto.bankAccountId ?? fund.bankAccountId,
    );

    return this.prisma.runInTransaction(async (tx) => {
      if (dto.isDefault) await this.clearDefault(tx, tenantId);
      return tx.cashAccount.update({
        where: { id },
        data: {
          name: dto.name,
          kind: dto.kind,
          branchId: dto.branchId,
          bankAccountId: dto.bankAccountId,
          glAccountId: dto.glAccountId,
          openingBalance: dto.openingBalance,
          openingDate: dto.openingDate ? toUtcDate(new Date(dto.openingDate)) : undefined,
          isDefault: dto.isDefault,
          isActive: dto.isActive,
        },
      });
    });
  }
  async findAll(tenantId: string, query: QueryCashAccountDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const where = {
      tenantId,
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    };

    const [data, total] = await Promise.all([
      this.prisma.cashAccount.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ kind: 'asc' }, { code: 'asc' }],
        include: {
          branch: { select: { id: true, code: true, name: true } },
          bankAccount: { select: { id: true, accountNumber: true, bankName: true } },
          glAccount: { select: { id: true, code: true, name: true } },
        },
      }),
      this.prisma.cashAccount.count({ where }),
    ]);

    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const fund = await this.prisma.cashAccount.findFirst({ where: { id, tenantId } });
    if (!fund) throw new NotFoundException('Cash account (quỹ) not found');
    return fund;
  }

  /** At most one default fund per tenant; enforced here rather than by a partial index. */
  private async clearDefault(tx: TxClient, tenantId: string): Promise<void> {
    await tx.cashAccount.updateMany({
      where: { tenantId, isDefault: true },
      data: { isDefault: false },
    });
  }

  private assertKindConsistent(kind: CashAccountKind, bankAccountId?: string | null): void {
    if (kind === CashAccountKind.BANK && !bankAccountId) {
      throw new BadRequestException('A BANK fund must reference a bank account');
    }
    if (kind === CashAccountKind.CASH && bankAccountId) {
      throw new BadRequestException('A CASH fund must not reference a bank account');
    }
  }
}
