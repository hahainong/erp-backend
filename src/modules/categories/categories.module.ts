// ══════════════════════════════════════════════════════════════
// CATEGORIES MODULE
// ══════════════════════════════════════════════════════════════
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';

export class CreateCategoryDto {
  @ApiProperty({ example: 'Electronics' }) @IsString() @IsNotEmpty() @MaxLength(100) name: string;
}
export class UpdateCategoryDto extends PartialType(CreateCategoryDto) {}

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateCategoryDto) {
    const exists = await this.prisma.category.findUnique({ where: { tenantId_name: { tenantId, name: dto.name } } });
    if (exists) throw new ConflictException('Category already exists');
    return this.prisma.category.create({ data: { tenantId, name: dto.name } });
  }

  findAll(tenantId: string) {
    return this.prisma.category.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async findOne(tenantId: string, id: string) {
    const c = await this.prisma.category.findFirst({ where: { id, tenantId } });
    if (!c) throw new NotFoundException('Category not found');
    return c;
  }

  async update(tenantId: string, id: string, dto: UpdateCategoryDto) {
    await this.findOne(tenantId, id);
    return this.prisma.category.update({ where: { id }, data: dto });
  }

  async remove(tenantId: string, id: string) {
    await this.findOne(tenantId, id);
    return this.prisma.category.delete({ where: { id } });
  }
}

import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';

@ApiTags('Categories')
@ApiBearerAuth()
@Controller({ path: 'categories', version: '1' })
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}
  @Post() @Permissions('category:create')
  create(@CurrentTenant() t: string, @Body() dto: CreateCategoryDto) { return this.categoriesService.create(t, dto); }
  @Get() @Permissions('category:read')
  findAll(@CurrentTenant() t: string) { return this.categoriesService.findAll(t); }
  @Patch(':id') @Permissions('category:update')
  update(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto) { return this.categoriesService.update(t, id, dto); }
  @Delete(':id') @Permissions('category:delete')
  remove(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.categoriesService.remove(t, id); }
}

import { Module } from '@nestjs/common';
@Module({ providers: [CategoriesService], controllers: [CategoriesController], exports: [CategoriesService] })
export class CategoriesModule {}
