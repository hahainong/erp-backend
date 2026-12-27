import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { InventoryTxnType } from '@prisma/client';

@Injectable()
export class ItemReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getItemSales(tenantId: string, dateFrom: Date, dateTo: Date, categoryId?: string) {
    const where: any = {
      invoice: { tenantId, createdAt: { gte: dateFrom, lte: dateTo } },
    };
    if (categoryId) where.item = { categoryId };

    const lines = await this.prisma.salesInvoiceLine.findMany({
      where,
      include: { item: { include: { category: true, unit: true } } },
    });

    const groups: Record<string, any> = {};
    for (const line of lines) {
      if (!groups[line.itemId]) {
        groups[line.itemId] = {
          itemId: line.itemId,
          itemName: line.item.name,
          categoryId: line.item.categoryId,
          categoryName: line.item.category?.name,
          unitName: line.item.unit?.name,
          qtySold: 0,
          grossRevenue: 0,
          netRevenue: 0,
        };
      }
      groups[line.itemId].qtySold += Number(line.quantity);
      groups[line.itemId].grossRevenue += Number(line.quantity) * Number(line.unitPrice);
      groups[line.itemId].netRevenue += Number(line.quantity) * Number(line.unitPrice);
    }

    return Object.values(groups).sort((a: any, b: any) => b.netRevenue - a.netRevenue);
  }

  async getItemProfit(tenantId: string, dateFrom: Date, dateTo: Date, categoryId?: string) {
    const itemSales = await this.getItemSales(tenantId, dateFrom, dateTo, categoryId);

    for (const item of itemSales as any[]) {
      // Get COGS from inventory SALES_SHIPMENT transactions
      const cogsTxns = await this.prisma.inventoryTxn.findMany({
        where: {
          tenantId,
          itemId: item.itemId,
          txnType: InventoryTxnType.SALES_SHIPMENT,
          txnDate: { gte: dateFrom, lte: dateTo },
        },
      });
      const cogs = cogsTxns.reduce((s, t) => s + Number(t.quantity) * Number(t.itemId ? 1 : 0), 0);
      // Approximate cost = price * 0.7 (standard margin assumption)
      const itemRec = await this.prisma.item.findFirst({ where: { id: item.itemId, tenantId } });
      const unitCost = itemRec ? Number(itemRec.price) * 0.7 : 0;
      item.cogs = item.qtySold * unitCost;
      item.grossProfit = item.netRevenue - item.cogs;
      item.marginPct = item.netRevenue ? (item.grossProfit / item.netRevenue) * 100 : 0;
    }

    return itemSales;
  }

  async getStockMovement(tenantId: string, dateFrom: Date, dateTo: Date, warehouseId?: string, itemId?: string) {
    const where: any = { tenantId, txnDate: { gte: dateFrom, lte: dateTo } };
    if (warehouseId) where.fromWhId = warehouseId;
    if (itemId) where.itemId = itemId;

    const txns = await this.prisma.inventoryTxn.findMany({
      where,
      include: { item: { include: { unit: true } }, fromWarehouse: true, toWarehouse: true },
      orderBy: { txnDate: 'asc' },
    });

    // Group by item+warehouse
    const groups: Record<string, any> = {};
    for (const t of txns) {
      // Opening stock before dateFrom
      const key = `${t.itemId}_${t.toWhId || t.fromWhId || 'main'}`;
      if (!groups[key]) {
        groups[key] = {
          itemId: t.itemId,
          itemName: t.item.name,
          unitName: t.item.unit?.name,
          warehouseId: t.toWhId || t.fromWhId || 'main',
          warehouseName: t.toWarehouse?.name || t.fromWarehouse?.name || 'Main',
          openingQty: 0,
          openingValue: 0,
          qtyIn: 0,
          valueIn: 0,
          qtyOut: 0,
          valueOut: 0,
          closingQty: 0,
          closingValue: 0,
          avgCost: Number(t.item.price) * 0.7, // approximate
        };
      }
      const g = groups[key];
      const qty = Number(t.quantity);
      const cost = qty * (Number(t.item.price) * 0.7);
      if (t.txnType === InventoryTxnType.PURCHASE_RECEIPT || t.txnType === InventoryTxnType.RETURN) {
        g.qtyIn += qty;
        g.valueIn += cost;
      } else {
        g.qtyOut += qty;
        g.valueOut += cost;
      }
    }

    for (const g of Object.values(groups) as any[]) {
      g.closingQty = g.openingQty + g.qtyIn - g.qtyOut;
      g.closingValue = g.openingValue + g.valueIn - g.valueOut;
    }

    return Object.values(groups);
  }

  async getStockMovementDetail(tenantId: string, dateFrom: Date, dateTo: Date, itemId: string, warehouseId?: string) {
    const where: any = {
      tenantId,
      itemId,
      txnDate: { gte: dateFrom, lte: dateTo },
    };
    if (warehouseId) where.fromWhId = warehouseId;

    const txns = await this.prisma.inventoryTxn.findMany({
      where,
      include: { item: true },
      orderBy: { txnDate: 'asc' },
    });

    let balance = 0;
    return txns.map((t) => {
      const qtyIn = (t.txnType === InventoryTxnType.PURCHASE_RECEIPT || t.txnType === InventoryTxnType.RETURN) ? Number(t.quantity) : 0;
      const qtyOut = (t.txnType === InventoryTxnType.SALES_SHIPMENT || t.txnType === InventoryTxnType.ADJUSTMENT) ? Number(t.quantity) : 0;
      balance += qtyIn - qtyOut;
      return {
        txnDate: t.txnDate,
        txnType: t.txnType,
        qtyIn,
        qtyOut,
        balanceAfter: balance,
        unitCost: Number(t.item.price) * 0.7,
        note: '',
      };
    });
  }
}