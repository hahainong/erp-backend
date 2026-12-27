import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { SalesOrderStatus } from '@prisma/client';

@Injectable()
export class OrderReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrders(tenantId: string, dateFrom: Date, dateTo: Date, status?: string, customerId?: string, employeeId?: string) {
    const where: any = {
      tenantId,
      createdAt: { gte: dateFrom, lte: dateTo },
    };
    if (status) where.status = status;
    if (customerId) where.customerId = customerId;

    const orders = await this.prisma.salesOrder.findMany({
      where,
      include: {
        customer: { select: { id: true, name: true } },
        lines: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const items = orders.map((o) => {
      const lineCount = o.lines.length;
      const totalAmount = o.lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitPrice), 0);
      const completedAt = o.status === SalesOrderStatus.CANCELLED || o.status === SalesOrderStatus.INVOICED ? o.createdAt : null;
      const processingDays = completedAt ? Math.ceil((completedAt.getTime() - o.createdAt.getTime()) / 86400000) : null;
      return {
        orderId: o.id,
        orderDate: o.orderDate,
        customer: o.customer,
        lineCount,
        totalAmount,
        status: o.status,
        createdAt: o.createdAt,
        processingDays,
      };
    });

    const totalOrders = orders.length;
    const confirmed = orders.filter((o) => o.status !== SalesOrderStatus.DRAFT && o.status !== SalesOrderStatus.CANCELLED).length;
    const cancelled = orders.filter((o) => o.status === SalesOrderStatus.CANCELLED).length;
    const completed = orders.filter((o) => o.status === SalesOrderStatus.INVOICED).length;
    const avgOrderValue = completed ? items.filter((i) => i.processingDays !== null).reduce((s, i) => s + i.totalAmount, 0) / completed : 0;
    const processingDaysArr = items.filter((i) => i.processingDays !== null).map((i) => i.processingDays!);
    const avgProcessingDays = processingDaysArr.length ? processingDaysArr.reduce((s, d) => s + d, 0) / processingDaysArr.length : 0;

    return {
      data: items,
      summary: {
        totalOrders,
        confirmed,
        cancelled,
        conversionRate: totalOrders ? confirmed / totalOrders * 100 : 0,
        cancellationRate: totalOrders ? cancelled / totalOrders * 100 : 0,
        avgOrderValue,
        avgProcessingDays,
      },
    };
  }
}