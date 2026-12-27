/**
 * @file debt-netting.controller.ts
 * @description Netting reports, detail and cancellation.
 *
 * Creating a netting lives on `POST /api/v1/partners/:id/debt-netting`
 * (see {@link PartnersController}) so the URL states which partner it belongs
 * to; everything that is not scoped to one partner lives here.
 *
 * @module Partners
 */
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { DebtNettingService } from './debt-netting.service';
import { PartnerLedgerService } from './partner-ledger.service';
import { QueryDebtNettingDto } from './dto/debt-netting.dto';
import { QueryLedgerEntryDto } from './dto/query-ledger-entry.dto';
import { RequestUser } from './partners.service';

@ApiTags('Debt Netting')
@ApiBearerAuth()
@Controller({ path: 'debt-netting', version: '1' })
export class DebtNettingController {
  constructor(
    private readonly debtNettingService: DebtNettingService,
    private readonly ledgerService: PartnerLedgerService,
  ) {}

  @Get()
  @Permissions('debt_netting:read')
  @ApiOperation({ summary: 'Netting records by partner / date range / performer' })
  findAll(
    @CurrentTenant() tenantId: string,
    @Query() query: QueryDebtNettingDto,
  ) {
    return this.debtNettingService.findAll(tenantId, query);
  }

  @Get('ledger')
  @Permissions('debt_netting:read')
  @ApiOperation({
    summary: 'Cross-partner debt sub-ledger report',
    description: 'Filter by partnerId, direction, sourceType and date range.',
  })
  findLedgerEntries(
    @CurrentTenant() tenantId: string,
    @Query() query: QueryLedgerEntryDto,
  ) {
    return this.ledgerService.findEntries(tenantId, query);
  }

  @Get(':id')
  @Permissions('debt_netting:read')
  @ApiOperation({ summary: 'One netting record with the ledger entries it produced' })
  findOne(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.debtNettingService.findOne(tenantId, id);
  }

  @Post(':id/cancel')
  @Permissions('debt_netting:manage')
  @ApiOperation({
    summary: 'Cancel a netting',
    description:
      'Never deletes: sets status = CANCELLED and posts two reversing ledger entries ' +
      'noted "Đảo ngược cấn trừ #<id>", restoring both balances exactly.',
  })
  cancel(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.debtNettingService.cancel(tenantId, id, user);
  }
}
