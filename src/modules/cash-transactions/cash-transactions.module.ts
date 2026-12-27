/**
 * @file cash-transactions.module.ts
 * @description Sổ quỹ documents. Imports {@link CashBookModule} for the funds,
 * numbering, period lock and GL posting they are composed from, and
 * {@link PartnersModule} for the debt effect a settlement carries.
 * @module CashTransactions
 */
import { Module } from '@nestjs/common';
import { CashBookModule } from '../cash-book/cash-book.module';
import { PartnersModule } from '../partners/partners.module';
import { CashTransactionsController } from './cash-transactions.controller';
import { CashTransactionsService } from './cash-transactions.service';

@Module({
  imports: [PartnersModule, CashBookModule],
  providers: [CashTransactionsService],
  controllers: [CashTransactionsController],
  exports: [CashTransactionsService],
})
export class CashTransactionsModule {}
