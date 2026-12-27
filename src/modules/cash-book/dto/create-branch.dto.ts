/**
 * @file create-branch.dto.ts
 * @description Body for `POST /api/v1/branches`.
 * @module CashBook
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateBranchDto {
  @ApiProperty({ example: 'CN01' })
  @IsString()
  @MaxLength(32)
  code!: string;

  @ApiProperty({ example: 'Chi nhánh Quận 1' })
  @IsString()
  name!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() address?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() phone?: string;

  @ApiPropertyOptional({ description: 'Used when a document names no branch' })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}
