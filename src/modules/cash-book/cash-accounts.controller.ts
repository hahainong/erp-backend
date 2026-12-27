/**
 * @file cash-accounts.controller.ts
 * @description `/api/v1/cash-accounts` — quỹ registry and fund balances.
 * @module CashBook
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { CashAccountsService } from './cash-accounts.service';
import { CreateCashAccountDto } from './dto/create-cash-account.dto';
import { UpdateCashAccountDto } from './dto/update-cash-account.dto';
import { QueryCashAccountDto } from './dto/query-cash-account.dto';

@ApiTags('Cash Accounts')
@ApiBearerAuth()
@Controller({ path: 'cash-accounts', version: '1' })
export class CashAccountsController {
  constructor(private readonly cashAccountsService: CashAccountsService) {}

  @Post()
  @Permissions('cash_account:create')
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateCashAccountDto) {
    return this.cashAccountsService.create(tenantId, dto);
  }

  @Get()
  @Permissions('cash_account:read')
  findAll(@CurrentTenant() tenantId: string, @Query() query: QueryCashAccountDto) {
    return this.cashAccountsService.findAll(tenantId, query);
  }

  /** Balance of every fund plus cash / bank totals. */
  @Get('balances')
  @Permissions('cash_account:read')
  getBalances(@CurrentTenant() tenantId: string, @Query() query: QueryCashAccountDto) {
    return this.cashAccountsService.getBalances(tenantId, {
      branchId: query.branchId,
      kind: query.kind,
      asOf: query.asOf ? new Date(query.asOf) : undefined,
      includeInactive: query.isActive === false,
    });
  }

  @Get(':id')
  @Permissions('cash_account:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.cashAccountsService.findOne(tenantId, id);
  }
  @Get(':id/balance')
  @Permissions('cash_account:read')
  async getBalance(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('asOf') asOf?: string,
  ) {
    const balance = await this.cashAccountsService.getBalance(
      tenantId,
      id,
      asOf ? new Date(asOf) : undefined,
    );
    return { cashAccountId: id, asOf: asOf ?? null, balance };
  }

  @Patch(':id')
  @Permissions('cash_account:update')
  update(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCashAccountDto,
  ) {
    return this.cashAccountsService.update(tenantId, id, dto);
  }
}
