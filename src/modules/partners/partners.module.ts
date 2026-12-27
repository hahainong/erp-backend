/**
 * @file partners.module.ts
 * @description Dual-role partner domain: master data, the append-only debt
 * sub-ledger and controlled debt netting.
 *
 * {@link PartnerLedgerService} is exported so Sales, Purchasing and Cash can
 * post debt inside their own transactions — there is no public "create ledger
 * entry" endpoint by design.
 *
 * @module Partners
 */
import { Module } from '@nestjs/common';
import { PartnersService } from './partners.service';
import { PartnerLedgerService } from './partner-ledger.service';
import { DebtNettingService } from './debt-netting.service';
import { PartnersController } from './partners.controller';
import { DebtNettingController } from './debt-netting.controller';

@Module({
  providers: [PartnersService, PartnerLedgerService, DebtNettingService],
  controllers: [PartnersController, DebtNettingController],
  exports: [PartnersService, PartnerLedgerService, DebtNettingService],
})
export class PartnersModule {}
