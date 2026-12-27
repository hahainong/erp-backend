import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsBoolean } from 'class-validator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { BankAccountsService } from './bank-accounts.service';

export class CreateBankAccountDto {
  @ApiProperty() @IsString() accountNumber!: string;
  @ApiProperty() @IsString() bankName!: string;
  @ApiProperty() @IsString() accountHolder!: string;
}

export class UpdateBankAccountDto {
  @ApiPropertyOptional() @IsOptional() @IsString() accountNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() bankName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() accountHolder?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

@ApiTags('Bank Accounts')
@ApiBearerAuth()
@Controller({ path: 'bank-accounts', version: '1' })
export class BankAccountsController {
  constructor(private readonly bankAccountsService: BankAccountsService) {}

  @Post()
  @Permissions('bank_account:create')
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateBankAccountDto) {
    return this.bankAccountsService.create(tenantId, dto);
  }

  @Get()
  @Permissions('bank_account:read')
  findAll(@CurrentTenant() tenantId: string) {
    return this.bankAccountsService.findAll(tenantId);
  }

  @Get(':id')
  @Permissions('bank_account:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.bankAccountsService.findOne(tenantId, id);
  }

  @Patch(':id')
  @Permissions('bank_account:update')
  update(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBankAccountDto) {
    return this.bankAccountsService.update(tenantId, id, dto);
  }
}