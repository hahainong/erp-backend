// src/modules/sales-orders/sales-orders.service.ts
import {
  Injectable, NotFoundException, BadRequestException,
} from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsString, IsDateString, IsArray, ValidateNested,
  IsUUID, IsNumber, Min, IsOptional,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PrismaService } from '../../database/prisma.service';
import { SalesOrderStatus } from '@prisma/client';

// ── DTOs ──────────────────────────────────────────────────────────────────────
/**
 * @class SalesOrderLineDto
 * @description DTO for a sales order line item.
 */
export class SalesOrderLineDto {
  @ApiProperty() @IsUUID() itemId!: string;
  @ApiProperty() @IsNumber() @Min(0.0001) quantity!: number;
  @ApiProperty() @IsNumber() @Min(0) unitPrice!: number;
}

/**
 * @class CreateSalesOrderDto
 * @description DTO for creating a new sales order.
 */
export class CreateSalesOrderDto {
  @ApiProperty() @IsUUID() customerId!: string;
  @ApiProperty() @IsDateString() orderDate!: string;

  @ApiProperty({ type: [SalesOrderLineDto] })
  @IsArray() @ValidateNested({ each: true }) @Type(() => SalesOrderLineDto)
  lines!: SalesOrderLineDto[];
}

/**
 * @class UpdateSalesOrderDto
 * @description DTO for updating an existing sales order. Extends PartialType of CreateSalesOrderDto.
 */
export class UpdateSalesOrderDto extends PartialType(CreateSalesOrderDto) {}

/**
 * @class UpdateSalesOrderStatusDto
 * @description DTO for updating the status of a sales order.
 */
export class UpdateSalesOrderStatusDto {
  @ApiProperty({ enum: SalesOrderStatus }) status!: SalesOrderStatus;
}

// ── Service ───────────────────────────────────────────────────────────────────
/**
 * @class SalesOrdersService
 * @description Service for managing sales orders.
 */
@Injectable()
export class SalesOrdersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * @method create
   * @description Creates a new sales order.
   * @param tenantId The ID of the current tenant.
   * @param dto The data for creating the sales order.
   * @returns The created sales order.
   * @throws NotFoundException if the customer is not found.
   * @throws BadRequestException if one or more items are invalid or inactive.
   */
  async create(tenantId: string, dto: CreateSalesOrderDto) {
    // Validate customer belongs to tenant
    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, tenantId, isActive: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    // Validate all items belong to tenant
    const itemIds = [...new Set(dto.lines.map((l) => l.itemId))];
    const items = await this.prisma.item.findMany({
      where: { id: { in: itemIds }, tenantId, isActive: true },
    });
    if (items.length !== itemIds.length) {
      throw new BadRequestException('One or more items are invalid or inactive');
    }

    return this.prisma.salesOrder.create({
      data: {
        tenantId,
        customerId: dto.customerId,
        orderDate: new Date(dto.orderDate),
        status: SalesOrderStatus.DRAFT,
        lines: {
          create: dto.lines.map((l) => ({
            itemId: l.itemId,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
          })),
        },
      },
      include: {
        customer: { select: { id: true, name: true } },
        lines: { include: { item: { select: { id: true, name: true } } } },
      },
    });
  }

  /**
   * @method findAll
   * @description Retrieves a paginated list of sales orders for a given tenant.
   * @param tenantId The ID of the current tenant.
   * @param page The page number for pagination (defaults to 1).
   * @param limit The number of items per page for pagination (defaults to 20).
   * @param status Optional. The status to filter sales orders by.
   * @returns An object containing the sales order data and pagination metadata.
   */
  async findAll(tenantId: string, page = 1, limit = 20, status?: SalesOrderStatus) {
    const skip = (page - 1) * limit;
    const where: any = { tenantId };
    if (status) where.status = status;

    const [data, total] = await Promise.all([
      this.prisma.salesOrder.findMany({
        where, skip, take: limit,
        orderBy: { orderDate: 'desc' },
        include: {
          customer: { select: { id: true, name: true } },
          _count: { select: { lines: true } },
        },
      }),
      this.prisma.salesOrder.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  /**
   * @method findOne
   * @description Retrieves a single sales order by its ID for a given tenant.
   * @param tenantId The ID of the current tenant.
   * @param id The ID of the sales order to retrieve.
   * @returns The sales order with the specified ID.
   * @throws NotFoundException if the sales order is not found.
   */
  async findOne(tenantId: string, id: string) {
    const so = await this.prisma.salesOrder.findFirst({
      where: { id, tenantId },
      include: {
        customer: true,
        lines: {
          include: {
            item: { select: { id: true, name: true, unit: true } },
          },
        },
        salesInvoices: {
          select: { id: true, invoiceDate: true, totalAmount: true, status: true },
        },
      },
    });
    if (!so) throw new NotFoundException('Sales order not found');
    return so;
  }

  /**
   * @method updateStatus
   * @description Updates the status of a sales order, with state machine validation.
   * @param tenantId The ID of the current tenant.
   * @param id The ID of the sales order to update.
   * @param status The new status for the sales order.
   * @returns The updated sales order.
   * @throws BadRequestException if the status transition is invalid.
   */
  async updateStatus(tenantId: string, id: string, status: SalesOrderStatus) {
    const so = await this.findOne(tenantId, id);

    const validTransitions: Record<string, SalesOrderStatus[]> = {
      DRAFT: [SalesOrderStatus.CONFIRMED, SalesOrderStatus.CANCELLED],
      CONFIRMED: [SalesOrderStatus.PARTIALLY_INVOICED, SalesOrderStatus.CANCELLED],
      PARTIALLY_INVOICED: [SalesOrderStatus.INVOICED, SalesOrderStatus.CANCELLED],
      INVOICED: [],
      CANCELLED: [],
    };

    if (!validTransitions[so.status]?.includes(status)) {
      throw new BadRequestException(
        `Cannot transition from ${so.status} to ${status}`,
      );
    }

    return this.prisma.salesOrder.update({ where: { id }, data: { status } });
  }

  /**
   * @method remove
   * @description Deletes a sales order. Only draft orders can be deleted.
   * @param tenantId The ID of the current tenant.
   * @param id The ID of the sales order to delete.
   * @returns The deleted sales order.
   * @throws BadRequestException if the sales order is not in DRAFT status.
   */
  async remove(tenantId: string, id: string) {
    const so = await this.findOne(tenantId, id);
    if (so.status !== SalesOrderStatus.DRAFT) {
      throw new BadRequestException('Only draft orders can be deleted');
    }
    // Cascade deletes lines via Prisma schema
    return this.prisma.salesOrder.delete({ where: { id } });
  }
}
