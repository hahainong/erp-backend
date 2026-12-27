/**
 * @file create-accounting-period.dto.ts
 * @description Body for `POST /api/v1/accounting-periods`.
 * @module CashBook
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString } from 'class-validator';

export class CreateAccountingPeriodDto {
  @ApiProperty({ example: 'Tháng 09/2026' })
  @IsString()
  name!: string;

  @ApiProperty({ example: '2026-09-01' })
  @IsDateString()
  periodStart!: string;

  @ApiProperty({ example: '2026-09-30' })
  @IsDateString()
  periodEnd!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
}
