// src/modules/inventory/inventory.service.ts
import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUUID, IsNumber, Min, IsEnum, IsDateString, IsOptional } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';
import { InventoryTxnType } from '@prisma/client';

// ── DTOs ──────────────────────────────────────────────────────────────────────
export class CreateInventoryTxnDto {
  @ApiProperty() @IsUUID() itemId: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() fromWhId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() toWhId?: string;
  @ApiProperty() @IsNumber() @Min(0.0001) quantity: number;
  @ApiProperty() @IsDateString() txnDate: string;
  @ApiProperty({ enum: InventoryTxnType }) @IsEnum(InventoryTxnType) txnType: InventoryTxnType;
}

// ── Service ───────────────────────────────────────────────────────────────────
@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async createTxn(tenantId: string, dto: CreateInventoryTxnDto) {
    // Validate item
    const item = await this.prisma.item.findFirst({ where: { id: dto.itemId, tenantId } });
    if (!item) throw new NotFoundException('Item not found');

    // Validate warehouses if provided
    if (dto.fromWhId) {
      const wh = await this.prisma.warehouse.findFirst({ where: { id: dto.fromWhId, tenantId } });
      if (!wh) throw new NotFoundException('Source warehouse not found');
    }
    if (dto.toWhId) {
      const wh = await this.prisma.warehouse.findFirst({ where: { id: dto.toWhId, tenantId } });
      if (!wh) throw new NotFoundException('Destination warehouse not found');
    }

    // TRANSFER requires both warehouses
    if (dto.txnType === InventoryTxnType.TRANSFER && (!dto.fromWhId || !dto.toWhId)) {
      throw new BadRequestException('Transfer requires both source and destination warehouse');
    }

    return this.prisma.inventoryTxn.create({
      data: {
        tenantId,
        itemId: dto.itemId,
        fromWhId: dto.fromWhId,
        toWhId: dto.toWhId,
        quantity: dto.quantity,
        txnDate: new Date(dto.txnDate),
        txnType: dto.txnType,
      },
      include: {
        item: { select: { id: true, name: true } },
        fromWarehouse: { select: { id: true, name: true } },
        toWarehouse: { select: { id: true, name: true } },
      },
    });
  }

  async findAll(tenantId: string, page = 1, limit = 20, itemId?: string) {
    const skip = (page - 1) * limit;
    const where: any = { tenantId };
    if (itemId) where.itemId = itemId;

    const [data, total] = await Promise.all([
      this.prisma.inventoryTxn.findMany({
        where, skip, take: limit,
        orderBy: { txnDate: 'desc' },
        include: {
          item: { select: { id: true, name: true } },
          fromWarehouse: { select: { id: true, name: true } },
          toWarehouse: { select: { id: true, name: true } },
        },
      }),
      this.prisma.inventoryTxn.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  /**
   * Calculate current stock per warehouse for an item using aggregation.
   * Stock = SUM(receipts to wh) - SUM(shipments from wh)
   */
  async getStockByItem(tenantId: string, itemId: string) {
    const item = await this.prisma.item.findFirst({ where: { id: itemId, tenantId } });
    if (!item) throw new NotFoundException('Item not found');

    const txns = await this.prisma.inventoryTxn.findMany({
      where: { tenantId, itemId },
      select: { fromWhId: true, toWhId: true, quantity: true },
    });

    const stock: Record<string, number> = {};
    for (const t of txns) {
      if (t.toWhId) {
        stock[t.toWhId] = (stock[t.toWhId] ?? 0) + Number(t.quantity);
      }
      if (t.fromWhId) {
        stock[t.fromWhId] = (stock[t.fromWhId] ?? 0) - Number(t.quantity);
      }
    }

    const warehouseIds = Object.keys(stock);
    const warehouses = warehouseIds.length
      ? await this.prisma.warehouse.findMany({
          where: { id: { in: warehouseIds } },
          select: { id: true, name: true },
        })
      : [];

    const whMap = Object.fromEntries(warehouses.map((w) => [w.id, w.name]));
    return {
      item: { id: item.id, name: item.name },
      stock: Object.entries(stock).map(([whId, qty]) => ({
        warehouseId: whId,
        warehouseName: whMap[whId] ?? 'Unknown',
        quantity: qty,
      })),
    };
  }
}
