// src/modules/roles/roles.controller.ts
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RolesService, CreateRoleDto, UpdateRoleDto } from './roles.service';
import { Permissions } from '../../common/decorators/permissions.decorator';

@ApiTags('Roles')
@ApiBearerAuth()
@Controller({ path: 'roles', version: '1' })
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Post() @Permissions('role:create') @ApiOperation({ summary: 'Create role' })
  create(@Body() dto: CreateRoleDto) { return this.rolesService.create(dto); }

  @Get() @Permissions('role:read') @ApiOperation({ summary: 'List all roles' })
  findAll() { return this.rolesService.findAll(); }

  @Get(':id') @Permissions('role:read') @ApiOperation({ summary: 'Get role by ID' })
  findOne(@Param('id', ParseUUIDPipe) id: string) { return this.rolesService.findOne(id); }

  @Patch(':id') @Permissions('role:update') @ApiOperation({ summary: 'Update role' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto) {
    return this.rolesService.update(id, dto);
  }

  @Delete(':id') @Permissions('role:delete') @ApiOperation({ summary: 'Delete role' })
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.rolesService.remove(id); }
}

// ─────────────────────────────────────────────────────────────────────────────
// src/modules/roles/roles.module.ts
import { Module } from '@nestjs/common';

@Module({
  providers: [RolesService],
  controllers: [RolesController],
  exports: [RolesService],
})
export class RolesModule {}
