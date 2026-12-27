// src/modules/purchase-orders/purchase-orders.module.ts
import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { IsUUID, IsDateString, IsArray, ValidateNested, IsNumber, Min, IsEnum } from 'class-validator';
import { Type } from 'class-transformer';
import { PrismaService } from '../../database/prisma.service';
import { PurchaseOrderStatus } from '@prisma/client';

export class PurchaseOrderLineDto {
  @ApiProperty() @IsUUID() itemId: string;
  @ApiProperty() @IsNumber() @Min(0.0001) quantity: number;
  @ApiProperty() @IsNumber() @Min(0) unitPrice: number;
}
export class CreatePurchaseOrderDto {
  @ApiProperty() @IsUUID() supplierId: string;
  @ApiProperty() @IsDateString() orderDate: string;
  @ApiProperty({ type: [PurchaseOrderLineDto] })
  @IsArray() @ValidateNested({ each: true }) @Type(() => PurchaseOrderLineDto)
  lines: PurchaseOrderLineDto[];
}
export class UpdatePurchaseOrderStatusDto {
  @ApiProperty({ enum: PurchaseOrderStatus }) @IsEnum(PurchaseOrderStatus) status: PurchaseOrderStatus;
}

@Injectable()
export class PurchaseOrdersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreatePurchaseOrderDto) {
    const supplier = await this.prisma.supplier.findFirst({ where: { id: dto.supplierId, tenantId, isActive: true } });
    if (!supplier) throw new NotFoundException('Supplier not found');

    const itemIds = [...new Set(dto.lines.map((l) => l.itemId))];
    const items = await this.prisma.item.findMany({ where: { id: { in: itemIds }, tenantId, isActive: true } });
    if (items.length !== itemIds.length) throw new BadRequestException('One or more items are invalid');

    return this.prisma.purchaseOrder.create({
      data: {
        tenantId, supplierId: dto.supplierId,
        orderDate: new Date(dto.orderDate),
        status: PurchaseOrderStatus.DRAFT,
        lines: { create: dto.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice })) },
      },
      include: {
        supplier: { select: { id: true, name: true } },
        lines: { include: { item: { select: { id: true, name: true } } } },
      },
    });
  }

  async findAll(tenantId: string, page = 1, limit = 20, status?: PurchaseOrderStatus) {
    const skip = (page - 1) * limit;
    const where: any = { tenantId };
    if (status) where.status = status;
    const [data, total] = await Promise.all([
      this.prisma.purchaseOrder.findMany({
        where, skip, take: limit, orderBy: { orderDate: 'desc' },
        include: { supplier: { select: { id: true, name: true } }, _count: { select: { lines: true } } },
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const po = await this.prisma.purchaseOrder.findFirst({
      where: { id, tenantId },
      include: {
        supplier: true,
        lines: { include: { item: { select: { id: true, name: true, unit: true } } } },
        purchaseInvoices: { select: { id: true, invoiceDate: true, totalAmount: true, status: true } },
      },
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    return po;
  }

  async updateStatus(tenantId: string, id: string, status: PurchaseOrderStatus) {
    const po = await this.findOne(tenantId, id);
    const valid: Record<string, PurchaseOrderStatus[]> = {
      DRAFT: [PurchaseOrderStatus.SENT, PurchaseOrderStatus.CANCELLED],
      SENT: [PurchaseOrderStatus.PARTIALLY_RECEIVED, PurchaseOrderStatus.RECEIVED, PurchaseOrderStatus.CANCELLED],
      PARTIALLY_RECEIVED: [PurchaseOrderStatus.RECEIVED, PurchaseOrderStatus.CANCELLED],
      RECEIVED: [], CANCELLED: [],
    };
    if (!valid[po.status]?.includes(status)) throw new BadRequestException(`Cannot transition from ${po.status} to ${status}`);
    return this.prisma.purchaseOrder.update({ where: { id }, data: { status } });
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Module } from '@nestjs/common';

@ApiTags('Purchase Orders')
@ApiBearerAuth()
@Controller({ path: 'purchase-orders', version: '1' })
export class PurchaseOrdersController {
  constructor(private readonly purchaseOrdersService: PurchaseOrdersService) {}

  @Post() @Permissions('purchase_order:create')
  create(@CurrentTenant() t: string, @Body() dto: CreatePurchaseOrderDto) { return this.purchaseOrdersService.create(t, dto); }

  @Get() @Permissions('purchase_order:read')
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'status', required: false, enum: PurchaseOrderStatus })
  findAll(@CurrentTenant() t: string, @Query('page') page = 1, @Query('limit') limit = 20, @Query('status') status?: PurchaseOrderStatus) {
    return this.purchaseOrdersService.findAll(t, +page, +limit, status);
  }

  @Get(':id') @Permissions('purchase_order:read')
  findOne(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.purchaseOrdersService.findOne(t, id); }

  @Patch(':id/status') @Permissions('purchase_order:update')
  updateStatus(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePurchaseOrderStatusDto) {
    return this.purchaseOrdersService.updateStatus(t, id, dto.status);
  }
}

@Module({ providers: [PurchaseOrdersService], controllers: [PurchaseOrdersController], exports: [PurchaseOrdersService] })
export class PurchaseOrdersModule {}
