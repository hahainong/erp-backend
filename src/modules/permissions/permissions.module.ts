// src/modules/permissions/permissions.service.ts
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsOptional } from 'class-validator';
import { PrismaService } from '../../database/prisma.service';

export class CreatePermissionDto {
  @ApiProperty({ example: 'sales_order' }) @IsString() @IsNotEmpty() resource: string;
  @ApiProperty({ example: 'create' }) @IsString() @IsNotEmpty() action: string;
  @ApiPropertyOptional() @IsOptional() @IsString() description?: string;
}

@Injectable()
export class PermissionsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreatePermissionDto) {
    const exists = await this.prisma.permission.findUnique({
      where: { resource_action: { resource: dto.resource, action: dto.action } },
    });
    if (exists) throw new ConflictException('Permission already exists');
    return this.prisma.permission.create({ data: dto });
  }

  findAll() {
    return this.prisma.permission.findMany({ orderBy: [{ resource: 'asc' }, { action: 'asc' }] });
  }

  async findOne(id: string) {
    const p = await this.prisma.permission.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Permission not found');
    return p;
  }

  async remove(id: string) {
    await this.findOne(id);
    return this.prisma.permission.delete({ where: { id } });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Module } from '@nestjs/common';

@ApiTags('Permissions')
@ApiBearerAuth()
@Controller({ path: 'permissions', version: '1' })
export class PermissionsController {
  constructor(private readonly permissionsService: PermissionsService) {}

  @Post() @Permissions('permission:create') @ApiOperation({ summary: 'Create permission' })
  create(@Body() dto: CreatePermissionDto) { return this.permissionsService.create(dto); }

  @Get() @Permissions('permission:read') @ApiOperation({ summary: 'List all permissions' })
  findAll() { return this.permissionsService.findAll(); }

  @Delete(':id') @Permissions('permission:delete') @ApiOperation({ summary: 'Delete permission' })
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.permissionsService.remove(id); }
}

@Module({
  providers: [PermissionsService],
  controllers: [PermissionsController],
  exports: [PermissionsService],
})
export class PermissionsModule {}
