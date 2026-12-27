/**
 * @file query-branch.dto.ts
 * @description Filters for `GET /api/v1/branches`.
 * @module CashBook
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, Min } from 'class-validator';
import { QueryBoolean } from '../../../common/decorators';

export class QueryBranchDto {
  @ApiPropertyOptional({
    description: 'Pass false to list the chi nhánh that have been deactivated.',
  })
  @QueryBoolean()
  isActive?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) page?: number = 1;

  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(1) limit?: number = 20;
}
