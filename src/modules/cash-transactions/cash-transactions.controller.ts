/**
 * @file cash-transactions.controller.ts
 * @description `/api/v1/cash-transactions` — sổ quỹ documents: phiếu thu,
 * phiếu chi, chuyển quỹ and huỷ phiếu.
 *
 * Nothing here updates or deletes a movement: the only corrections are a void
 * (which books a reversal) and a new document.
 * @module CashTransactions
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { CreateCashTransferDto } from '../cash-book/dto/create-cash-transfer.dto';
import { VoidCashTransactionDto } from '../cash-book/dto/void-cash-transaction.dto';
import { CashTransactionsService } from './cash-transactions.service';
import { CreateCashTransactionDto } from './dto/create-cash-transaction.dto';
import { QueryCashTransactionDto } from './dto/query-cash-transaction.dto';
import { QueryCashSummaryDto } from './dto/query-cash-summary.dto';

@ApiTags('Cash Transactions')
@ApiBearerAuth()
@Controller({ path: 'cash-transactions', version: '1' })
export class CashTransactionsController {
  constructor(private readonly cashTransactionsService: CashTransactionsService) {}

  @Post()
  @Permissions('cash:create')
  @ApiOperation({ summary: 'Record a phiếu thu / phiếu chi' })
  create(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateCashTransactionDto,
    @CurrentUser() user: any,
  ) {
    return this.cashTransactionsService.create(tenantId, dto, user.userId);
  }

  /** Chuyển quỹ: both legs and their single journal entry in one call. */
  @Post('transfers')
  @Permissions('cash:transfer')
  @ApiOperation({ summary: 'Transfer money between two quỹ' })
  transfer(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateCashTransferDto,
    @CurrentUser() user: any,
  ) {
    return this.cashTransactionsService.transfer(tenantId, dto, user.userId);
  }

  @Get()
  @Permissions('cash:read')
  findAll(@CurrentTenant() tenantId: string, @Query() query: QueryCashTransactionDto) {
    return this.cashTransactionsService.findAll(tenantId, query);
  }

  /** Sổ quỹ for a range: opening, movements, closing and the breakdowns. */
  @Get('summary')
  @Permissions('cash:read')
  @ApiOperation({ summary: 'Cash book summary (defaults to the current month)' })
  getSummary(
    @CurrentTenant() tenantId: string,
    @Query() query: QueryCashSummaryDto,
  ) {
    const now = new Date();
    const from = query.dateFrom
      ? new Date(query.dateFrom)
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const to = query.dateTo ? new Date(query.dateTo) : now;

    return this.cashTransactionsService.getLedgerSummary(tenantId, from, to, query.method, {
      cashAccountId: query.cashAccountId,
      branchId: query.branchId,
    });
  }

  @Get(':id')
  @Permissions('cash:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.cashTransactionsService.findOne(tenantId, id);
  }

  /** Huỷ phiếu — marks the document void and books its reversal. */
  @Post(':id/void')
  @Permissions('cash:void')
  @ApiOperation({ summary: 'Void a movement (both legs, for a chuyển quỹ)' })
  voidOne(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VoidCashTransactionDto,
    @CurrentUser() user: any,
  ) {
    return this.cashTransactionsService.voidTransaction(tenantId, id, user.userId, dto);
  }

  /** @deprecated Use `POST :id/void`; kept for existing clients. */
  @Post(':id/cancel')
  @Permissions('cash:update')
  cancel(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: any,
  ) {
    return this.cashTransactionsService.cancel(tenantId, id, user.userId);
  }

}
