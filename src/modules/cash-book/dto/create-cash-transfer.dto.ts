/**
 * @file create-cash-transfer.dto.ts
 * @description Body for `POST /api/v1/cash-transactions/transfers` — chuyển quỹ.
 *
 * A transfer is two linked movements, not an edit: a PAYMENT leaves the source
 * fund and a RECEIPT lands in the destination, both sharing one
 * `transferGroupId` and one journal entry. Total cash is unchanged, which is
 * why neither leg may point at a P&L account.
 * @module CashBook
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export class CreateCashTransferDto {
  @ApiProperty() @IsUUID() fromCashAccountId!: string;

  @ApiProperty() @IsUUID() toCashAccountId!: string;

  @ApiProperty({ example: 5000000 })
  @IsNumber()
  @Min(0.0001)
  amount!: number;

  @ApiPropertyOptional() @IsOptional() @IsDateString() txnDate?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
}
