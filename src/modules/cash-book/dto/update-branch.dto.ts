/**
 * @file update-branch.dto.ts
 * @description Body for `PATCH /api/v1/branches/:id`. `code` is immutable —
 * it appears in document references, so changing it would rewrite history.
 * @module CashBook
 */
import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateBranchDto } from './create-branch.dto';

export class UpdateBranchDto extends PartialType(
  OmitType(CreateBranchDto, ['code'] as const),
) {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
