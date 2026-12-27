/**
 * @file partners.controller.ts
 * @description REST surface for dual-role partners: CRUD, the customer +
 * supplier link action, the two-balance debt lookup, the ledger report and the
 * netting entry point.
 *
 * Permissions:
 *  - `partner:*` guards the CRUD verbs;
 *  - on top of that, READING a partner inherits the permissions of the roles
 *    it holds (`customer:read` and/or `supplier:read`) — enforced per row in
 *    {@link PartnersService.assertRoleVisibility}, because `PermissionsGuard`
 *    only supports a static AND list;
 *  - netting needs its OWN `debt_netting:manage`, never a sales/purchase one.
 *
 * @module Partners
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PartnersService, RequestUser } from './partners.service';
import { DebtNettingService } from './debt-netting.service';
import { CreatePartnerDto, UpdatePartnerDto } from './dto/partner.dto';
import { QueryPartnerDto } from './dto/query-partner.dto';
import { LinkPartnerDto } from './dto/link-partner.dto';
import { QueryLedgerEntryDto } from './dto/query-ledger-entry.dto';
import { CreateDebtNettingDto } from './dto/debt-netting.dto';

@ApiTags('Partners')
@ApiBearerAuth()
@Controller({ path: 'partners', version: '1' })
export class PartnersController {
  constructor(
    private readonly partnersService: PartnersService,
    private readonly debtNettingService: DebtNettingService,
  ) {}

  @Post()
  @Permissions('partner:create')
  @ApiOperation({ summary: 'Create a partner (isCustomer / isSupplier are independent)' })
  create(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreatePartnerDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.create(tenantId, dto, user.userId);
  }

  @Get()
  @Permissions('partner:read')
  @ApiOperation({ summary: 'List partners (rows the caller may not see are filtered out)' })
  findAll(
    @CurrentTenant() tenantId: string,
    @Query() query: QueryPartnerDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.findAll(tenantId, query, user);
  }

  @Get(':id')
  @Permissions('partner:read')
  findOne(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.findOne(tenantId, id, user);
  }

  @Patch(':id')
  @Permissions('partner:update')
  @ApiOperation({
    summary: 'Update a partner',
    description:
      'Clearing isCustomer while the receivable balance is unsettled (or isSupplier while ' +
      'the payable balance is) fails with 400 — never silently.',
  })
  update(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePartnerDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.update(tenantId, id, dto, user);
  }

  @Delete(':id')
  @Permissions('partner:delete')
  @ApiOperation({ summary: 'Deactivate a partner (soft delete, requires zero balances)' })
  remove(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.remove(tenantId, id, user);
  }

  @Post(':id/link')
  @Permissions('partner:update', 'customer:update', 'supplier:update')
  @ApiOperation({
    summary: 'Merge an existing customer and/or supplier into this partner',
    description:
      'The one way a separate customer and supplier become a single dual-role partner. ' +
      'Legacy rows keep their ids so no Sales/Purchasing FK changes. Absorbing a partner ' +
      'that already has ledger history is refused with 409 (history is append-only).',
  })
  link(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LinkPartnerDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.link(tenantId, id, dto, user);
  }

  @Get(':id/debt')
  @Permissions('partner:read')
  @ApiOperation({
    summary: 'Debt lookup — TWO separate balances',
    description:
      'Returns receivableBalance and payableBalance recomputed from the ledger. They are ' +
      'never combined into a single net figure; nettableAmount is only the ceiling for a ' +
      'netting request.',
  })
  getDebt(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.getDebtSummary(tenantId, id, user);
  }

  @Get(':id/ledger')
  @Permissions('partner:read')
  @ApiOperation({ summary: 'Debt sub-ledger of one partner (append-only history)' })
  getLedger(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QueryLedgerEntryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.partnersService.getLedgerEntries(tenantId, id, query, user);
  }

  @Post(':id/debt-netting')
  @Permissions('debt_netting:manage')
  @ApiOperation({
    summary: 'Net a receivable against a payable',
    description:
      'Dedicated permission — deliberately NOT shared with sales/purchase permissions. ' +
      'Runs in one transaction holding a SELECT … FOR UPDATE lock on the partner, writes ' +
      'one netting record plus two offsetting ledger entries, and returns the new balances.',
  })
  createNetting(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDebtNettingDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.debtNettingService.create(tenantId, id, dto, user);
  }
}
