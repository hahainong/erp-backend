/**
 * @file financial-report.service.ts
 * @description P&L, cash flow, balance sheet and GL ledger.
 *
 * Every cash figure is derived the way the sổ quỹ derives it, so the two can
 * never disagree. Four rules, all of which the previous version broke:
 *
 *  1. `cancelled` is NEVER filtered. A voided phiếu is cancelled by its
 *     reversal; dropping the original while keeping the reversal subtracts the
 *     amount twice.
 *  2. A void keeps the category and flips the type, so a category total is the
 *     NET of both directions — an expense is Σ PAYMENT − Σ RECEIPT for that
 *     category. Filtering `type: PAYMENT` alone leaves the reversal behind.
 *  3. Money is summed as Decimal. `Number()` on a Decimal(18,4) starts losing
 *     đồng once a total passes 2^53 / 10^4.
 *  4. TRANSFER_IN / TRANSFER_OUT never reach a P&L or cash-flow line: both legs
 *     are our own money and cancel by construction.
 *
 * @module Reports
 */
import { Injectable } from '@nestjs/common';
import {
  CashAccountKind,
  CashCategory,
  CashTxnType,
  Prisma,
  PurchaseInvoiceStatus,
  SalesInvoiceStatus,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { netOfGroups, ZERO } from '../../cash-book/cash-book.util';
import { CashTransactionsService } from '../../cash-transactions/cash-transactions.service';

/** Shape returned by `groupBy(['category', 'type'])` with `_sum.amount`. */
type CategoryGroups = {
  category: CashCategory;
  type: CashTxnType;
  _sum: { amount: Prisma.Decimal | null };
}[];

/** Operating expense categories, one P&L line each. */
const OPEX_LINES = {
  salary: [CashCategory.SALARY_PAYMENT],
  rent: [CashCategory.RENT_PAYMENT],
  utilities: [CashCategory.UTILITY_PAYMENT],
  transport: [CashCategory.TRANSPORT_PAYMENT],
  marketing: [CashCategory.MARKETING_PAYMENT],
  other: [CashCategory.OTHER_PAYMENT],
} as const;

/** Internal movements — excluded from every reported total. */
const INTERNAL_CATEGORIES: CashCategory[] = [
  CashCategory.TRANSFER_IN,
  CashCategory.TRANSFER_OUT,
];

/** Operating outflows that are not wages and not paying a supplier invoice. */
const OTHER_OPERATING_OUT: CashCategory[] = [
  CashCategory.RENT_PAYMENT,
  CashCategory.UTILITY_PAYMENT,
  CashCategory.TRANSPORT_PAYMENT,
  CashCategory.MARKETING_PAYMENT,
  CashCategory.OTHER_PAYMENT,
  CashCategory.CUSTOMER_REFUND_OUT,
];

/** Operating inflows that are not a customer settling an invoice. */
const OTHER_OPERATING_IN: CashCategory[] = [
  CashCategory.OTHER_RECEIPT,
  CashCategory.SUPPLIER_REFUND_IN,
];

@Injectable()
export class FinancialReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cashTransactions: CashTransactionsService,
  ) {}

  /**
   * Kết quả kinh doanh. Revenue and COGS come from documents; every expense
   * line comes from the cash book, netted against its own reversals.
   */
  async getPnl(tenantId: string, dateFrom: Date, dateTo: Date) {
    const prevDateFrom = new Date(dateFrom);
    prevDateFrom.setMonth(prevDateFrom.getMonth() - 1);
    const prevDateTo = new Date(dateTo);
    prevDateTo.setMonth(prevDateTo.getMonth() - 1);

    const [revenue, cogsTxns, categories, prevRevenue] = await Promise.all([
      this.prisma.salesInvoice.aggregate({
        where: { tenantId, createdAt: { gte: dateFrom, lte: dateTo } },
        _sum: { totalAmount: true },
      }),
      this.prisma.inventoryTxn.findMany({
        where: {
          tenantId,
          txnDate: { gte: dateFrom, lte: dateTo },
          txnType: 'SALES_SHIPMENT',
        },
        select: { quantity: true, item: { select: { price: true } } },
      }),
      this.prisma.cashTransaction.groupBy({
        by: ['category', 'type'],
        where: {
          tenantId,
          txnDate: { gte: dateFrom, lte: dateTo },
          category: { notIn: INTERNAL_CATEGORIES },
        },
        _sum: { amount: true },
      }),
      this.prisma.salesInvoice.aggregate({
        where: { tenantId, createdAt: { gte: prevDateFrom, lte: prevDateTo } },
        _sum: { totalAmount: true },
      }),
    ]);

    const grossRevenue = new Prisma.Decimal(revenue._sum.totalAmount ?? 0);
    const salesReturns = this.net(
      categories,
      [CashCategory.CUSTOMER_REFUND_OUT],
      CashTxnType.PAYMENT,
    );
    const netRevenue = grossRevenue.minus(salesReturns);
    const totalCogs = cogsTxns.reduce(
      (acc, txn) => acc.plus(new Prisma.Decimal(txn.quantity).times(txn.item.price)),
      ZERO,
    );

    const operatingExpenses = Object.fromEntries(
      Object.entries(OPEX_LINES).map(([line, cats]) => [
        line,
        this.net(categories, [...cats], CashTxnType.PAYMENT),
      ]),
    ) as Record<keyof typeof OPEX_LINES, Prisma.Decimal>;
    const totalOpEx = Object.values(operatingExpenses).reduce(
      (acc, value) => acc.plus(value),
      ZERO,
    );

    const grossProfit = netRevenue.minus(totalCogs);
    const ebit = grossProfit.minus(totalOpEx);
    const otherIncome = this.net(
      categories,
      [CashCategory.OTHER_RECEIPT],
      CashTxnType.RECEIPT,
    );
    const ebt = ebit.plus(otherIncome);
    const taxAmount = ZERO;
    const netProfit = ebt.minus(taxAmount);
    const prevNetRevenue = new Prisma.Decimal(prevRevenue._sum.totalAmount ?? 0);

    return {
      period: { from: dateFrom, to: dateTo },
      revenue: { grossRevenue, salesReturns, tradeDiscount: ZERO, netRevenue },
      cogs: { total: totalCogs },
      grossProfit,
      grossMarginPct: this.pct(grossProfit, netRevenue),
      operatingExpenses: { ...operatingExpenses, total: totalOpEx },
      ebit,
      otherIncome,
      otherExpenses: ZERO,
      ebt,
      taxAmount,
      netProfit,
      comparison: {
        prevNetRevenue,
        prevNetProfit: ZERO,
        revenueGrowthPct: this.pct(netRevenue.minus(prevNetRevenue), prevNetRevenue),
        profitGrowthPct: 0,
      },
    };
  }

  /**
   * Lưu chuyển tiền tệ. A projection of the sổ quỹ rather than a second
   * calculation: opening, net change and closing are taken straight from
   * `getLedgerSummary`, so the cash flow statement and the cash book always
   * report the same closing balance.
   *
   * A chuyển quỹ inflates both `totalReceipts` and `totalPayments` by the same
   * amount, which is exactly why `netChange` is unaffected by one.
   */
  async getCashflow(tenantId: string, dateFrom: Date, dateTo: Date) {
    const summary = await this.cashTransactions.getLedgerSummary(
      tenantId,
      dateFrom,
      dateTo,
    );

    const receiptsFromCustomers = this.netOfSummary(
      summary.byCategory,
      [CashCategory.SALES_RECEIPT, CashCategory.CUSTOMER_REFUND_IN],
      CashTxnType.RECEIPT,
    );
    const otherOperatingReceipts = this.netOfSummary(
      summary.byCategory,
      OTHER_OPERATING_IN,
      CashTxnType.RECEIPT,
    );
    const paymentsToSuppliers = this.netOfSummary(
      summary.byCategory,
      [CashCategory.PURCHASE_PAYMENT],
      CashTxnType.PAYMENT,
    );
    const salaryPayments = this.netOfSummary(
      summary.byCategory,
      [CashCategory.SALARY_PAYMENT],
      CashTxnType.PAYMENT,
    );
    const otherOperatingPayments = this.netOfSummary(
      summary.byCategory,
      OTHER_OPERATING_OUT,
      CashTxnType.PAYMENT,
    );

    const loanReceipts = this.netOfSummary(
      summary.byCategory,
      [CashCategory.LOAN_IN],
      CashTxnType.RECEIPT,
    );
    const loanRepayments = this.netOfSummary(
      summary.byCategory,
      [CashCategory.LOAN_REPAYMENT],
      CashTxnType.PAYMENT,
    );
    const capitalIn = this.netOfSummary(
      summary.byCategory,
      [CashCategory.CAPITAL_IN],
      CashTxnType.RECEIPT,
    );

    return {
      period: { from: dateFrom, to: dateTo },
      operating: {
        receiptsFromCustomers,
        otherOperatingReceipts,
        paymentsToSuppliers,
        salaryPayments,
        otherOperatingPayments,
        netOperatingCashFlow: receiptsFromCustomers
          .plus(otherOperatingReceipts)
          .minus(paymentsToSuppliers)
          .minus(salaryPayments)
          .minus(otherOperatingPayments),
      },
      investing: { assetPurchases: ZERO, netInvestingCashFlow: ZERO },
      financing: {
        loanReceipts,
        loanRepayments,
        capitalIn,
        netFinancingCashFlow: loanReceipts.plus(capitalIn).minus(loanRepayments),
      },
      openingBalance: summary.openingBalance,
      netChange: summary.closingBalance.minus(summary.openingBalance),
      closingBalance: summary.closingBalance,
    };
  }

  /**
   * Bảng cân đối kế toán. Cash is split by the KIND of quỹ the money sits in,
   * not by the payment method that moved it: a CASH-method receipt banked into
   * a BANK quỹ is money at the bank, and the previous method-based split
   * reported it as notes in the till.
   */
  async getBalanceSheet(tenantId: string, asOfDate: Date) {
    const [cash, bankBalance, receivable, itemValue, payable] = await Promise.all([
      this.cashByKind(tenantId, CashAccountKind.CASH, asOfDate),
      this.cashByKind(tenantId, CashAccountKind.BANK, asOfDate),
      this.prisma.salesInvoice.aggregate({
        where: {
          tenantId,
          status: { in: [SalesInvoiceStatus.UNPAID, SalesInvoiceStatus.PARTIALLY_PAID] },
        },
        _sum: { totalAmount: true },
      }),
      this.prisma.item.aggregate({ where: { tenantId }, _sum: { price: true } }),
      this.prisma.purchaseInvoice.aggregate({
        where: {
          tenantId,
          status: {
            in: [PurchaseInvoiceStatus.UNPAID, PurchaseInvoiceStatus.PARTIALLY_PAID],
          },
        },
        _sum: { totalAmount: true },
      }),
    ]);

    const accountsReceivable = new Prisma.Decimal(receivable._sum.totalAmount ?? 0);
    const accountsPayable = new Prisma.Decimal(payable._sum.totalAmount ?? 0);
    // Still the placeholder valuation the original report used: list price × 10
    // per SKU. Replace with a costed on-hand quantity when stock costing lands.
    const inventory = new Prisma.Decimal(itemValue._sum.price ?? 0).times(10);

    const totalCurrentAssets = cash
      .plus(bankBalance)
      .plus(accountsReceivable)
      .plus(inventory);
    const totalAssets = totalCurrentAssets;
    const totalLiabilities = accountsPayable;
    const totalEquity = totalAssets.minus(totalLiabilities);
    const half = totalEquity.dividedBy(2);

    return {
      asOfDate,
      assets: {
        currentAssets: {
          cash,
          bankBalance,
          accountsReceivable,
          inventory,
          otherCurrentAssets: ZERO,
          total: totalCurrentAssets,
        },
        totalAssets,
      },
      liabilities: {
        currentLiabilities: {
          accountsPayable,
          shortTermLoans: ZERO,
          otherCurrentLiabilities: ZERO,
          total: totalLiabilities,
        },
        totalLiabilities,
      },
      equity: { capital: half, retainedEarnings: half, total: totalEquity },
      totalLiabilitiesAndEquity: totalLiabilities.plus(totalEquity),
    };
  }

  /** Sổ cái: journal entries with the account on each side of every line. */
  async getLedger(tenantId: string, dateFrom: Date, dateTo: Date) {
    const entries = await this.prisma.journalEntry.findMany({
      where: { tenantId, entryDate: { gte: dateFrom, lte: dateTo } },
      include: {
        lines: { include: { account: { select: { id: true, code: true, name: true } } } },
      },
      orderBy: { entryDate: 'asc' },
    });

    return entries.map((entry) => ({
      entryDate: entry.entryDate,
      entryCode: entry.id.slice(0, 8),
      description: entry.description,
      lines: entry.lines.map((line) => ({
        debitAccount: line.debit.gt(0) ? line.account : null,
        creditAccount: line.credit.gt(0) ? line.account : null,
        amount: line.debit.gt(0) ? line.debit : line.credit,
      })),
    }));
  }

  /**
   * Net movement for a set of categories, positive in `direction`.
   *
   * Subtracting the opposite direction is the whole point: a void keeps the
   * category and flips the type, so a voided 25.000 RENT_PAYMENT appears as a
   * PAYMENT of 25.000 and a RECEIPT of 25.000 under the same category, and
   * nets to zero rent expense.
   */
  private net(
    groups: CategoryGroups,
    categories: CashCategory[],
    direction: CashTxnType,
  ): Prisma.Decimal {
    return groups
      .filter((group) => categories.includes(group.category))
      .reduce((acc, group) => {
        const amount = group._sum.amount ?? ZERO;
        return group.type === direction ? acc.plus(amount) : acc.minus(amount);
      }, ZERO);
  }

  /** Same netting against the `byCategory` map `getLedgerSummary` returns. */
  private netOfSummary(
    byCategory: Record<string, { receipt: Prisma.Decimal; payment: Prisma.Decimal }>,
    categories: CashCategory[],
    direction: CashTxnType,
  ): Prisma.Decimal {
    return categories.reduce((acc, category) => {
      const row = byCategory[category];
      if (!row) return acc;
      return direction === CashTxnType.RECEIPT
        ? acc.plus(row.receipt).minus(row.payment)
        : acc.plus(row.payment).minus(row.receipt);
    }, ZERO);
  }

  /**
   * Balance of every quỹ of one kind as of a date: the funds' carried-in
   * opening balances plus the net of their movements. Two indexed aggregates,
   * never a scan of the movement history.
   */
  private async cashByKind(
    tenantId: string,
    kind: CashAccountKind,
    asOfDate: Date,
  ): Promise<Prisma.Decimal> {
    const [funds, movements] = await Promise.all([
      this.prisma.cashAccount.aggregate({
        where: { tenantId, kind },
        _sum: { openingBalance: true },
      }),
      this.prisma.cashTransaction.groupBy({
        by: ['type'],
        where: { tenantId, txnDate: { lte: asOfDate }, cashAccount: { kind } },
        _sum: { amount: true },
      }),
    ]);

    return new Prisma.Decimal(funds._sum.openingBalance ?? 0).plus(
      netOfGroups(movements),
    );
  }

  /** Ratio as a plain number — a percentage is not money. */
  private pct(numerator: Prisma.Decimal, denominator: Prisma.Decimal): number {
    if (denominator.isZero()) return 0;
    return numerator.dividedBy(denominator).times(100).toNumber();
  }




}
