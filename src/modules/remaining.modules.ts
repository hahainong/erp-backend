// ══════════════════════════════════════════════════════════════
// SALES INVOICES MODULE
// ══════════════════════════════════════════════════════════════
import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsUUID, IsDateString, IsArray, ValidateNested,
  IsNumber, Min, IsOptional, IsEnum,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PrismaService } from '../database/prisma.service';
import { CashTransactionsService } from './cash-transactions/cash-transactions.service';
import { PartnerLedgerService } from './partners/partner-ledger.service';
import {
  SalesInvoiceStatus, PurchaseInvoiceStatus,
  SerialNumberStatus, LedgerDirection, LedgerSourceType,
} from '@prisma/client';

// ── Sales Invoice DTOs ────────────────────────────────────────
export class SalesInvoiceLineDto {
  @ApiProperty() @IsUUID() itemId!: string;
  @ApiProperty() @IsNumber() @Min(0.0001) quantity!: number;
  @ApiProperty() @IsNumber() @Min(0) unitPrice!: number;
}
export class CreateSalesInvoiceDto {
  @ApiProperty() @IsUUID() customerId!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() soId?: string;
  @ApiProperty() @IsDateString() invoiceDate!: string;
  @ApiProperty({ type: [SalesInvoiceLineDto] })
  @IsArray() @ValidateNested({ each: true }) @Type(() => SalesInvoiceLineDto)
  lines!: SalesInvoiceLineDto[];
}

// ── Sales Invoice Service ─────────────────────────────────────
@Injectable()
export class SalesInvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cashTransactionsService: CashTransactionsService,
    private readonly partnerLedger: PartnerLedgerService,
  ) {}

  /**
   * Creates the invoice AND its receivable debt entry in ONE transaction:
   * if either fails, neither exists (the ledger can never drift from Sales).
   *
   * @param createdBy user id; defaults to `'system'` for machine callers.
   */
  async create(tenantId: string, dto: CreateSalesInvoiceDto, createdBy = 'system') {
    const customer = await this.prisma.customer.findFirst({ where: { id: dto.customerId, tenantId, isActive: true } });
    if (!customer) throw new NotFoundException('Customer not found');

    const totalAmount = dto.lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);

    return this.prisma.runInTransaction(async (tx) => {
      const invoice = await tx.salesInvoice.create({
        data: {
          tenantId, customerId: dto.customerId, soId: dto.soId,
          invoiceDate: new Date(dto.invoiceDate),
          totalAmount,
          status: SalesInvoiceStatus.UNPAID,
          lines: { create: dto.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice })) },
        },
        include: {
          customer: { select: { id: true, name: true } },
          lines: { include: { item: { select: { id: true, name: true } } } },
        },
      });

      // Debt sub-ledger: selling on credit INCREASES what the partner owes us.
      const partnerId = await this.partnerLedger.resolvePartnerIdForCustomer(tx, tenantId, dto.customerId);
      await this.partnerLedger.postEntry(tx, {
        tenantId,
        partnerId,
        direction: LedgerDirection.RECEIVABLE,
        sourceType: LedgerSourceType.SALES_INVOICE,
        sourceId: invoice.id,
        amount: invoice.totalAmount,
        note: `Hoá đơn bán hàng ${invoice.id}`,
        createdBy,
      });

      return invoice;
    });
  }

  async findAll(tenantId: string, page = 1, limit = 20, status?: SalesInvoiceStatus) {
    const skip = (page - 1) * limit;
    const where: any = { tenantId };
    if (status) where.status = status;
    const [data, total] = await Promise.all([
      this.prisma.salesInvoice.findMany({
        where, skip, take: limit, orderBy: { invoiceDate: 'desc' },
        include: { customer: { select: { id: true, name: true } } },
      }),
      this.prisma.salesInvoice.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const inv = await this.prisma.salesInvoice.findFirst({
      where: { id, tenantId },
      include: {
        customer: true, salesOrder: { select: { id: true } },
        lines: { include: { item: { select: { id: true, name: true } } } },
      },
    });
    if (!inv) throw new NotFoundException('Sales invoice not found');
    return inv;
  }

  async updateStatus(tenantId: string, id: string, status: SalesInvoiceStatus) {
    const inv = await this.findOne(tenantId, id);
    const valid: Record<string, SalesInvoiceStatus[]> = {
      UNPAID: [SalesInvoiceStatus.PARTIALLY_PAID, SalesInvoiceStatus.PAID, SalesInvoiceStatus.CANCELLED],
      PARTIALLY_PAID: [SalesInvoiceStatus.PAID, SalesInvoiceStatus.CANCELLED],
      PAID: [], CANCELLED: [],
    };
    if (!valid[inv.status]?.includes(status)) throw new BadRequestException(`Cannot transition from ${inv.status} to ${status}`);
    return this.prisma.salesInvoice.update({ where: { id }, data: { status } });
  }
}

// ══════════════════════════════════════════════════════════════
// PURCHASE INVOICES MODULE (mirrors Sales Invoices)
// ══════════════════════════════════════════════════════════════
export class PurchaseInvoiceLineDto {
  @ApiProperty() @IsUUID() itemId!: string;
  @ApiProperty() @IsNumber() @Min(0.0001) quantity!: number;
  @ApiProperty() @IsNumber() @Min(0) unitPrice!: number;
}
export class CreatePurchaseInvoiceDto {
  @ApiProperty() @IsUUID() supplierId!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() poId?: string;
  @ApiProperty() @IsDateString() invoiceDate!: string;
  @ApiProperty({ type: [PurchaseInvoiceLineDto] })
  @IsArray() @ValidateNested({ each: true }) @Type(() => PurchaseInvoiceLineDto)
  lines!: PurchaseInvoiceLineDto[];
}

@Injectable()
export class PurchaseInvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partnerLedger: PartnerLedgerService,
  ) {}

  /** Mirrors {@link SalesInvoicesService.create}, on the PAYABLE side. */
  async create(tenantId: string, dto: CreatePurchaseInvoiceDto, createdBy = 'system') {
    const supplier = await this.prisma.supplier.findFirst({ where: { id: dto.supplierId, tenantId, isActive: true } });
    if (!supplier) throw new NotFoundException('Supplier not found');
    const totalAmount = dto.lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);

    return this.prisma.runInTransaction(async (tx) => {
      const invoice = await tx.purchaseInvoice.create({
        data: {
          tenantId, supplierId: dto.supplierId, poId: dto.poId,
          invoiceDate: new Date(dto.invoiceDate),
          totalAmount, status: PurchaseInvoiceStatus.UNPAID,
          lines: { create: dto.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice })) },
        },
        include: { supplier: { select: { id: true, name: true } }, lines: true },
      });

      // Debt sub-ledger: buying on credit INCREASES what we owe the partner.
      const partnerId = await this.partnerLedger.resolvePartnerIdForSupplier(tx, tenantId, dto.supplierId);
      await this.partnerLedger.postEntry(tx, {
        tenantId,
        partnerId,
        direction: LedgerDirection.PAYABLE,
        sourceType: LedgerSourceType.PURCHASE_INVOICE,
        sourceId: invoice.id,
        amount: invoice.totalAmount,
        note: `Hoá đơn mua hàng ${invoice.id}`,
        createdBy,
      });

      return invoice;
    });
  }

  async findAll(tenantId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { tenantId };
    const [data, total] = await Promise.all([
      this.prisma.purchaseInvoice.findMany({ where, skip, take: limit, orderBy: { invoiceDate: 'desc' }, include: { supplier: { select: { id: true, name: true } } } }),
      this.prisma.purchaseInvoice.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const inv = await this.prisma.purchaseInvoice.findFirst({
      where: { id, tenantId },
      include: { supplier: true, lines: { include: { item: { select: { id: true, name: true } } } } },
    });
    if (!inv) throw new NotFoundException('Purchase invoice not found');
    return inv;
  }
}

// ══════════════════════════════════════════════════════════════
// SERIAL NUMBERS MODULE
// ══════════════════════════════════════════════════════════════
export class CreateSerialNumberDto {
  @ApiProperty() @IsUUID() itemId!: string;
  @ApiProperty() serialCode!: string;
}
export class UpdateSerialStatusDto {
  @ApiProperty({ enum: SerialNumberStatus }) @IsEnum(SerialNumberStatus) status!: SerialNumberStatus;
}

@Injectable()
export class SerialNumbersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateSerialNumberDto) {
    const item = await this.prisma.item.findFirst({ where: { id: dto.itemId, tenantId } });
    if (!item) throw new NotFoundException('Item not found');
    return this.prisma.serialNumber.create({ data: { tenantId, itemId: dto.itemId, serialCode: dto.serialCode } });
  }

  findAll(tenantId: string, itemId?: string, status?: SerialNumberStatus) {
    const where: any = { tenantId };
    if (itemId) where.itemId = itemId;
    if (status) where.status = status;
    return this.prisma.serialNumber.findMany({ where, include: { item: { select: { id: true, name: true } } } });
  }

  async updateStatus(tenantId: string, id: string, status: SerialNumberStatus) {
    const sn = await this.prisma.serialNumber.findFirst({ where: { id, tenantId } });
    if (!sn) throw new NotFoundException('Serial number not found');
    return this.prisma.serialNumber.update({ where: { id }, data: { status } });
  }
}

// ══════════════════════════════════════════════════════════════
// JOURNAL ENTRIES MODULE
// ══════════════════════════════════════════════════════════════
export class JournalLineDto {
  @ApiProperty() @IsUUID() accountId!: string;
  @ApiProperty() @IsNumber() @Min(0) debit!: number;
  @ApiProperty() @IsNumber() @Min(0) credit!: number;
}
export class CreateJournalEntryDto {
  @ApiProperty() @IsDateString() entryDate!: string;
  @ApiPropertyOptional() @IsOptional() description?: string;
  @ApiProperty({ type: [JournalLineDto] })
  @IsArray() @ValidateNested({ each: true }) @Type(() => JournalLineDto)
  lines!: JournalLineDto[];
}

@Injectable()
export class JournalEntriesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateJournalEntryDto) {
    // Validate double-entry: total debits must equal total credits
    const totalDebit = dto.lines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = dto.lines.reduce((s, l) => s + l.credit, 0);
    if (Math.abs(totalDebit - totalCredit) > 0.001) {
      throw new BadRequestException(`Journal entry is not balanced: debits (${totalDebit}) ≠ credits (${totalCredit})`);
    }

    return this.prisma.journalEntry.create({
      data: {
        tenantId, entryDate: new Date(dto.entryDate), description: dto.description,
        lines: { create: dto.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit })) },
      },
      include: { lines: { include: { account: { select: { id: true, code: true, name: true } } } } },
    });
  }

  async findAll(tenantId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { tenantId };
    const [data, total] = await Promise.all([
      this.prisma.journalEntry.findMany({ where, skip, take: limit, orderBy: { entryDate: 'desc' }, include: { _count: { select: { lines: true } } } }),
      this.prisma.journalEntry.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const je = await this.prisma.journalEntry.findFirst({
      where: { id, tenantId },
      include: { lines: { include: { account: true } } },
    });
    if (!je) throw new NotFoundException('Journal entry not found');
    return je;
  }
}

// ── Controllers ───────────────────────────────────────────────
import {
  Body, Controller, Get, Param, ParseUUIDPipe,
  Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';

@ApiTags('Sales Invoices') @ApiBearerAuth()
@Controller({ path: 'sales-invoices', version: '1' })
export class SalesInvoicesController {
  constructor(private readonly salesInvoicesService: SalesInvoicesService) {}
  @Post() @Permissions('sales_invoice:create') create(@CurrentTenant() t: string, @Body() dto: CreateSalesInvoiceDto, @CurrentUser() user: any) { return this.salesInvoicesService.create(t, dto, user?.userId); }
  @Get() @Permissions('sales_invoice:read') @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false }) @ApiQuery({ name: 'status', required: false, enum: SalesInvoiceStatus })
  findAll(@CurrentTenant() t: string, @Query('page') page = 1, @Query('limit') limit = 20, @Query('status') status?: SalesInvoiceStatus) { return this.salesInvoicesService.findAll(t, +page, +limit, status); }
  @Get(':id') @Permissions('sales_invoice:read') findOne(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.salesInvoicesService.findOne(t, id); }
  @Patch(':id/status') @Permissions('sales_invoice:update') updateStatus(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body('status') status: SalesInvoiceStatus) { return this.salesInvoicesService.updateStatus(t, id, status); }
}

@ApiTags('Purchase Invoices') @ApiBearerAuth()
@Controller({ path: 'purchase-invoices', version: '1' })
export class PurchaseInvoicesController {
  constructor(private readonly purchaseInvoicesService: PurchaseInvoicesService) {}
  @Post() @Permissions('purchase_invoice:create') create(@CurrentTenant() t: string, @Body() dto: CreatePurchaseInvoiceDto, @CurrentUser() user: any) { return this.purchaseInvoicesService.create(t, dto, user?.userId); }
  @Get() @Permissions('purchase_invoice:read') findAll(@CurrentTenant() t: string, @Query('page') page = 1, @Query('limit') limit = 20) { return this.purchaseInvoicesService.findAll(t, +page, +limit); }
  @Get(':id') @Permissions('purchase_invoice:read') findOne(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.purchaseInvoicesService.findOne(t, id); }
}

@ApiTags('Serial Numbers') @ApiBearerAuth()
@Controller({ path: 'serial-numbers', version: '1' })
export class SerialNumbersController {
  constructor(private readonly serialNumbersService: SerialNumbersService) {}
  @Post() @Permissions('serial_number:create') create(@CurrentTenant() t: string, @Body() dto: CreateSerialNumberDto) { return this.serialNumbersService.create(t, dto); }
  @Get() @Permissions('serial_number:read') @ApiQuery({ name: 'itemId', required: false }) @ApiQuery({ name: 'status', required: false, enum: SerialNumberStatus })
  findAll(@CurrentTenant() t: string, @Query('itemId') itemId?: string, @Query('status') status?: SerialNumberStatus) { return this.serialNumbersService.findAll(t, itemId, status); }
  @Patch(':id/status') @Permissions('serial_number:update') updateStatus(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSerialStatusDto) { return this.serialNumbersService.updateStatus(t, id, dto.status); }
}

@ApiTags('Journal Entries') @ApiBearerAuth()
@Controller({ path: 'journal-entries', version: '1' })
export class JournalEntriesController {
  constructor(private readonly journalEntriesService: JournalEntriesService) {}
  @Post() @Permissions('journal_entry:create') create(@CurrentTenant() t: string, @Body() dto: CreateJournalEntryDto) { return this.journalEntriesService.create(t, dto); }
  @Get() @Permissions('journal_entry:read') findAll(@CurrentTenant() t: string, @Query('page') page = 1, @Query('limit') limit = 20) { return this.journalEntriesService.findAll(t, +page, +limit); }
  @Get(':id') @Permissions('journal_entry:read') findOne(@CurrentTenant() t: string, @Param('id', ParseUUIDPipe) id: string) { return this.journalEntriesService.findOne(t, id); }
}

// ── NestJS Modules ────────────────────────────────────────────
import { Module, forwardRef } from '@nestjs/common';
import { CashTransactionsModule } from './cash-transactions/cash-transactions.module';
import { PartnersModule } from './partners/partners.module';

@Module({ imports: [forwardRef(() => CashTransactionsModule), PartnersModule], providers: [SalesInvoicesService], controllers: [SalesInvoicesController], exports: [SalesInvoicesService] })
export class SalesInvoicesModule {}

@Module({ imports: [forwardRef(() => CashTransactionsModule), PartnersModule], providers: [PurchaseInvoicesService], controllers: [PurchaseInvoicesController], exports: [PurchaseInvoicesService] })
export class PurchaseInvoicesModule {}

@Module({ providers: [SerialNumbersService], controllers: [SerialNumbersController], exports: [SerialNumbersService] })
export class SerialNumbersModule {}

@Module({ providers: [JournalEntriesService], controllers: [JournalEntriesController], exports: [JournalEntriesService] })
export class JournalEntriesModule {}
