/**
 * @file branches.controller.ts
 * @description `/api/v1/branches` — chi nhánh registry.
 * @module CashBook
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { BranchesService } from './branches.service';
import { CreateBranchDto } from './dto/create-branch.dto';
import { UpdateBranchDto } from './dto/update-branch.dto';
import { QueryBranchDto } from './dto/query-branch.dto';

@ApiTags('Branches')
@ApiBearerAuth()
@Controller({ path: 'branches', version: '1' })
export class BranchesController {
  constructor(private readonly branchesService: BranchesService) {}

  @Post()
  @Permissions('branch:create')
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateBranchDto) {
    return this.branchesService.create(tenantId, dto);
  }

  @Get()
  @Permissions('branch:read')
  findAll(@CurrentTenant() tenantId: string, @Query() query: QueryBranchDto) {
    return this.branchesService.findAll(tenantId, query);
  }

  @Get(':id')
  @Permissions('branch:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.branchesService.findOne(tenantId, id);
  }

  @Patch(':id')
  @Permissions('branch:update')
  update(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBranchDto,
  ) {
    return this.branchesService.update(tenantId, id, dto);
  }

  @Post(':id/deactivate')
  @Permissions('branch:delete')
  deactivate(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.branchesService.deactivate(tenantId, id);
  }
}
