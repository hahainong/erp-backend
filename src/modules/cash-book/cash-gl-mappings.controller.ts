/**
 * @file cash-gl-mappings.controller.ts
 * @description `/api/v1/cash-gl-mappings` — category → GL counter-account map,
 * plus the queue of movements still waiting for one.
 * @module CashBook
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { CashGlPostingService } from './cash-gl-posting.service';
import { UpsertCashGlMappingDto } from './dto/upsert-cash-gl-mapping.dto';

@ApiTags('Cash GL Mappings')
@ApiBearerAuth()
@Controller({ path: 'cash-gl-mappings', version: '1' })
export class CashGlMappingsController {
  constructor(private readonly postingService: CashGlPostingService) {}

  @Get()
  @Permissions('cash_gl_mapping:read')
  list(@CurrentTenant() tenantId: string) {
    return this.postingService.listMappings(tenantId);
  }

  @Put()
  @Permissions('cash_gl_mapping:update')
  upsert(@CurrentTenant() tenantId: string, @Body() dto: UpsertCashGlMappingDto) {
    return this.postingService.upsertMapping(tenantId, dto);
  }

  /** Movements recorded before their mapping existed. */
  @Get('unposted')
  @Permissions('cash_gl_mapping:read')
  unposted(
    @CurrentTenant() tenantId: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.postingService.listUnposted(tenantId, page || 1, limit || 20);
  }

  /** Posts one of those movements now that the mapping is in place. */
  @Post('repost/:txnId')
  @Permissions('cash_gl_mapping:update')
  repost(@CurrentTenant() tenantId: string, @Param('txnId', ParseUUIDPipe) txnId: string) {
    return this.postingService.repost(tenantId, txnId);
  }
}
