/**
 * @file update-cash-account.dto.ts
 * @description Body for `PATCH /api/v1/cash-accounts/:id`. `code` is immutable.
 *
 * Changing `openingBalance` shifts every balance derived from this fund, so it
 * is a deliberately separate, permissioned edit rather than part of a movement.
 * @module CashBook
 */
import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateCashAccountDto } from './create-cash-account.dto';

export class UpdateCashAccountDto extends PartialType(
  OmitType(CreateCashAccountDto, ['code'] as const),
) {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
