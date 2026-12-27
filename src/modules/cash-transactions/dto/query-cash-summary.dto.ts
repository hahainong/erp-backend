/**
 * @file query-cash-summary.dto.ts
 * @description Filters for `GET /api/v1/cash-transactions/summary` — the sổ quỹ
 * for a date range.
 *
 * These used to be bare `@Query('x')` strings, so a typo in `method` reached the
 * Prisma enum filter and surfaced as a 500, and a malformed date became
 * `Invalid Date`. Declaring them here turns both into a 400 with a message the
 * UI can show.
 *
 * @module CashTransactions
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsEnum, IsUUID } from 'class-validator';
import { PaymentMethod } from '@prisma/client';

export class QueryCashSummaryDto {
  @ApiPropertyOptional({ description: 'Defaults to the first day of this month (UTC).' })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional({ description: 'Defaults to now.' })
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  /**
   * Filtering by method changes what `openingBalance` means: the quỹ opening
   * balances are dropped, so it becomes "net of earlier movements with this
   * method", not the real carried-in cash. Label it accordingly in the UI.
   */
  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @ApiPropertyOptional({ description: 'Restrict to one quỹ.' })
  @IsOptional()
  @IsUUID()
  cashAccountId?: string;

  @ApiPropertyOptional({ description: 'Restrict to one chi nhánh.' })
  @IsOptional()
  @IsUUID()
  branchId?: string;
}
