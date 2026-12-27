// src/modules/inventory/inventory.controller.ts
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { InventoryService, CreateInventoryTxnDto } from './inventory.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';

@ApiTags('Inventory')
@ApiBearerAuth()
@Controller({ path: 'inventory', version: '1' })
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post('transactions')
  @Permissions('inventory:create')
  @ApiOperation({ summary: 'Record an inventory transaction' })
  createTxn(@CurrentTenant() tenantId: string, @Body() dto: CreateInventoryTxnDto) {
    return this.inventoryService.createTxn(tenantId, dto);
  }

  @Get('transactions')
  @Permissions('inventory:read')
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  findAll(
    @CurrentTenant() tenantId: string,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('itemId') itemId?: string,
  ) {
    return this.inventoryService.findAll(tenantId, +page, +limit, itemId);
  }

  @Get('stock/:itemId')
  @Permissions('inventory:read')
  @ApiOperation({ summary: 'Get current stock levels for an item across all warehouses' })
  getStock(
    @CurrentTenant() tenantId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.inventoryService.getStockByItem(tenantId, itemId);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
import { Module } from '@nestjs/common';

@Module({
  providers: [InventoryService],
  controllers: [InventoryController],
  exports: [InventoryService],
})
export class InventoryModule {}
