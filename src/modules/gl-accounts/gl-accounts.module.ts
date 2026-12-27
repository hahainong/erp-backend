// src/modules/gl-accounts/gl-accounts.module.ts
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsEnum, MaxLength } from 'class-validator';
import { GlAccountType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

export class CreateGlAccountDto {
  @ApiProperty({ example: '1000' }) @IsString() @IsNotEmpty() @MaxLength(50) code: string;
  @ApiProperty({ example: 'Cash and Cash Equivalents' }) @IsString() @IsNotEmpty() @MaxLength(200) name: string;
  @ApiProperty({ enum: GlAccountType }) @IsEnum(GlAccountType) type: GlAccountType;
}
export class UpdateGlAccountDto extends PartialType(CreateGlAccountDto) {}

@Injectable()
export class GlAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateGlAccountDto) {
    const exists = await this.prisma.glAccount.findUnique({ where: { tenantId_code: { tenantId, code: dto.code } } });
    if (exists) throw new ConflictException('Account code already exists');
    return this.prisma.glAccount.create({ data: { tenantId, ...dto } });
  }

  findAll(tenantId: string, type?: GlAccountType) {
    const where: any = { tenantId };
    if (type) where.type = type;
    return this.prisma.glAccount.findMany({ where, orderBy: { code: 'asc' } });
  }

  async findOne(tenantId: string, id: string) {
    const a = await this.prisma.glAccount.findFirst({ where: { id, tenantId } });
    if (!a) throw new NotFoundException('GL account not found');
    return a;
  }

  async update(tenantId: string, id: string, dto: UpdateGlAccountDto) {
    await this.findOne(tenantId, id);
    return this.prisma.glAccount.update({ where: { id }, data: dto });
  }
}

import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Module } from '@nestjs/common';

@ApiTags('GL Accounts')
@ApiBearerAuth()
@Controller({ path: 'gl-accounts', version: '1' })
export class GlAccountsController {
  constructor(private readonly glAccountsService: GlAccountsService) {}

  @Post() @Permissions('gl_account:create')
  create(@CurrentTenant() t: string, @Body() dto: CreateGlAccountDto) { return this.glAccountsService.create(t, dto); }

  @Get() @Permissions('gl_account:read')
  @ApiQuery({ name: 'type', required: false, enum: GlAccountType })
  findAll(@CurrentTenant() t: string, @Query('type') type?: GlAccountType) { return this.glAccountsService.findAll(t, type); }

  @Get(':id') @Permissions('gl_account:read')
  findOne(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.glAccountsService.findOne(t, id); }

  @Patch(':id') @Permissions('gl_account:update')
  update(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateGlAccountDto) { return this.glAccountsService.update(t, id, dto); }
}

@Module({ providers: [GlAccountsService], controllers: [GlAccountsController], exports: [GlAccountsService] })
export class GlAccountsModule {}
