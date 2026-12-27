// src/modules/items/items.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsUUID, IsNumber, Min, IsOptional, MaxLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';

export class CreateItemDto {
  @ApiProperty({ description: 'Item name', example: 'Thuốc lá Thăng Long' })
  @IsString() @IsNotEmpty() @MaxLength(200) name!: string;

  @ApiPropertyOptional({ description: 'Stock Keeping Unit code', example: 'THL-TL-001' })
  @IsOptional() @IsString() @MaxLength(100) sku?: string;

  @ApiPropertyOptional({ description: 'Barcode / EAN / UPC', example: '8934567890123' })
  @IsOptional() @IsString() @MaxLength(100) barcode?: string;

  @ApiPropertyOptional({ description: 'Brand name', example: 'Thăng Long' })
  @IsOptional() @IsString() @MaxLength(100) brand?: string;

  @ApiProperty({ description: 'Unit ID (Piece, Kg, Box, ...)' })
  @IsUUID() unitId!: string;

  @ApiProperty({ description: 'Category ID' })
  @IsUUID() categoryId!: string;

  @ApiProperty({ description: 'Selling price', example: 10000 })
  @IsNumber() @Min(0) price!: number;

  @ApiPropertyOptional({ description: 'Cost price / purchase price', example: 8000 })
  @IsOptional() @IsNumber() @Min(0) costPrice?: number;

  @ApiPropertyOptional({ description: 'Weight (kg)', example: 0.5 })
  @IsOptional() @IsNumber() @Min(0) weight?: number;

  @ApiPropertyOptional({ description: 'Minimum stock level for alerts', example: 10 })
  @IsOptional() @IsNumber() @Min(0) minStock?: number;

  @ApiPropertyOptional({ description: 'Maximum stock level for alerts', example: 200 })
  @IsOptional() @IsNumber() @Min(0) maxStock?: number;

  @ApiPropertyOptional({ description: 'Can be sold directly (point-of-sale)', example: true })
  @IsOptional() directSale?: boolean;

  @ApiPropertyOptional({ description: 'Product description', example: 'Thuốc lá điếu Thăng Long hộp cứng' })
  @IsOptional() @IsString() @MaxLength(500) description?: string;

  @ApiPropertyOptional({ description: 'Internal order note', example: 'Đặt hàng trước 3 ngày' })
  @IsOptional() @IsString() @MaxLength(500) orderNote?: string;

  @ApiPropertyOptional({ description: 'Product image URL', example: 'blob:http://localhost:5173/abc-123' })
  @IsOptional() @IsString() imageUrl?: string;

  @ApiPropertyOptional({ description: 'Initial stock quantity when creating item', example: 100 })
  @IsOptional() @IsNumber() @Min(0) initialStock?: number;

  @ApiPropertyOptional({ description: 'Warehouse ID for initial stock placement' })
  @IsOptional() @IsUUID() location?: string;
}
export class UpdateItemDto extends PartialType(CreateItemDto) {}

@Injectable()
export class ItemsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateItemDto) {
    // Validate unit & category belong to tenant
    const [unit, category] = await Promise.all([
      this.prisma.unit.findFirst({ where: { id: dto.unitId, tenantId } }),
      this.prisma.category.findFirst({ where: { id: dto.categoryId, tenantId } }),
    ]);
    if (!unit) throw new NotFoundException('Unit not found');
    if (!category) throw new NotFoundException('Category not found');

    // If location (warehouse) provided, validate it
    if (dto.location) {
      const warehouse = await this.prisma.warehouse.findFirst({ where: { id: dto.location, tenantId } });
      if (!warehouse) throw new NotFoundException('Warehouse not found');
    }

    const item = await this.prisma.item.create({
      data: {
        tenantId,
        name: dto.name,
        sku: dto.sku,
        barcode: dto.barcode,
        brand: dto.brand,
        unitId: dto.unitId,
        categoryId: dto.categoryId,
        price: dto.price,
        costPrice: dto.costPrice,
        weight: dto.weight,
        minStock: dto.minStock,
        maxStock: dto.maxStock,
        directSale: dto.directSale,
        description: dto.description,
        orderNote: dto.orderNote,
        imageUrl: dto.imageUrl,
      },
      include: { unit: true, category: true },
    });

    // Create initial stock entry if provided
    if (dto.initialStock != null && dto.initialStock > 0 && dto.location) {
      await this.prisma.inventoryTxn.create({
        data: {
          tenantId,
          itemId: item.id,
          toWhId: dto.location,
          quantity: dto.initialStock,
          txnDate: new Date(),
          txnType: 'ADJUSTMENT',
        },
      });
    }

    return item;
  }

  async findAll(tenantId: string, page = 1, limit = 20, search?: string, categoryId?: string) {
    const skip = (page - 1) * limit;
    const where: any = { tenantId, isActive: true };
    if (search) where.name = { contains: search, mode: 'insensitive' };
    if (categoryId) where.categoryId = categoryId;

    const [data, total] = await Promise.all([
      this.prisma.item.findMany({
        where, skip, take: limit, orderBy: { name: 'asc' },
        include: { unit: { select: { id: true, name: true } }, category: { select: { id: true, name: true } } },
      }),
      this.prisma.item.count({ where }),
    ]);

    // Attach stock totals for each item
    const itemsWithStock = await Promise.all(
      data.map(async (item) => {
        const [stockIn, stockOut] = await Promise.all([
          this.prisma.inventoryTxn.aggregate({
            where: { itemId: item.id, tenantId, toWhId: { not: null } },
            _sum: { quantity: true },
          }),
          this.prisma.inventoryTxn.aggregate({
            where: { itemId: item.id, tenantId, fromWhId: { not: null } },
            _sum: { quantity: true },
          }),
        ]);
        const totalIn = Number(stockIn._sum.quantity || 0);
        const totalOut = Number(stockOut._sum.quantity || 0);
        const totalStock = totalIn - totalOut;
        return { ...item, totalStock, totalStockValue: totalStock * Number(item.price) };
      }),
    );

    return { data: itemsWithStock, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const item = await this.prisma.item.findFirst({
      where: { id, tenantId },
      include: { unit: true, category: true },
    });
    if (!item) throw new NotFoundException('Item not found');

    // Attach stock total
    const [stockIn, stockOut] = await Promise.all([
      this.prisma.inventoryTxn.aggregate({
        where: { itemId: item.id, tenantId, toWhId: { not: null } },
        _sum: { quantity: true },
      }),
      this.prisma.inventoryTxn.aggregate({
        where: { itemId: item.id, tenantId, fromWhId: { not: null } },
        _sum: { quantity: true },
      }),
    ]);
    const totalStock = Number(stockIn._sum.quantity || 0) - Number(stockOut._sum.quantity || 0);
    return { ...item, totalStock, totalStockValue: totalStock * Number(item.price) };
  }

  async update(tenantId: string, id: string, dto: UpdateItemDto) {
    await this.findOne(tenantId, id);

    // If location (warehouse) provided for stock update, validate it
    if (dto.location) {
      const warehouse = await this.prisma.warehouse.findFirst({ where: { id: dto.location, tenantId } });
      if (!warehouse) throw new NotFoundException('Warehouse not found');
    }

    // Create initial stock entry if provided
    if (dto.initialStock != null && dto.initialStock > 0 && dto.location) {
      await this.prisma.inventoryTxn.create({
        data: {
          tenantId,
          itemId: id,
          toWhId: dto.location,
          quantity: dto.initialStock,
          txnDate: new Date(),
          txnType: 'ADJUSTMENT',
        },
      });
    }

    // Strip non-model fields before passing to Prisma
    const { initialStock, location, ...modelData } = dto as any;
    return this.prisma.item.update({
      where: { id },
      data: modelData,
      include: { unit: true, category: true },
    });
  }

  async remove(tenantId: string, id: string) {
    await this.findOne(tenantId, id);
    return this.prisma.item.update({ where: { id }, data: { isActive: false } });
  }
}
