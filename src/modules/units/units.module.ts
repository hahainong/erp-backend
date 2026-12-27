// ══════════════════════════════════════════════════════════════
// UNITS MODULE
// ══════════════════════════════════════════════════════════════

// src/modules/units/units.service.ts
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';

export class CreateUnitDto {
  @ApiProperty({ example: 'Kilogram' }) @IsString() @IsNotEmpty() @MaxLength(100) name: string;
}
export class UpdateUnitDto extends PartialType(CreateUnitDto) {}

@Injectable()
export class UnitsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateUnitDto) {
    const exists = await this.prisma.unit.findUnique({ where: { tenantId_name: { tenantId, name: dto.name } } });
    if (exists) throw new ConflictException('Unit name already exists');
    return this.prisma.unit.create({ data: { tenantId, name: dto.name } });
  }

  findAll(tenantId: string) {
    return this.prisma.unit.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async findOne(tenantId: string, id: string) {
    const u = await this.prisma.unit.findFirst({ where: { id, tenantId } });
    if (!u) throw new NotFoundException('Unit not found');
    return u;
  }

  async update(tenantId: string, id: string, dto: UpdateUnitDto) {
    await this.findOne(tenantId, id);
    return this.prisma.unit.update({ where: { id }, data: dto });
  }

  async remove(tenantId: string, id: string) {
    await this.findOne(tenantId, id);
    return this.prisma.unit.delete({ where: { id } });
  }
}

// ── Controller ────────────────────────────────────────────────
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';

@ApiTags('Units')
@ApiBearerAuth()
@Controller({ path: 'units', version: '1' })
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}
  @Post() @Permissions('unit:create')
  create(@CurrentTenant() t: string, @Body() dto: CreateUnitDto) { return this.unitsService.create(t, dto); }
  @Get() @Permissions('unit:read')
  findAll(@CurrentTenant() t: string) { return this.unitsService.findAll(t); }
  @Patch(':id') @Permissions('unit:update')
  update(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUnitDto) { return this.unitsService.update(t, id, dto); }
  @Delete(':id') @Permissions('unit:delete')
  remove(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.unitsService.remove(t, id); }
}

import { Module } from '@nestjs/common';
@Module({ providers: [UnitsService], controllers: [UnitsController], exports: [UnitsService] })
export class UnitsModule {}
