import { Module } from '@nestjs/common';
import { CashTransactionsModule } from '../cash-transactions/cash-transactions.module';
import { ReportsController } from './reports.controller';
import { CashReportService } from './services/cash-report.service';
import { SalesReportService } from './services/sales-report.service';
import { OrderReportService } from './services/order-report.service';
import { ItemReportService } from './services/item-report.service';
import { CustomerReportService } from './services/customer-report.service';
import { SupplierReportService } from './services/supplier-report.service';
import { EmployeeReportService } from './services/employee-report.service';
import { FinancialReportService } from './services/financial-report.service';

@Module({
  imports: [CashTransactionsModule],
  controllers: [ReportsController],
  providers: [
    CashReportService,
    SalesReportService,
    OrderReportService,
    ItemReportService,
    CustomerReportService,
    SupplierReportService,
    EmployeeReportService,
    FinancialReportService,
  ],
  exports: [],
})
export class ReportsModule {}