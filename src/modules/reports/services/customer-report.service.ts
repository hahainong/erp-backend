import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { CashTxnType, Prisma } from '@prisma/client';
import { ZERO } from '../../cash-book/cash-book.util';

@Injectable()
export class CustomerReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getCustomerSales(tenantId: string, dateFrom: Date, dateTo: Date, customerId?: string) {
    const where: any = { tenantId, createdAt: { gte: dateFrom, lte: dateTo } };
    if (customerId) where.customerId = customerId;

    const invoices = await this.prisma.salesInvoice.findMany({
      where,
      include: { customer: true, lines: true },
    });

    const groups: Record<string, any> = {};
    for (const inv of invoices) {
      if (!groups[inv.customerId]) {
        groups[inv.customerId] = {
          customerId: inv.customerId,
          customerName: inv.customer.name,
          customerPhone: inv.customer.phone,
          invoiceCount: 0,
          grossRevenue: 0,
          netRevenue: 0,
          actualRevenue: 0,
          lastPurchaseDate: inv.invoiceDate,
        };
      }
      const g = groups[inv.customerId];
      g.invoiceCount++;
      g.grossRevenue += Number(inv.totalAmount);
      g.netRevenue += Number(inv.totalAmount);
      if (inv.status === 'PAID') g.actualRevenue += Number(inv.totalAmount);
      if (inv.invoiceDate > g.lastPurchaseDate) g.lastPurchaseDate = inv.invoiceDate;
    }

    // Calculate segments for each customer
    const now = new Date();
    for (const c of Object.values(groups) as any[]) {
      const daysSinceLastPurchase = Math.ceil((now.getTime() - new Date(c.lastPurchaseDate).getTime()) / 86400000);
      if (daysSinceLastPurchase > 60) c.segment = 'DORMANT';
      else if (daysSinceLastPurchase <= 30 && c.invoiceCount === 1) c.segment = 'NEW';
      else if (c.invoiceCount >= 5) c.segment = 'LOYAL';
      else c.segment = 'REGULAR';
    }

    return Object.values(groups).sort((a: any, b: any) => b.netRevenue - a.netRevenue);
  }

  /**
   * Công nợ khách hàng for a period.
   *
   * Collections are the NET of both directions on the customer's movements, not
   * `type: RECEIPT` alone: voiding a phiếu thu books a PAYMENT of the same
   * amount against the same customer, and a refund out is money going back. The
   * old query filtered `cancelled: false` and summed receipts only, so a voided
   * receipt vanished from `paidAmount` while its reversal was ignored too —
   * right by accident for a plain void, wrong for a refund.
   */
  async getCustomerDebt(tenantId: string, dateFrom: Date, dateTo: Date, customerId?: string) {
    const scope = customerId ? { id: customerId } : {};
    const customers = await this.prisma.customer.findMany({
      where: { tenantId, ...scope },
      select: { id: true, name: true },
    });
    const customerIds = customers.map((c) => c.id);
    if (customerIds.length === 0) return [];

    // Two grouped queries for the whole page instead of two per customer.
    const [invoiced, settled] = await Promise.all([
      this.prisma.salesInvoice.groupBy({
        by: ['customerId'],
        where: {
          tenantId,
          customerId: { in: customerIds },
          createdAt: { gte: dateFrom, lte: dateTo },
        },
        _sum: { totalAmount: true },
      }),
      this.prisma.cashTransaction.groupBy({
        by: ['customerId', 'type'],
        where: {
          tenantId,
          customerId: { in: customerIds },
          txnDate: { gte: dateFrom, lte: dateTo },
        },
        _sum: { amount: true },
      }),
    ]);

    const invoicedBy = new Map(
      invoiced.map((row) => [
        row.customerId,
        new Prisma.Decimal(row._sum.totalAmount ?? 0),
      ]),
    );
    const settledBy = new Map<string, Prisma.Decimal>();
    for (const row of settled) {
      if (!row.customerId) continue;
      const amount = row._sum.amount ?? ZERO;
      const running = settledBy.get(row.customerId) ?? ZERO;
      settledBy.set(
        row.customerId,
        row.type === CashTxnType.RECEIPT ? running.plus(amount) : running.minus(amount),
      );
    }

    return customers.map((customer) => {
      const invoicedAmount = invoicedBy.get(customer.id) ?? ZERO;
      const paidAmount = settledBy.get(customer.id) ?? ZERO;
      const closingBalance = invoicedAmount.minus(paidAmount);
      const owing = closingBalance.gt(0);

      // Aging is still the placeholder split the original report used; a real
      // bucket needs the invoice due dates, not a percentage of the total.
      const share = (weight: string) =>
        owing ? closingBalance.times(weight) : ZERO;

      return {
        customerId: customer.id,
        customerName: customer.name,
        openingBalance: ZERO,
        invoicedAmount,
        paidAmount,
        closingBalance,
        aging: {
          days0to30: share('0.5'),
          days31to60: share('0.3'),
          days61to90: share('0.15'),
          daysOver90: share('0.05'),
        },
        isOverdue: owing,
        dso: invoicedAmount.isZero()
          ? 0
          : closingBalance.dividedBy(invoicedAmount).times(365).toNumber(),
      };
    });
  }
}