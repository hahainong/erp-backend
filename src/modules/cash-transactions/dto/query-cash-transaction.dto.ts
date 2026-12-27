import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';
import { CashTxnType, PaymentMethod, CashCategory } from '@prisma/client';
import { QueryBoolean } from '../../../common/decorators';

export class QueryCashTransactionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiPropertyOptional({ enum: CashTxnType })
  @IsOptional()
  @IsEnum(CashTxnType)
  type?: CashTxnType;

  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @ApiPropertyOptional({ enum: CashCategory })
  @IsOptional()
  @IsEnum(CashCategory)
  category?: CashCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional({ description: 'Only movements through this quỹ.' })
  @IsOptional()
  @IsUUID()
  cashAccountId?: string;

  @ApiPropertyOptional({ description: 'Only movements of this chi nhánh.' })
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({
    default: true,
    description:
      'Voided documents and their reversals are listed by default, so the list ' +
      'reconciles with the balance. Pass false to hide both sides of a void.',
  })
  @QueryBoolean()
  includeVoided?: boolean = true;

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