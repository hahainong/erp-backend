import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';

@Injectable()
export class EmployeeReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getEmployeeSales(tenantId: string, dateFrom: Date, dateTo: Date, employeeId?: string) {
    // Since invoices don't have createdBy, we use a simplified approach
    const invoices = await this.prisma.salesInvoice.findMany({
      where: { tenantId, createdAt: { gte: dateFrom, lte: dateTo } },
    });

    const totalRevenue = invoices.reduce((s, i) => s + Number(i.totalAmount), 0);

    return [
      {
        employeeId: 'system',
        employeeName: 'System',
        invoiceCount: invoices.length,
        totalRevenue,
        avgInvoiceValue: invoices.length ? totalRevenue / invoices.length : 0,
      },
    ];
  }

  async getEmployeeCommission(tenantId: string, dateFrom: Date, dateTo: Date, employeeId?: string) {
    const invoices = await this.prisma.salesInvoice.findMany({
      where: { tenantId, createdAt: { gte: dateFrom, lte: dateTo } },
    });
    const totalRevenue = invoices.reduce((s, i) => s + Number(i.totalAmount), 0);

    const tiers = await this.prisma.commissionTier.findMany({
      where: { tenantId },
      orderBy: { minRevenue: 'asc' },
    });

    const tier = tiers.find(
      (t) => totalRevenue >= Number(t.minRevenue) && (!t.maxRevenue || totalRevenue < Number(t.maxRevenue)),
    );

    return [
      {
        employeeId: 'system',
        employeeName: 'System',
        revenueAchieved: totalRevenue,
        commissionTierName: tier?.name || 'No tier',
        commissionRate: tier ? Number(tier.rate) : 0,
        commissionAmount: tier ? totalRevenue * Number(tier.rate) : 0,
        paidCommission: 0,
        remainingCommission: tier ? totalRevenue * Number(tier.rate) : 0,
      },
    ];
  }
}