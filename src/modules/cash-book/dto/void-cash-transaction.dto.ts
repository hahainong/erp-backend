/**
 * @file void-cash-transaction.dto.ts
 * @description Body for `POST /api/v1/cash-transactions/:id/void`.
 *
 * A movement is never deleted or edited. Voiding marks the original and books an
 * opposite one, so the pair nets to zero and the audit trail keeps both.
 * @module CashBook
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class VoidCashTransactionDto {
  @ApiPropertyOptional({ example: 'Thu sai khách hàng' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
