// src/modules/sales-orders/sales-orders.controller.ts
import {
  Body, Controller, Delete, Get, Param,
  ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  SalesOrdersService, CreateSalesOrderDto,
  UpdateSalesOrderStatusDto,
} from './sales-orders.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { SalesOrderStatus } from '@prisma/client';

/**
 * @class SalesOrdersController
 * @description Controller for managing sales orders.
 */
@ApiTags('Sales Orders')
@ApiBearerAuth()
@Controller({ path: 'sales-orders', version: '1' })
export class SalesOrdersController {
  constructor(private readonly salesOrdersService: SalesOrdersService) {}

  /**
   * @method create
   * @description Creates a new sales order.
   * @param tenantId The ID of the current tenant.
   * @param dto The data for creating the sales order.
   * @returns The created sales order.
   */
  @Post()
  @Permissions('sales_order:create')
  @ApiOperation({ summary: 'Create sales order' })
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateSalesOrderDto) {
    return this.salesOrdersService.create(tenantId, dto);
  }

  /**
   * @method findAll
   * @description Retrieves a list of sales orders.
   * @param tenantId The ID of the current tenant.
   * @param page The page number for pagination.
   * @param limit The number of items per page for pagination.
   * @param status The status to filter sales orders by.
   * @returns A paginated list of sales orders.
   */
  @Get()
  @Permissions('sales_order:read')
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'status', required: false, enum: SalesOrderStatus })
  findAll(
    @CurrentTenant() tenantId: string,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('status') status?: SalesOrderStatus,
  ) {
    return this.salesOrdersService.findAll(tenantId, +page, +limit, status);
  }

  /**
   * @method findOne
   * @description Retrieves a single sales order by ID.
   * @param tenantId The ID of the current tenant.
   * @param id The ID of the sales order to retrieve.
   * @returns The sales order with the specified ID.
   */
  @Get(':id')
  @Permissions('sales_order:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.salesOrdersService.findOne(tenantId, id);
  }

  /**
   * @method updateStatus
   * @description Updates the status of a sales order.
   * @param tenantId The ID of the current tenant.
   * @param id The ID of the sales order to update.
   * @param dto The data containing the new status.
   * @returns The updated sales order.
   */
  @Patch(':id/status')
  @Permissions('sales_order:update')
  @ApiOperation({ summary: 'Update sales order status (state machine)' })
  updateStatus(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSalesOrderStatusDto,
  ) {
    return this.salesOrdersService.updateStatus(tenantId, id, dto.status);
  }

  /**
   * @method remove
   * @description Deletes a draft sales order.
   * @param tenantId The ID of the current tenant.
   * @param id The ID of the sales order to delete.
   * @returns The deleted sales order.
   */
  @Delete(':id')
  @Permissions('sales_order:delete')
  @ApiOperation({ summary: 'Delete draft sales order' })
  remove(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.salesOrdersService.remove(tenantId, id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
import { Module } from '@nestjs/common';

/**
 * @class SalesOrdersModule
 * @description Module for sales orders.
 */
@Module({
  providers: [SalesOrdersService],
  controllers: [SalesOrdersController],
  exports: [SalesOrdersService],
})
export class SalesOrdersModule {}
