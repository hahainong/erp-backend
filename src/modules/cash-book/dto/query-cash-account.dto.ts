/**
 * @file query-cash-account.dto.ts
 * @description Filters for `GET /api/v1/cash-accounts`.
 * @module CashBook
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';
import { CashAccountKind } from '@prisma/client';
import { QueryBoolean } from '../../../common/decorators';

export class QueryCashAccountDto {
  @ApiPropertyOptional({ enum: CashAccountKind })
  @IsOptional()
  @IsEnum(CashAccountKind)
  kind?: CashAccountKind;

  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;

  @ApiPropertyOptional({
    description: 'Pass false to list the quỹ that have been deactivated.',
  })
  @QueryBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: 'Balances as of this instant (inclusive)' })
  @IsOptional()
  @IsDateString()
  asOf?: string;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) page?: number = 1;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) limit?: number = 20;
}
