/**
 * @file query-ledger-entry.dto.ts
 * @description Filters for the debt sub-ledger report endpoints.
 * @module Partners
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
import { LedgerDirection, LedgerSourceType } from '@prisma/client';

export class QueryLedgerEntryDto {
  @ApiPropertyOptional({ description: 'Ignored on /partners/:id/ledger' })
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({ enum: LedgerDirection })
  @IsOptional()
  @IsEnum(LedgerDirection)
  direction?: LedgerDirection;

  @ApiPropertyOptional({ enum: LedgerSourceType })
  @IsOptional()
  @IsEnum(LedgerSourceType)
  sourceType?: LedgerSourceType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(1)
  limit?: number = 20;
}
