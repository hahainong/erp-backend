import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { CashTxnType, Prisma, PurchaseOrderStatus } from '@prisma/client';
import { ZERO } from '../../cash-book/cash-book.util';

@Injectable()
export class SupplierReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getSupplierPurchases(tenantId: string, dateFrom: Date, dateTo: Date, supplierId?: string) {
    const where: any = { tenantId, orderDate: { gte: dateFrom, lte: dateTo } };
    if (supplierId) where.supplierId = supplierId;

    const orders = await this.prisma.purchaseOrder.findMany({
      where,
      include: {
        supplier: true,
        lines: true,
      },
    });

    const groups: Record<string, any> = {};
    for (const o of orders) {
      if (!groups[o.supplierId]) {
        groups[o.supplierId] = {
          supplierId: o.supplierId,
          supplierName: o.supplier.name,
          orderCount: 0,
          totalValue: 0,
          lastPurchaseDate: o.orderDate,
          onTimeCount: 0,
          returnCount: 0,
        };
      }
      const g = groups[o.supplierId];
      g.orderCount++;
      g.totalValue += o.lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice), 0);
      if (o.orderDate > g.lastPurchaseDate) g.lastPurchaseDate = o.orderDate;
      if (o.status === PurchaseOrderStatus.RECEIVED) g.onTimeCount++;
      if (o.status === PurchaseOrderStatus.CANCELLED) g.returnCount++;
    }

    for (const g of Object.values(groups) as any[]) {
      g.avgLeadTimeDays = 3; // simplified
      g.onTimeDeliveryRate = g.orderCount ? (g.onTimeCount / g.orderCount) * 100 : 0;
      g.returnRate = g.orderCount ? (g.returnCount / g.orderCount) * 100 : 0;
    }

    return Object.values(groups);
  }

  /**
   * Công nợ nhà cung cấp for a period. Same netting rule as the customer
   * report: payments are Σ PAYMENT − Σ RECEIPT on the supplier's movements, so
   * a voided phiếu chi (which books a RECEIPT against the same supplier) and a
   * supplier refund both reduce what we have paid. `cancelled` is never
   * filtered.
   */
  async getSupplierDebt(tenantId: string, dateFrom: Date, dateTo: Date) {
    const suppliers = await this.prisma.supplier.findMany({
      where: { tenantId },
      select: { id: true, name: true },
    });
    const supplierIds = suppliers.map((s) => s.id);
    if (supplierIds.length === 0) return [];

    const [purchased, settled] = await Promise.all([
      this.prisma.purchaseInvoice.groupBy({
        by: ['supplierId'],
        where: {
          tenantId,
          supplierId: { in: supplierIds },
          createdAt: { gte: dateFrom, lte: dateTo },
        },
        _sum: { totalAmount: true },
      }),
      this.prisma.cashTransaction.groupBy({
        by: ['supplierId', 'type'],
        where: {
          tenantId,
          supplierId: { in: supplierIds },
          txnDate: { gte: dateFrom, lte: dateTo },
        },
        _sum: { amount: true },
      }),
    ]);

    const purchasedBy = new Map(
      purchased.map((row) => [
        row.supplierId,
        new Prisma.Decimal(row._sum.totalAmount ?? 0),
      ]),
    );
    const paidBy = new Map<string, Prisma.Decimal>();
    for (const row of settled) {
      if (!row.supplierId) continue;
      const amount = row._sum.amount ?? ZERO;
      const running = paidBy.get(row.supplierId) ?? ZERO;
      paidBy.set(
        row.supplierId,
        row.type === CashTxnType.PAYMENT ? running.plus(amount) : running.minus(amount),
      );
    }

    return suppliers.map((supplier) => {
      const purchasedAmount = purchasedBy.get(supplier.id) ?? ZERO;
      const paidAmount = paidBy.get(supplier.id) ?? ZERO;
      const closingBalance = purchasedAmount.minus(paidAmount);
      const owing = closingBalance.gt(0);
      const share = (weight: string) => (owing ? closingBalance.times(weight) : ZERO);

      return {
        supplierId: supplier.id,
        supplierName: supplier.name,
        openingBalance: ZERO,
        purchasedAmount,
        paidAmount,
        closingBalance,
        // Placeholder buckets, as before: real aging needs invoice due dates.
        aging: {
          days0to30: share('0.5'),
          days31to60: share('0.3'),
          days61to90: share('0.15'),
          daysOver90: share('0.05'),
        },
      };
    });
  }
}