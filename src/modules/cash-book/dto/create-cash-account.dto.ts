/**
 * @file create-cash-account.dto.ts
 * @description Body for `POST /api/v1/cash-accounts` — registers a quỹ.
 * @module CashBook
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CashAccountKind } from '@prisma/client';

export class CreateCashAccountDto {
  @ApiProperty({ example: 'QUY-TIENMAT' })
  @IsString()
  @MaxLength(32)
  code!: string;

  @ApiProperty({ example: 'Quỹ tiền mặt' })
  @IsString()
  name!: string;

  @ApiPropertyOptional({ enum: CashAccountKind, default: CashAccountKind.CASH })
  @IsOptional()
  @IsEnum(CashAccountKind)
  kind?: CashAccountKind;

  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;

  @ApiPropertyOptional({ description: 'Required for BANK funds' })
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;

  @ApiPropertyOptional({ description: 'GL cash account, e.g. 1111 / 1121' })
  @IsOptional()
  @IsUUID()
  glAccountId?: string;

  @ApiPropertyOptional({ description: 'Balance carried in as of openingDate' })
  @IsOptional()
  @IsNumber()
  openingBalance?: number;

  @ApiPropertyOptional() @IsOptional() @IsDateString() openingDate?: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() isDefault?: boolean;
}
