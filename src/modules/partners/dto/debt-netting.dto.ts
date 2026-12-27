/**
 * @file debt-netting.dto.ts
 * @description DTOs for controlled debt netting (cấn trừ công nợ).
 * @module Partners
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { DebtNettingStatus } from '@prisma/client';

/**
 * Netting is symmetric: the same figure leaves the receivable balance and the
 * payable balance. Send `amount`, or send the two explicit fields (they must
 * then be equal). The effective amount must be `<= min(receivable, payable)`.
 */
export class CreateDebtNettingDto {
  @ApiPropertyOptional({ description: 'Shorthand for both *AmountUsed fields' })
  @IsOptional()
  @IsNumber()
  @Min(0.0001)
  amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0.0001)
  receivableAmountUsed?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0.0001)
  payableAmountUsed?: number;

  @ApiPropertyOptional({ description: 'Link to the signed netting minutes' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  attachmentUrl?: string;

  @ApiPropertyOptional({ description: 'Copied onto both ledger entries' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class QueryDebtNettingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({ description: 'Performer — debt_netting_records.created_by' })
  @IsOptional()
  @IsUUID()
  createdBy?: string;

  @ApiPropertyOptional({ enum: DebtNettingStatus })
  @IsOptional()
  @IsEnum(DebtNettingStatus)
  status?: DebtNettingStatus;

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
