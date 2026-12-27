// src/modules/customers/customers.controller.ts
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CustomersService, CreateCustomerDto, UpdateCustomerDto } from './customers.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';

@ApiTags('Customers')
@ApiBearerAuth()
@Controller({ path: 'customers', version: '1' })
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post() @Permissions('customer:create') @ApiOperation({ summary: 'Create customer' })
  create(@CurrentTenant() tenantId: string, @Body() dto: CreateCustomerDto) {
    return this.customersService.create(tenantId, dto);
  }

  @Get()
  @Permissions('customer:read')
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'search', required: false })
  findAll(
    @CurrentTenant() tenantId: string,
    @Query('page') page = 1, @Query('limit') limit = 20, @Query('search') search?: string,
  ) {
    return this.customersService.findAll(tenantId, +page, +limit, search);
  }

  @Get(':id') @Permissions('customer:read')
  findOne(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.customersService.findOne(tenantId, id);
  }

  @Patch(':id') @Permissions('customer:update')
  update(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCustomerDto) {
    return this.customersService.update(tenantId, id, dto);
  }

  @Delete(':id') @Permissions('customer:delete')
  remove(@CurrentTenant() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.customersService.remove(tenantId, id);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
import { Module } from '@nestjs/common';

@Module({
  providers: [CustomersService],
  controllers: [CustomersController],
  exports: [CustomersService],
})
export class CustomersModule {}
