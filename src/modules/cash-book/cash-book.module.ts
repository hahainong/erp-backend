/**
 * @file cash-book.module.ts
 * @description Sổ quỹ foundations: funds (quỹ), branches, GL mapping, period
 * lock and document numbering.
 *
 * Everything here is dimension and policy — no module in this file writes a cash
 * movement. `CashTransactionsModule` imports these services and composes them
 * into phiếu thu / phiếu chi / chuyển quỹ.
 *
 * @module CashBook
 */
import { Module } from '@nestjs/common';
import { AccountingPeriodsController } from './accounting-periods.controller';
import { AccountingPeriodsService } from './accounting-periods.service';
import { BranchesController } from './branches.controller';
import { BranchesService } from './branches.service';
import { CashAccountsController } from './cash-accounts.controller';
import { CashAccountsService } from './cash-accounts.service';
import { CashGlMappingsController } from './cash-gl-mappings.controller';
import { CashGlPostingService } from './cash-gl-posting.service';
import { DocumentCounterService } from './document-counter.service';

@Module({
  providers: [
    BranchesService,
    CashAccountsService,
    AccountingPeriodsService,
    CashGlPostingService,
    DocumentCounterService,
  ],
  controllers: [
    BranchesController,
    CashAccountsController,
    AccountingPeriodsController,
    CashGlMappingsController,
  ],
  exports: [
    BranchesService,
    CashAccountsService,
    AccountingPeriodsService,
    CashGlPostingService,
    DocumentCounterService,
  ],
})
export class CashBookModule {}
