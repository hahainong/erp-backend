import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { CashTxnType, SalesInvoiceStatus } from '@prisma/client';
import { ZERO } from '../../cash-book/cash-book.util';

@Injectable()
export class SalesReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getEndOfDay(tenantId: string, date: string) {
    const dayStart = new Date(date);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(date);
    dayEnd.setHours(23, 59, 59, 999);

    const invoices = await this.prisma.salesInvoice.findMany({
      where: { tenantId, createdAt: { gte: dayStart, lte: dayEnd } },
      include: { lines: true, customer: { select: { id: true, name: true } } },
    });

    // Cash movements for the day. `cancelled` is deliberately NOT filtered: a
    // voided phiếu is cancelled by its reversal, so hiding the original while
    // keeping the reversal would subtract the amount twice. Summed as Decimal.
    const cashTxns = await this.prisma.cashTransaction.groupBy({
      by: ['type'],
      where: { tenantId, txnDate: { gte: dayStart, lte: dayEnd } },
      _sum: { amount: true },
    });
    const sumOfType = (type: CashTxnType) =>
      cashTxns
        .filter((group) => group.type === type)
        .reduce((acc, group) => acc.plus(group._sum.amount ?? ZERO), ZERO);

    // Top items by sales amount
    const itemMap: Record<string, { itemId: string; qty: number; amount: number }> = {};
    for (const inv of invoices) {
      for (const line of inv.lines) {
        if (!itemMap[line.itemId]) itemMap[line.itemId] = { itemId: line.itemId, qty: 0, amount: 0 };
        itemMap[line.itemId].qty += Number(line.quantity);
        itemMap[line.itemId].amount += Number(line.unitPrice) * Number(line.quantity);
      }
    }
    const topItems = Object.values(itemMap)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 10);

    const grossRevenue = invoices.reduce((s, i) => s + Number(i.totalAmount), 0);
    const paidInvoices = invoices.filter((i) => i.status === SalesInvoiceStatus.PAID);
    const actualRevenue = paidInvoices.reduce((s, i) => s + Number(i.totalAmount), 0);

    return {
      date,
      sales: {
        invoiceCount: invoices.length,
        grossRevenue,
        netRevenue: grossRevenue,
        returnCount: 0,
        returnValue: 0,
        actualRevenue,
      },
      cashFlow: {
        totalReceipts: sumOfType(CashTxnType.RECEIPT),
        totalPayments: sumOfType(CashTxnType.PAYMENT),
      },
      items: {
        skuCount: Object.keys(itemMap).length,
        totalQty: Object.values(itemMap).reduce((s, it) => s + it.qty, 0),
        topItems,
      },
    };
  }

  async getSalesByPeriod(tenantId: string, dateFrom: Date, dateTo: Date, period: string = 'month') {
    // Get all invoices in range
    const invoices = await this.prisma.salesInvoice.findMany({
      where: { tenantId, createdAt: { gte: dateFrom, lte: dateTo } },
      select: { createdAt: true, totalAmount: true, status: true },
    });

    // Group by period
    const groups: Record<string, any> = {};
    for (const inv of invoices) {
      const d = new Date(inv.createdAt);
      let key: string;
      if (period === 'day') key = d.toISOString().slice(0, 10);
      else if (period === 'week') {
        const start = new Date(d);
        start.setDate(d.getDate() - d.getDay());
        key = start.toISOString().slice(0, 10);
      } else if (period === 'quarter') {
        key = `${d.getFullYear()}-Q${Math.ceil((d.getMonth() + 1) / 3)}`;
      } else if (period === 'year') key = `${d.getFullYear()}`;
      else key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

      if (!groups[key]) groups[key] = { period: key, invoiceCount: 0, grossRevenue: 0, netRevenue: 0, actualRevenue: 0 };
      groups[key].invoiceCount++;
      groups[key].grossRevenue += Number(inv.totalAmount);
      groups[key].netRevenue += Number(inv.totalAmount);
      if (inv.status === SalesInvoiceStatus.PAID) groups[key].actualRevenue += Number(inv.totalAmount);
    }

    return Object.values(groups).sort((a: any, b: any) => a.period.localeCompare(b.period));
  }

  async getSalesProfit(tenantId: string, dateFrom: Date, dateTo: Date) {
    // Get revenue by period
    const revenueData = await this.getSalesByPeriod(tenantId, dateFrom, dateTo, 'month');

    // Estimate COGS from inventory transactions
    const cogsTxns = await this.prisma.inventoryTxn.findMany({
      where: {
        tenantId,
        txnDate: { gte: dateFrom, lte: dateTo },
        txnType: 'SALES_SHIPMENT',
      },
      select: { quantity: true, itemId: true },
    });

    // Get item costs (use price as approximation)
    const items = await this.prisma.item.findMany({ where: { tenantId }, select: { id: true, price: true } });
    const priceMap = Object.fromEntries(items.map((i) => [i.id, Number(i.price)]));

    const totalCogs = cogsTxns.reduce((s, t) => s + Number(t.quantity) * (priceMap[t.itemId] || 0), 0);
    const totalRevenue = revenueData.reduce((s: number, r: any) => s + r.netRevenue, 0);

    return revenueData.map((r: any) => ({
      ...r,
      cogs: totalCogs * (r.netRevenue / (totalRevenue || 1)),
      grossProfit: r.netRevenue - totalCogs * (r.netRevenue / (totalRevenue || 1)),
      marginPct: r.netRevenue ? ((r.netRevenue - totalCogs * (r.netRevenue / (totalRevenue || 1))) / r.netRevenue * 100) : 0,
    }));
  }

  async getSalesByEmployee(tenantId: string, dateFrom: Date, dateTo: Date, employeeId?: string) {
    const where: any = { tenantId, createdAt: { gte: dateFrom, lte: dateTo } };
    if (employeeId) where.createdBy = employeeId;

    const invoices = await this.prisma.salesInvoice.findMany({
      where,
      include: { lines: true },
    });

    // Group by employee (creator user)
    const groups: Record<string, any> = {};
    for (const inv of invoices) {
      // Since we don't have createdBy on invoices yet, we use a placeholder
      const empId = 'system';
      if (!groups[empId]) {
        groups[empId] = {
          employeeId: empId,
          employeeName: 'System',
          invoiceCount: 0,
          grossRevenue: 0,
          netRevenue: 0,
          actualRevenue: 0,
        };
      }
      groups[empId].invoiceCount++;
      groups[empId].grossRevenue += Number(inv.totalAmount);
      groups[empId].netRevenue += Number(inv.totalAmount);
      if (inv.status === SalesInvoiceStatus.PAID) groups[empId].actualRevenue += Number(inv.totalAmount);
    }

    // Calculate commission
    const tiers = await this.prisma.commissionTier.findMany({
      where: { tenantId },
      orderBy: { minRevenue: 'asc' },
    });

    for (const emp of Object.values(groups) as any[]) {
      const tier = tiers.find(
        (t) => emp.netRevenue >= Number(t.minRevenue) && (!t.maxRevenue || emp.netRevenue < Number(t.maxRevenue)),
      );
      emp.commission = tier ? emp.netRevenue * Number(tier.rate) : 0;
      emp.commissionRate = tier ? Number(tier.rate) : 0;
    }

    return Object.values(groups);
  }
}