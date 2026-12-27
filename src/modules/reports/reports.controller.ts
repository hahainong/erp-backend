import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { CashReportService } from './services/cash-report.service';
import { SalesReportService } from './services/sales-report.service';
import { OrderReportService } from './services/order-report.service';
import { ItemReportService } from './services/item-report.service';
import { CustomerReportService } from './services/customer-report.service';
import { SupplierReportService } from './services/supplier-report.service';
import { EmployeeReportService } from './services/employee-report.service';
import { FinancialReportService } from './services/financial-report.service';

@ApiTags('Reports')
@ApiBearerAuth()
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(
    private readonly cashReportService: CashReportService,
    private readonly salesReportService: SalesReportService,
    private readonly orderReportService: OrderReportService,
    private readonly itemReportService: ItemReportService,
    private readonly customerReportService: CustomerReportService,
    private readonly supplierReportService: SupplierReportService,
    private readonly employeeReportService: EmployeeReportService,
    private readonly financialReportService: FinancialReportService,
  ) {}

  // ── Cash Reports ──────────────────────────────────────────
  @Get('cash-ledger')
  @Permissions('cash_ledger:read')
  @ApiQuery({ name: 'dateFrom', required: true })
  @ApiQuery({ name: 'dateTo', required: true })
  getCashLedger(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.cashReportService.getCashLedger(t, new Date(dateFrom), new Date(dateTo));
  }

  @Get('bank-ledger')
  @Permissions('cash_ledger:read')
  @ApiQuery({ name: 'dateFrom', required: true })
  @ApiQuery({ name: 'dateTo', required: true })
  getBankLedger(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.cashReportService.getBankLedger(t, new Date(dateFrom), new Date(dateTo));
  }

  // ── End of Day ────────────────────────────────────────────
  @Get('end-of-day')
  @Permissions('report:read')
  @ApiQuery({ name: 'date', required: true })
  getEndOfDay(@CurrentTenant() t: string, @Query('date') date: string) {
    return this.salesReportService.getEndOfDay(t, date);
  }

  // ── Sales Reports ─────────────────────────────────────────
  @Get('sales/by-period')
  @Permissions('sales_report:read')
  getSalesByPeriod(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('period') period?: string,
  ) {
    return this.salesReportService.getSalesByPeriod(t, new Date(dateFrom), new Date(dateTo), period);
  }

  @Get('sales/profit')
  @Permissions('sales_report:read')
  getSalesProfit(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.salesReportService.getSalesProfit(t, new Date(dateFrom), new Date(dateTo));
  }

  @Get('sales/by-employee')
  @Permissions('sales_report:read')
  getSalesByEmployee(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('employeeId') employeeId?: string,
  ) {
    return this.salesReportService.getSalesByEmployee(t, new Date(dateFrom), new Date(dateTo), employeeId);
  }

  // ── Order Reports ─────────────────────────────────────────
  @Get('orders')
  @Permissions('order_report:read')
  getOrders(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('status') status?: string,
    @Query('customerId') customerId?: string,
    @Query('employeeId') employeeId?: string,
  ) {
    return this.orderReportService.getOrders(t, new Date(dateFrom), new Date(dateTo), status, customerId, employeeId);
  }

  // ── Item Reports ──────────────────────────────────────────
  @Get('items/sales')
  @Permissions('item_report:read')
  getItemSales(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('categoryId') categoryId?: string,
  ) {
    return this.itemReportService.getItemSales(t, new Date(dateFrom), new Date(dateTo), categoryId);
  }

  @Get('items/profit')
  @Permissions('item_report:read')
  getItemProfit(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('categoryId') categoryId?: string,
  ) {
    return this.itemReportService.getItemProfit(t, new Date(dateFrom), new Date(dateTo), categoryId);
  }

  @Get('items/stock-movement')
  @Permissions('item_report:read')
  getStockMovement(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('itemId') itemId?: string,
  ) {
    return this.itemReportService.getStockMovement(t, new Date(dateFrom), new Date(dateTo), warehouseId, itemId);
  }

  @Get('items/stock-movement-detail')
  @Permissions('item_report:read')
  getStockMovementDetail(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('itemId') itemId: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    return this.itemReportService.getStockMovementDetail(t, new Date(dateFrom), new Date(dateTo), itemId, warehouseId);
  }

  // ── Customer Reports ──────────────────────────────────────
  @Get('customers/sales')
  @Permissions('customer_report:read')
  getCustomerSales(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('customerId') customerId?: string,
  ) {
    return this.customerReportService.getCustomerSales(t, new Date(dateFrom), new Date(dateTo), customerId);
  }

  @Get('customers/debt')
  @Permissions('customer_report:read')
  getCustomerDebt(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('customerId') customerId?: string,
  ) {
    return this.customerReportService.getCustomerDebt(t, new Date(dateFrom), new Date(dateTo), customerId);
  }

  // ── Supplier Reports ──────────────────────────────────────
  @Get('suppliers/purchases')
  @Permissions('supplier_report:read')
  getSupplierPurchases(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('supplierId') supplierId?: string,
  ) {
    return this.supplierReportService.getSupplierPurchases(t, new Date(dateFrom), new Date(dateTo), supplierId);
  }

  @Get('suppliers/debt')
  @Permissions('supplier_report:read')
  getSupplierDebt(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.supplierReportService.getSupplierDebt(t, new Date(dateFrom), new Date(dateTo));
  }

  // ── Employee Reports ──────────────────────────────────────
  @Get('employees/sales')
  @Permissions('employee_report:read')
  getEmployeeSales(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('employeeId') employeeId?: string,
  ) {
    return this.employeeReportService.getEmployeeSales(t, new Date(dateFrom), new Date(dateTo), employeeId);
  }

  @Get('employees/commission')
  @Permissions('employee_report:read')
  getEmployeeCommission(
    @CurrentTenant() t: string,
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('employeeId') employeeId?: string,
  ) {
    return this.employeeReportService.getEmployeeCommission(t, new Date(dateFrom), new Date(dateTo), employeeId);
  }

  // ── Financial Reports ─────────────────────────────────────
  @Get('financial/pnl')
  @Permissions('financial_report:read')
  getPnl(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.financialReportService.getPnl(t, new Date(dateFrom), new Date(dateTo));
  }

  @Get('financial/cashflow')
  @Permissions('financial_report:read')
  getCashflow(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.financialReportService.getCashflow(t, new Date(dateFrom), new Date(dateTo));
  }

  @Get('financial/balance-sheet')
  @Permissions('financial_report:read')
  @ApiQuery({ name: 'asOfDate', required: true })
  getBalanceSheet(@CurrentTenant() t: string, @Query('asOfDate') asOfDate: string) {
    return this.financialReportService.getBalanceSheet(t, new Date(asOfDate));
  }

  @Get('financial/ledger')
  @Permissions('financial_report:read')
  getLedger(@CurrentTenant() t: string, @Query('dateFrom') dateFrom: string, @Query('dateTo') dateTo: string) {
    return this.financialReportService.getLedger(t, new Date(dateFrom), new Date(dateTo));
  }
}