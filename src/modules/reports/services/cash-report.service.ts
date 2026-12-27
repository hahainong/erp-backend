/**
 * @file cash-report.service.ts
 * @description Sổ quỹ / sổ tiền gửi reports.
 *
 * The cash ledger is not recomputed here: it delegates to
 * `CashTransactionsService.getLedgerSummary` so the report and the cash book can
 * never disagree about an opening balance. What this file adds is the per-bank
 * breakdown.
 *
 * Two rules the previous version got wrong and that both queries now follow:
 * money is summed as Decimal, and `cancelled` is never filtered — a voided
 * phiếu is cancelled by its reversal, so hiding it while keeping the reversal
 * subtracted the amount twice.
 *
 * @module Reports
 */
import { Injectable } from '@nestjs/common';
import { CashAccountKind, CashTxnType, Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { ZERO } from '../../cash-book/cash-book.util';
import { CashTransactionsService } from '../../cash-transactions/cash-transactions.service';

@Injectable()
export class CashReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cashTransactions: CashTransactionsService,
  ) {}

  /** Sổ quỹ: opening, movements, closing and the breakdowns for a range. */
  async getCashLedger(
    tenantId: string,
    dateFrom: Date,
    dateTo: Date,
    scope: { cashAccountId?: string; branchId?: string } = {},
  ) {
    return this.cashTransactions.getLedgerSummary(
      tenantId,
      dateFrom,
      dateTo,
      undefined,
      scope,
    );
  }

  /**
   * Sổ tiền gửi: one section per bank quỹ with its opening balance, movements
   * and closing balance. Iterating funds rather than bank accounts is what lets
   * a fund carry an opening balance from before the system went live.
   */
  async getBankLedger(tenantId: string, dateFrom: Date, dateTo: Date) {
    const funds = await this.prisma.cashAccount.findMany({
      where: { tenantId, kind: CashAccountKind.BANK, isActive: true },
      include: {
        bankAccount: { select: { id: true, accountNumber: true, bankName: true } },
      },
      orderBy: { code: 'asc' },
    });

    const ledger = await Promise.all(
      funds.map(async (fund) => {
        const [prior, transactions] = await Promise.all([
          this.prisma.cashTransaction.groupBy({
            by: ['type'],
            where: { tenantId, cashAccountId: fund.id, txnDate: { lt: dateFrom } },
            _sum: { amount: true },
          }),
          this.prisma.cashTransaction.findMany({
            where: {
              tenantId,
              cashAccountId: fund.id,
              txnDate: { gte: dateFrom, lte: dateTo },
            },
            orderBy: [{ txnDate: 'asc' }, { seq: 'asc' }],
          }),
        ]);

        const openingBalance = prior.reduce(
          (acc, group) =>
            group.type === CashTxnType.RECEIPT
              ? acc.plus(group._sum.amount ?? ZERO)
              : acc.minus(group._sum.amount ?? ZERO),
          new Prisma.Decimal(fund.openingBalance),
        );
        const totalIn = this.total(transactions, CashTxnType.RECEIPT);
        const totalOut = this.total(transactions, CashTxnType.PAYMENT);

        return {
          cashAccount: { id: fund.id, code: fund.code, name: fund.name },
          bankAccount: fund.bankAccount,
          openingBalance,
          transactions,
          totalIn,
          totalOut,
          closingBalance: openingBalance.plus(totalIn).minus(totalOut),
        };
      }),
    );

    return { dateFrom, dateTo, ledger };
  }

  private total(
    rows: { type: CashTxnType; amount: Prisma.Decimal }[],
    type: CashTxnType,
  ): Prisma.Decimal {
    return rows
      .filter((row) => row.type === type)
      .reduce((acc, row) => acc.plus(row.amount), ZERO);
  }

}
