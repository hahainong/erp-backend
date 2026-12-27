import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNumber, IsOptional, IsDateString, IsString, IsUUID, Min } from 'class-validator';
import { CashTxnType, PaymentMethod, CashCategory } from '@prisma/client';

export class CreateCashTransactionDto {
  @ApiProperty({ enum: CashTxnType })
  @IsEnum(CashTxnType)
  type!: CashTxnType;

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @ApiProperty({ enum: CashCategory })
  @IsEnum(CashCategory)
  category!: CashCategory;

  @ApiProperty()
  @IsNumber()
  @Min(0.0001)
  amount!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  txnDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  refType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  refId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;

  @ApiPropertyOptional({
    description:
      'Quỹ the money moves through. Omit to use the bank account’s fund, or the ' +
      'tenant’s default cash fund.',
  })
  @IsOptional()
  @IsUUID()
  cashAccountId?: string;

  @ApiPropertyOptional({ description: 'Chi nhánh. Defaults to the fund’s branch.' })
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}