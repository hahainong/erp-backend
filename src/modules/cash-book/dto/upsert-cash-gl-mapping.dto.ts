/**
 * @file upsert-cash-gl-mapping.dto.ts
 * @description Body for `PUT /api/v1/cash-gl-mappings` — points one loại thu chi
 * at the GL account that faces the fund.
 * @module CashBook
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsUUID } from 'class-validator';
import { CashCategory } from '@prisma/client';

export class UpsertCashGlMappingDto {
  @ApiProperty({ enum: CashCategory })
  @IsEnum(CashCategory)
  category!: CashCategory;

  @ApiProperty({ description: 'Counter-account: credited on a receipt, debited on a payment' })
  @IsUUID()
  glAccountId!: string;

  @ApiPropertyOptional({
    default: true,
    description:
      'Whether the category belongs in the income statement. Forced to false ' +
      'for TRANSFER_IN / TRANSFER_OUT, which only move money between our funds.',
  })
  @IsOptional()
  @IsBoolean()
  affectsPandL?: boolean;
}
