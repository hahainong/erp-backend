/**
 * @file accounting-periods.controller.ts
 * @description `/api/v1/accounting-periods` — chốt sổ.
 * @module CashBook
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { AccountingPeriodsService } from './accounting-periods.service';
import { CreateAccountingPeriodDto } from './dto/create-accounting-period.dto';
import { QueryAccountingPeriodDto } from './dto/query-accounting-period.dto';

@ApiTags('Accounting Periods')
@ApiBearerAuth()
@Controller({ path: 'accounting-periods', version: '1' })
export class AccountingPeriodsController {
  constructor(private readonly accountingPeriodsService: AccountingPeriodsService) {}

  @Post()
  @Permissions('accounting_period:create')
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateAccountingPeriodDto) {
    return this.accountingPeriodsService.create(tenantId, dto);
  }

  @Get()
  @Permissions('accounting_period:read')
  findAll(@CurrentTenant() tenantId: string, @Query() query: QueryAccountingPeriodDto) {
    return this.accountingPeriodsService.findAll(tenantId, query);
  }

  @Get(':id')
  @Permissions('accounting_period:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.accountingPeriodsService.findOne(tenantId, id);
  }

  /** Freezes the range: no posting, voiding or back-dating into it afterwards. */
  @Post(':id/close')
  @Permissions('accounting_period:close')
  close(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: any,
    @Body('note') note?: string,
  ) {
    return this.accountingPeriodsService.close(tenantId, id, user.userId, note);
  }

  @Post(':id/reopen')
  @Permissions('accounting_period:close')
  reopen(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('note') note?: string,
  ) {
    return this.accountingPeriodsService.reopen(tenantId, id, note);
  }
}
