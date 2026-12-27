// src/modules/warehouses/warehouses.module.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsOptional, MaxLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';

export class CreateWarehouseDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() location?: string;
}
export class UpdateWarehouseDto extends PartialType(CreateWarehouseDto) {}

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService) {}

  create(tenantId: string, dto: CreateWarehouseDto) {
    return this.prisma.warehouse.create({ data: { tenantId, ...dto } });
  }

  findAll(tenantId: string) {
    return this.prisma.warehouse.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async findOne(tenantId: string, id: string) {
    const wh = await this.prisma.warehouse.findFirst({ where: { id, tenantId } });
    if (!wh) throw new NotFoundException('Warehouse not found');
    return wh;
  }

  async update(tenantId: string, id: string, dto: UpdateWarehouseDto) {
    await this.findOne(tenantId, id);
    return this.prisma.warehouse.update({ where: { id }, data: dto });
  }

  async remove(tenantId: string, id: string) {
    await this.findOne(tenantId, id);
    return this.prisma.warehouse.delete({ where: { id } });
  }
}

import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Module } from '@nestjs/common';

@ApiTags('Warehouses')
@ApiBearerAuth()
@Controller({ path: 'warehouses', version: '1' })
export class WarehousesController {
  constructor(private readonly warehousesService: WarehousesService) {}
  @Post() @Permissions('warehouse:create')
  create(@CurrentTenant() t: string, @Body() dto: CreateWarehouseDto) { return this.warehousesService.create(t, dto); }
  @Get() @Permissions('warehouse:read')
  findAll(@CurrentTenant() t: string) { return this.warehousesService.findAll(t); }
  @Get(':id') @Permissions('warehouse:read')
  findOne(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.warehousesService.findOne(t, id); }
  @Patch(':id') @Permissions('warehouse:update')
  update(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWarehouseDto) { return this.warehousesService.update(t, id, dto); }
  @Delete(':id') @Permissions('warehouse:delete')
  remove(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.warehousesService.remove(t, id); }
}

@Module({ providers: [WarehousesService], controllers: [WarehousesController], exports: [WarehousesService] })
export class WarehousesModule {}
