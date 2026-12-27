/**
 * @file query-accounting-period.dto.ts
 * @description Filters for `GET /api/v1/accounting-periods`.
 * @module CashBook
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNumber, IsOptional, Min } from 'class-validator';
import { AccountingPeriodStatus } from '@prisma/client';

export class QueryAccountingPeriodDto {
  @ApiPropertyOptional({ enum: AccountingPeriodStatus })
  @IsOptional()
  @IsEnum(AccountingPeriodStatus)
  status?: AccountingPeriodStatus;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) page?: number = 1;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) limit?: number = 20;
}
