// src/modules/items/items.controller.ts
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ItemsService, CreateItemDto, UpdateItemDto } from './items.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';

@ApiTags('Items')
@ApiBearerAuth()
@Controller({ path: 'items', version: '1' })
export class ItemsController {
  constructor(private readonly itemsService: ItemsService) {}

  @Post() @Permissions('item:create')
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateItemDto) {
    return this.itemsService.create(tenantId, dto);
  }

  @Get() @Permissions('item:read')
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'categoryId', required: false })
  findAll(
    @CurrentTenant() tenantId: string,
    @Query('page') page = 1, @Query('limit') limit = 20,
    @Query('search') search?: string, @Query('categoryId') categoryId?: string,
  ) { return this.itemsService.findAll(tenantId, +page, +limit, search, categoryId); }

  @Get(':id') @Permissions('item:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.itemsService.findOne(tenantId, id);
  }

  @Patch(':id') @Permissions('item:update')
  update(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateItemDto) {
    return this.itemsService.update(tenantId, id, dto);
  }

  @Delete(':id') @Permissions('item:delete')
  remove(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.itemsService.remove(tenantId, id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
import { Module } from '@nestjs/common';

@Module({
  providers: [ItemsService],
  controllers: [ItemsController],
  exports: [ItemsService],
})
export class ItemsModule {}
