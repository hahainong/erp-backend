/**
 * @file cash-transactions.service.ts
 * @description Sổ quỹ movements: phiếu thu, phiếu chi, chuyển quỹ, huỷ phiếu.
 *
 * Every row is one movement of money through exactly one quỹ, and four rules
 * hold for all of them:
 *
 *  1. **Append-only.** Nothing is edited or deleted. A mistake is voided, which
 *     books an opposite row linked back by `reversalOfId`, so the pair nets to
 *     zero. Balance math therefore NEVER filters `cancelled` — dropping the
 *     original while keeping its reversal is what made the old `cancel()` swing
 *     a 100 receipt to −100 instead of to 0.
 *  2. **Money is Decimal.** No `Number(amount)` arithmetic anywhere; every total
 *     is either a Decimal reduction or an indexed aggregate.
 *  3. **Serialised per fund.** `seq` and `balanceAfter` are handed out under the
 *     fund's `FOR UPDATE` lock, so two concurrent phiếu cannot read the same
 *     running total, and codes come from `document_counters` rather than from
 *     `MAX(code) + 1`.
 *  4. **Closed periods are frozen.** Every write asserts its document date is
 *     not inside a period that has been chốt sổ.
 *
 * @module CashTransactions
 */
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CashAccountKind,
  CashCategory,
  CashTxnType,
  LedgerDirection,
  LedgerSourceType,
  PaymentMethod,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AccountingPeriodsService } from '../cash-book/accounting-periods.service';
import { CashAccountsService } from '../cash-book/cash-accounts.service';
import { CashGlPostingService } from '../cash-book/cash-gl-posting.service';
import { DocumentCounterService } from '../cash-book/document-counter.service';
import { netOfGroups, TxClient, ZERO } from '../cash-book/cash-book.util';
import { CreateCashTransferDto } from '../cash-book/dto/create-cash-transfer.dto';
import { VoidCashTransactionDto } from '../cash-book/dto/void-cash-transaction.dto';
import { PartnerLedgerService } from '../partners/partner-ledger.service';
import { CreateCashTransactionDto } from './dto/create-cash-transaction.dto';
import { QueryCashTransactionDto } from './dto/query-cash-transaction.dto';

/**
 * Cash categories that SETTLE partner debt. Anything else (salary, rent,
 * loans, capital, transfers…) moves cash without touching a debt balance, even
 * when a partner is tagged on the transaction.
 *
 * The sign follows the transaction TYPE, not the category, so the reversal a
 * void creates automatically undoes the debt effect:
 *  - collecting from a customer (RECEIPT)  → receivable decreases
 *  - refunding a customer      (PAYMENT)   → receivable increases again
 *  - paying a supplier         (PAYMENT)   → payable decreases
 *  - a supplier refunding us   (RECEIPT)   → payable increases again
 */
const CUSTOMER_DEBT_CATEGORIES: CashCategory[] = [
  CashCategory.SALES_RECEIPT,
  CashCategory.CUSTOMER_REFUND_IN,
  CashCategory.CUSTOMER_REFUND_OUT,
];
const SUPPLIER_DEBT_CATEGORIES: CashCategory[] = [
  CashCategory.PURCHASE_PAYMENT,
  CashCategory.SUPPLIER_REFUND_IN,
];

/**
 * The one direction each loại thu chi may be recorded in. A refund out of the
 * till is `CUSTOMER_REFUND_OUT`, never a negative `SALES_RECEIPT`, which is what
 * keeps `byCategory` reporting readable and the GL mapping unambiguous.
 *
 * Voids deliberately break this rule — a reversal keeps the category and flips
 * the type — which is why the check lives in {@link CashTransactionsService.create}
 * and not in the writer.
 */
const CATEGORY_DIRECTION: Record<CashCategory, CashTxnType> = {
  [CashCategory.SALES_RECEIPT]: CashTxnType.RECEIPT,
  [CashCategory.CUSTOMER_REFUND_IN]: CashTxnType.RECEIPT,
  [CashCategory.SUPPLIER_REFUND_IN]: CashTxnType.RECEIPT,
  [CashCategory.LOAN_IN]: CashTxnType.RECEIPT,
  [CashCategory.CAPITAL_IN]: CashTxnType.RECEIPT,
  [CashCategory.OTHER_RECEIPT]: CashTxnType.RECEIPT,
  [CashCategory.TRANSFER_IN]: CashTxnType.RECEIPT,
  [CashCategory.PURCHASE_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.SALARY_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.RENT_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.UTILITY_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.TRANSPORT_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.MARKETING_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.CUSTOMER_REFUND_OUT]: CashTxnType.PAYMENT,
  [CashCategory.LOAN_REPAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.OTHER_PAYMENT]: CashTxnType.PAYMENT,
  [CashCategory.TRANSFER_OUT]: CashTxnType.PAYMENT,
};

/**
 * What {@link CashTransactionsService.create} accepts. Identical to the HTTP DTO
 * except that `amount` may also be a Decimal or a string, so internal callers
 * (invoice settlement, POS) pass exact money instead of going through a float.
 */
export type CashMovementInput = Omit<CreateCashTransactionDto, 'amount'> & {
  amount: number | string | Prisma.Decimal;
};

/** Scalar fields of a movement that the debt and GL posters need. */
export interface MovementRow {
  id: string;
  code: string;
  type: CashTxnType;
  category: CashCategory;
  amount: Prisma.Decimal;
  txnDate: Date;
  note: string | null;
  cashAccountId: string;
  customerId: string | null;
  supplierId: string | null;
  transferGroupId: string | null;
}

@Injectable()
export class CashTransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partnerLedger: PartnerLedgerService,
    private readonly cashAccounts: CashAccountsService,
    private readonly counters: DocumentCounterService,
    private readonly periods: AccountingPeriodsService,
    private readonly glPosting: CashGlPostingService,
  ) {}

  /** `PT` for phiếu thu, `PC` for phiếu chi. */
  private prefixFor(type: CashTxnType): string {
    return type === CashTxnType.RECEIPT ? 'PT' : 'PC';
  }

  /** Rejects a document a human should not be able to enter by hand. */
  private assertRecordable(dto: { type: CashTxnType; category: CashCategory }): void {
    if (
      dto.category === CashCategory.TRANSFER_IN ||
      dto.category === CashCategory.TRANSFER_OUT
    ) {
      throw new BadRequestException(
        'Use POST /cash-transactions/transfers for a chuyển quỹ: both legs must be ' +
          'written together so total cash stays unchanged.',
      );
    }
    if (CATEGORY_DIRECTION[dto.category] !== dto.type) {
      throw new BadRequestException(
        `Category ${dto.category} can only be recorded as ` +
          `${CATEGORY_DIRECTION[dto.category]}. Use the opposite category instead ` +
          'of flipping the type.',
      );
    }
  }

  /** The document's own date, defaulting to now; never silently `Invalid Date`. */
  private parseTxnDate(value?: string | Date | null): Date {
    if (!value) return new Date();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException('txnDate is not a valid date');
    }
    return date;
  }

  /**
   * The single writer for the sổ quỹ: takes the fund's row lock, mints the code
   * and the ledger slot, then inserts. Every phiếu — hand-entered, reversal or
   * transfer leg — goes through here, which is what keeps `seq` gap-free per
   * fund and `balanceAfter` equal to the true running total.
   */
  private async writeMovement(
    tx: TxClient,
    tenantId: string,
    fund: { id: string; branchId: string | null; openingBalance: Prisma.Decimal },
    data: {
      type: CashTxnType;
      method: PaymentMethod;
      category: CashCategory;
      amount: Prisma.Decimal | number | string;
      txnDate: Date;
      createdBy: string;
      note?: string | null;
      refType?: string | null;
      refId?: string | null;
      customerId?: string | null;
      supplierId?: string | null;
      userId?: string | null;
      bankAccountId?: string | null;
      branchId?: string | null;
      transferGroupId?: string | null;
      reversalOfId?: string | null;
    },
  ) {
    await this.cashAccounts.lock(tx, tenantId, fund.id);
    const code = await this.counters.nextCode(
      tx,
      tenantId,
      this.prefixFor(data.type),
      data.txnDate,
    );
    const slot = await this.cashAccounts.allocateSlot(tx, fund, data.type, data.amount);

    return tx.cashTransaction.create({
      data: {
        ...data,
        tenantId,
        code,
        cashAccountId: fund.id,
        branchId: data.branchId ?? fund.branchId,
        seq: slot.seq,
        balanceAfter: slot.balanceAfter,
      },
    });
  }

  /**
   * Posts the debt effect of a cash transaction into the partner sub-ledger,
   * inside the transaction that created it, so a receipt can never exist without
   * the receivable it settles.
   *
   * A movement tagged with both a customer and a supplier posts BOTH effects; a
   * movement outside {@link CUSTOMER_DEBT_CATEGORIES} /
   * {@link SUPPLIER_DEBT_CATEGORIES} posts nothing.
   */
  private async postDebtEffect(
    tx: TxClient,
    tenantId: string,
    txn: MovementRow,
    createdBy: string,
  ): Promise<void> {
    const sourceType =
      txn.type === CashTxnType.RECEIPT ? LedgerSourceType.RECEIPT : LedgerSourceType.PAYMENT;
    const note = `${txn.type === CashTxnType.RECEIPT ? 'Phiếu thu' : 'Phiếu chi'} ${txn.code}`;
    const amount = new Prisma.Decimal(txn.amount);

    if (txn.customerId && CUSTOMER_DEBT_CATEGORIES.includes(txn.category)) {
      const partnerId = await this.partnerLedger.resolvePartnerIdForCustomer(
        tx,
        tenantId,
        txn.customerId,
      );
      await this.partnerLedger.postEntry(tx, {
        tenantId,
        partnerId,
        direction: LedgerDirection.RECEIVABLE,
        sourceType,
        sourceId: txn.id,
        amount: txn.type === CashTxnType.RECEIPT ? amount.negated() : amount,
        note,
        createdBy,
      });
    }

    if (txn.supplierId && SUPPLIER_DEBT_CATEGORIES.includes(txn.category)) {
      const partnerId = await this.partnerLedger.resolvePartnerIdForSupplier(
        tx,
        tenantId,
        txn.supplierId,
      );
      await this.partnerLedger.postEntry(tx, {
        tenantId,
        partnerId,
        direction: LedgerDirection.PAYABLE,
        sourceType,
        sourceId: txn.id,
        amount: txn.type === CashTxnType.PAYMENT ? amount.negated() : amount,
        note,
        createdBy,
      });
    }
  }

  /**
   * Books the movement's double entry and stamps the journal id on the row. A
   * missing fund GL account or category mapping is NOT an error: the phiếu
   * stands, and `GET /cash-gl-mappings/unposted` lists it for a later repost.
   */
  private async postToGl(
    tx: TxClient,
    tenantId: string,
    txn: MovementRow,
  ): Promise<string | null> {
    const journalEntryId = await this.glPosting.postMovement(tx, tenantId, txn);
    if (journalEntryId) {
      await tx.cashTransaction.update({ where: { id: txn.id }, data: { journalEntryId } });
    }
    return journalEntryId;
  }

  /** A cash method may not be recorded against a bank quỹ, or vice versa. */
  private assertFundMatchesMethod(
    fund: { code: string; kind: CashAccountKind },
    method: PaymentMethod,
  ): void {
    if (method === PaymentMethod.BANK_TRANSFER && fund.kind !== CashAccountKind.BANK) {
      throw new BadRequestException(
        `Method BANK_TRANSFER needs a bank quỹ; ${fund.code} is a cash quỹ.`,
      );
    }
    if (method === PaymentMethod.CASH && fund.kind !== CashAccountKind.CASH) {
      throw new BadRequestException(
        `Method CASH needs a cash quỹ; ${fund.code} is a bank quỹ.`,
      );
    }
  }

  /**
   * Records a phiếu thu / phiếu chi together with its debt entry and its journal
   * entry. One transaction: if the sub-ledger or the GL write fails, no cash
   * movement exists either.
   */
  async create(tenantId: string, dto: CashMovementInput, createdBy: string) {
    if (dto.method === PaymentMethod.BANK_TRANSFER && !dto.bankAccountId && !dto.cashAccountId) {
      throw new BadRequestException(
        'bankAccountId (or cashAccountId of the bank quỹ) is required for BANK_TRANSFER',
      );
    }
    this.assertRecordable(dto);
    const txnDate = this.parseTxnDate(dto.txnDate);

    const movement = await this.prisma.runInTransaction(async (tx) => {
      await this.periods.assertOpen(tx, tenantId, txnDate, 'record a cash movement');
      const fund = await this.cashAccounts.resolve(tx, tenantId, dto);
      this.assertFundMatchesMethod(fund, dto.method);

      const txn = await this.writeMovement(tx, tenantId, fund, {
        type: dto.type,
        method: dto.method,
        category: dto.category,
        amount: dto.amount,
        txnDate,
        note: dto.note,
        refType: dto.refType,
        refId: dto.refId,
        customerId: dto.customerId,
        supplierId: dto.supplierId,
        userId: dto.userId,
        bankAccountId: dto.bankAccountId ?? fund.bankAccountId,
        branchId: dto.branchId,
        createdBy,
      });

      await this.postDebtEffect(tx, tenantId, txn, createdBy);
      await this.postToGl(tx, tenantId, txn);
      return txn;
    });

    return this.findOne(tenantId, movement.id);
  }

  /**
   * Net cash already settled against a document, positive in `direction`.
   *
   * Every row for that ref counts, voided ones included: a voided receipt and
   * its reversal cancel out, so the figure self-corrects instead of needing a
   * `cancelled: false` filter that would leave the reversal double-counted.
   */
  private async settledAgainst(
    tenantId: string,
    refType: string,
    refId: string,
    direction: CashTxnType,
  ): Promise<Prisma.Decimal> {
    const groups = await this.prisma.cashTransaction.groupBy({
      by: ['type'],
      where: { tenantId, refType, refId },
      _sum: { amount: true },
    });
    const net = netOfGroups(groups);
    return direction === CashTxnType.RECEIPT ? net : net.negated();
  }

  /** Rejects a settlement that would over- or under-pay the document. */
  private assertSettleable(
    amount: Prisma.Decimal,
    outstanding: Prisma.Decimal,
    label: string,
  ): void {
    if (outstanding.lte(ZERO)) {
      throw new BadRequestException(`${label} is already settled in full (đã thanh toán đủ)`);
    }
    if (amount.lte(ZERO)) {
      throw new BadRequestException('Settlement amount must be greater than zero');
    }
    if (amount.gt(outstanding)) {
      throw new BadRequestException(
        `Amount ${amount.toFixed(2)} exceeds the ${outstanding.toFixed(2)} still ` +
          `outstanding on ${label.toLowerCase()}`,
      );
    }
  }

  /**
   * Collects against a sales invoice. Defaults to the amount still outstanding
   * rather than the invoice total, so a deposit followed by a balance payment
   * produces two correct phiếu thu instead of collecting twice.
   */
  async createFromSalesInvoice(
    tenantId: string,
    invoiceId: string,
    options: {
      amount?: number | string | Prisma.Decimal;
      method?: PaymentMethod;
      cashAccountId?: string;
      txnDate?: string | Date;
      createdBy?: string;
    } = {},
  ) {
    const invoice = await this.prisma.salesInvoice.findFirst({
      where: { id: invoiceId, tenantId },
      select: { id: true, customerId: true, invoiceDate: true, totalAmount: true },
    });
    if (!invoice) throw new NotFoundException('Sales invoice not found');

    const settled = await this.settledAgainst(
      tenantId,
      'sales_invoice',
      invoiceId,
      CashTxnType.RECEIPT,
    );
    const outstanding = new Prisma.Decimal(invoice.totalAmount).minus(settled);
    const amount =
      options.amount === undefined ? outstanding : new Prisma.Decimal(options.amount);
    this.assertSettleable(amount, outstanding, 'Sales invoice');

    return this.create(
      tenantId,
      {
        type: CashTxnType.RECEIPT,
        method: options.method ?? PaymentMethod.CASH,
        category: CashCategory.SALES_RECEIPT,
        amount,
        cashAccountId: options.cashAccountId,
        refType: 'sales_invoice',
        refId: invoiceId,
        customerId: invoice.customerId,
        txnDate: this.parseTxnDate(options.txnDate ?? invoice.invoiceDate).toISOString(),
        note: `Thu tiền hoá đơn bán hàng ${invoice.id}`,
      },
      options.createdBy ?? 'system',
    );
  }

  /** Pays a purchase invoice; same partial-payment rules as its sales twin. */
  async createFromPurchaseInvoice(
    tenantId: string,
    invoiceId: string,
    options: {
      amount?: number | string | Prisma.Decimal;
      method?: PaymentMethod;
      cashAccountId?: string;
      txnDate?: string | Date;
      createdBy?: string;
    } = {},
  ) {
    const invoice = await this.prisma.purchaseInvoice.findFirst({
      where: { id: invoiceId, tenantId },
      select: { id: true, supplierId: true, invoiceDate: true, totalAmount: true },
    });
    if (!invoice) throw new NotFoundException('Purchase invoice not found');

    const settled = await this.settledAgainst(
      tenantId,
      'purchase_invoice',
      invoiceId,
      CashTxnType.PAYMENT,
    );
    const outstanding = new Prisma.Decimal(invoice.totalAmount).minus(settled);
    const amount =
      options.amount === undefined ? outstanding : new Prisma.Decimal(options.amount);
    this.assertSettleable(amount, outstanding, 'Purchase invoice');

    return this.create(
      tenantId,
      {
        type: CashTxnType.PAYMENT,
        method: options.method ?? PaymentMethod.CASH,
        category: CashCategory.PURCHASE_PAYMENT,
        amount,
        cashAccountId: options.cashAccountId,
        refType: 'purchase_invoice',
        refId: invoiceId,
        supplierId: invoice.supplierId,
        txnDate: this.parseTxnDate(options.txnDate ?? invoice.invoiceDate).toISOString(),
        note: `Chi trả hoá đơn mua hàng ${invoice.id}`,
      },
      options.createdBy ?? 'system',
    );
  }

  /**
   * Chuyển quỹ: moves money between two of our own funds as two linked rows — a
   * PAYMENT out of the source and a RECEIPT into the destination, sharing one
   * `transferGroupId` and one journal entry. Total cash is unchanged, which is
   * why neither leg can ever reach the P&L and why no debt entry is written.
   */
  async transfer(tenantId: string, dto: CreateCashTransferDto, createdBy: string) {
    if (dto.fromCashAccountId === dto.toCashAccountId) {
      throw new BadRequestException('A chuyển quỹ needs two different quỹ');
    }
    const txnDate = this.parseTxnDate(dto.txnDate);

    return this.prisma.runInTransaction(async (tx) => {
      await this.periods.assertOpen(tx, tenantId, txnDate, 'record a chuyển quỹ');
      const from = await this.cashAccounts.resolve(tx, tenantId, {
        cashAccountId: dto.fromCashAccountId,
      });
      const to = await this.cashAccounts.resolve(tx, tenantId, {
        cashAccountId: dto.toCashAccountId,
      });

      // Lock both funds in id order first. Two opposite transfers running at the
      // same instant would otherwise each hold what the other needs; the
      // re-lock inside writeMovement is then a no-op on the same transaction.
      for (const id of [from.id, to.id].sort()) {
        await this.cashAccounts.lock(tx, tenantId, id);
      }

      const method =
        from.kind === CashAccountKind.BANK || to.kind === CashAccountKind.BANK
          ? PaymentMethod.BANK_TRANSFER
          : PaymentMethod.CASH;
      const transferGroupId = randomUUID();
      const note = dto.note ?? `Chuyển quỹ ${from.code} → ${to.code}`;

      const outLeg = await this.writeMovement(tx, tenantId, from, {
        type: CashTxnType.PAYMENT,
        method,
        category: CashCategory.TRANSFER_OUT,
        amount: dto.amount,
        txnDate,
        note,
        transferGroupId,
        bankAccountId: from.bankAccountId,
        createdBy,
      });
      const inLeg = await this.writeMovement(tx, tenantId, to, {
        type: CashTxnType.RECEIPT,
        method,
        category: CashCategory.TRANSFER_IN,
        amount: dto.amount,
        txnDate,
        note,
        transferGroupId,
        bankAccountId: to.bankAccountId,
        createdBy,
      });

      const journalEntryId = await this.glPosting.postTransfer(tx, tenantId, outLeg, inLeg);
      if (journalEntryId) {
        await tx.cashTransaction.updateMany({
          where: { tenantId, transferGroupId },
          data: { journalEntryId },
        });
      }

      return {
        transferGroupId,
        journalEntryId,
        from: { ...outLeg, journalEntryId },
        to: { ...inLeg, journalEntryId },
      };
    });
  }

  /**
   * The sổ quỹ listing. Voided documents and their reversals are shown by
   * default — a book whose listing hides rows its own balance still counts
   * cannot be reconciled — and `includeVoided=false` hides both sides of a pair.
   */
  async findAll(tenantId: string, query: QueryCashTransactionDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;

    const where: Prisma.CashTransactionWhereInput = { tenantId };
    if (query.type) where.type = query.type;
    if (query.method) where.method = query.method;
    if (query.category) where.category = query.category;
    if (query.customerId) where.customerId = query.customerId;
    if (query.supplierId) where.supplierId = query.supplierId;
    if (query.cashAccountId) where.cashAccountId = query.cashAccountId;
    if (query.branchId) where.branchId = query.branchId;
    if (query.includeVoided === false) {
      where.cancelled = false;
      where.reversalOfId = null;
    }
    if (query.dateFrom || query.dateTo) {
      where.txnDate = {
        ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
        ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.cashTransaction.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ txnDate: 'desc' }, { seq: 'desc' }],
        include: {
          customer: { select: { id: true, name: true } },
          supplier: { select: { id: true, name: true } },
          bankAccount: { select: { id: true, accountNumber: true, bankName: true } },
          cashAccount: { select: { id: true, code: true, name: true, kind: true } },
          branch: { select: { id: true, code: true, name: true } },
        },
      }),
      this.prisma.cashTransaction.count({ where }),
    ]);

    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  /** One document with both sides of its void trail, for the detail screen. */
  async findOne(tenantId: string, id: string) {
    const txn = await this.prisma.cashTransaction.findFirst({
      where: { id, tenantId },
      include: {
        customer: { select: { id: true, name: true } },
        supplier: { select: { id: true, name: true } },
        bankAccount: { select: { id: true, accountNumber: true, bankName: true } },
        cashAccount: { select: { id: true, code: true, name: true, kind: true } },
        branch: { select: { id: true, code: true, name: true } },
        reversalOf: { select: { id: true, code: true, txnDate: true } },
        reversedBy: { select: { id: true, code: true, txnDate: true } },
      },
    });
    if (!txn) throw new NotFoundException('Cash transaction not found');
    return txn;
  }

  /**
   * Huỷ phiếu: marks the document void and books the opposite one. Nothing is
   * deleted and nothing is edited, so both rows survive for the audit trail and
   * the pair nets to exactly zero.
   *
   * The reversal carries the ORIGINAL document date, not today's, so a balance
   * "as of" any date is either untouched or already net of the void. Both dates
   * must therefore sit in an open period; voiding into a month that has been
   * chốt sổ is refused and the correction belongs in the next open one.
   *
   * Both legs of a chuyển quỹ are voided together — half a transfer would leave
   * two funds permanently out of balance. The reversing legs get a NEW
   * `transferGroupId` so every group keeps exactly one PAYMENT and one RECEIPT.
   */
  async voidTransaction(
    tenantId: string,
    id: string,
    userId: string,
    dto: VoidCashTransactionDto = {},
  ) {
    const original = await this.findOne(tenantId, id);
    if (original.cancelled) {
      throw new BadRequestException(`${original.code} is already voided`);
    }
    if (original.reversalOf) {
      throw new BadRequestException(
        `${original.code} is the reversal of ${original.reversalOf.code}; ` +
          'a reversal cannot itself be voided',
      );
    }
    if (original.reversedBy.length > 0) {
      throw new BadRequestException(
        `${original.code} was already reversed by ${original.reversedBy[0].code}`,
      );
    }

    return this.prisma.runInTransaction(async (tx) => {
      const legs = await tx.cashTransaction.findMany({
        where: original.transferGroupId
          ? { tenantId, transferGroupId: original.transferGroupId }
          : { tenantId, id },
        orderBy: { seq: 'asc' },
      });
      if (legs.length === 0) throw new NotFoundException('Cash transaction not found');

      for (const leg of legs) {
        await this.periods.assertOpen(tx, tenantId, leg.txnDate, `void ${leg.code}`);
      }

      const reversalGroupId = original.transferGroupId ? randomUUID() : null;
      const voidedAt = new Date();
      const reversals: MovementRow[] = [];

      for (const leg of legs) {
        const fund = await tx.cashAccount.findFirst({
          where: { id: leg.cashAccountId, tenantId },
        });
        if (!fund) throw new NotFoundException(`Cash account of ${leg.code} not found`);

        const reversal = await this.writeMovement(tx, tenantId, fund, {
          type: leg.type === CashTxnType.RECEIPT ? CashTxnType.PAYMENT : CashTxnType.RECEIPT,
          method: leg.method,
          category: leg.category,
          amount: leg.amount,
          txnDate: leg.txnDate,
          note: `Huỷ ${leg.code}${dto.reason ? `: ${dto.reason}` : ''}`,
          refType: leg.refType,
          refId: leg.refId,
          customerId: leg.customerId,
          supplierId: leg.supplierId,
          userId: leg.userId,
          bankAccountId: leg.bankAccountId,
          branchId: leg.branchId,
          transferGroupId: reversalGroupId,
          reversalOfId: leg.id,
          createdBy: userId,
        });

        await tx.cashTransaction.update({
          where: { id: leg.id },
          data: {
            cancelled: true,
            voidedAt,
            voidedBy: userId,
            voidReason: dto.reason ?? null,
          },
        });

        await this.postDebtEffect(tx, tenantId, reversal, userId);
        reversals.push(reversal);
      }

      if (reversalGroupId) {
        // The reversal of the outgoing leg is a RECEIPT back into the source
        // fund, so the roles swap: one entry, debiting where the money returns.
        const outLeg = reversals.find((r) => r.type === CashTxnType.PAYMENT);
        const inLeg = reversals.find((r) => r.type === CashTxnType.RECEIPT);
        if (outLeg && inLeg) {
          const journalEntryId = await this.glPosting.postTransfer(
            tx,
            tenantId,
            outLeg,
            inLeg,
          );
          if (journalEntryId) {
            await tx.cashTransaction.updateMany({
              where: { tenantId, transferGroupId: reversalGroupId },
              data: { journalEntryId },
            });
          }
        }
      } else {
        for (const reversal of reversals) {
          await this.postToGl(tx, tenantId, reversal);
        }
      }

      return {
        voided: legs.map((leg) => ({ id: leg.id, code: leg.code })),
        reversals,
      };


    });
  }

  /**
   * @deprecated Use {@link voidTransaction}. Kept so the existing
   * `POST /cash-transactions/:id/cancel` route and its callers keep working;
   * it returns the reversal exactly as before.
   */
  async cancel(tenantId: string, id: string, userId = 'system') {
    const { reversals } = await this.voidTransaction(tenantId, id, userId);
    return reversals[0];
  }

  /**
   * Sổ quỹ for a date range: opening balance, the movements, closing balance and
   * the loại thu chi / payment-method breakdowns.
   *
   * Opening balance is `SUM(fund openingBalance) + net of every movement before
   * dateFrom`, both from indexed aggregates instead of walking the history, and
   * no query here filters `cancelled`: a voided phiếu is cancelled by its
   * reversal, not by being hidden.
   *
   * With a `method` filter the fund opening balances are left out — a fund's
   * opening cash has no payment method — so the opening figure then reads as
   * "net of earlier movements with this method".
   */
  async getLedgerSummary(
    tenantId: string,
    dateFrom: Date,
    dateTo: Date,
    method?: PaymentMethod,
    scope: { cashAccountId?: string; branchId?: string } = {},
  ) {
    const baseWhere: Prisma.CashTransactionWhereInput = {
      tenantId,
      ...(method ? { method } : {}),
      ...(scope.cashAccountId ? { cashAccountId: scope.cashAccountId } : {}),
      ...(scope.branchId ? { branchId: scope.branchId } : {}),
    };
    const periodWhere: Prisma.CashTransactionWhereInput = {
      ...baseWhere,
      txnDate: { gte: dateFrom, lte: dateTo },
    };

    const [fundsOpening, priorGroups, typeGroups, categoryGroups, methodGroups, transactions] =
      await Promise.all([
        method ? Promise.resolve(ZERO) : this.openingOfFunds(tenantId, scope),
        this.prisma.cashTransaction.groupBy({
          by: ['type'],
          where: { ...baseWhere, txnDate: { lt: dateFrom } },
          _sum: { amount: true },
        }),
        this.prisma.cashTransaction.groupBy({
          by: ['type'],
          where: periodWhere,
          _sum: { amount: true },
        }),
        this.prisma.cashTransaction.groupBy({
          by: ['category', 'type'],
          where: periodWhere,
          _sum: { amount: true },
        }),
        this.prisma.cashTransaction.groupBy({
          by: ['method', 'type'],
          where: periodWhere,
          _sum: { amount: true },
        }),
        this.prisma.cashTransaction.findMany({
          where: periodWhere,
          orderBy: [{ txnDate: 'asc' }, { seq: 'asc' }],
          include: {
            customer: { select: { id: true, name: true } },
            supplier: { select: { id: true, name: true } },
            cashAccount: { select: { id: true, code: true, name: true, kind: true } },
          },
        }),
      ]);

    const openingBalance = fundsOpening.plus(netOfGroups(priorGroups));
    const totalReceipts = this.sumOfType(typeGroups, CashTxnType.RECEIPT);
    const totalPayments = this.sumOfType(typeGroups, CashTxnType.PAYMENT);

    return {
      openingBalance,
      totalReceipts,
      totalPayments,
      closingBalance: openingBalance.plus(totalReceipts).minus(totalPayments),
      byCategory: this.breakdown(categoryGroups, 'category'),
      byMethod: this.breakdown(methodGroups, 'method'),
      transactions,
    };

  }

  /** Sum of `openingBalance` over the funds in scope, in one aggregate. */
  private async openingOfFunds(
    tenantId: string,
    scope: { cashAccountId?: string; branchId?: string },
  ): Promise<Prisma.Decimal> {
    const agg = await this.prisma.cashAccount.aggregate({
      where: {
        tenantId,
        ...(scope.cashAccountId ? { id: scope.cashAccountId } : {}),
        ...(scope.branchId ? { branchId: scope.branchId } : {}),
      },
      _sum: { openingBalance: true },
    });
    return new Prisma.Decimal(agg._sum.openingBalance ?? ZERO);
  }

  /** Total for one direction out of a `groupBy(['type'])` aggregate. */
  private sumOfType(
    groups: { type: CashTxnType; _sum: { amount: Prisma.Decimal | null } }[],
    type: CashTxnType,
  ): Prisma.Decimal {
    return groups
      .filter((group) => group.type === type)
      .reduce((acc, group) => acc.plus(group._sum.amount ?? ZERO), ZERO);
  }

  /**
   * Turns a two-key aggregate into `{ [key]: { receipt, payment } }` in Decimal.
   * Grouping in SQL rather than in JS keeps the totals independent of how many
   * rows the caller happens to have fetched.
   */
  private breakdown<K extends 'category' | 'method'>(
    groups: ({ type: CashTxnType; _sum: { amount: Prisma.Decimal | null } } & Record<
      K,
      string
    >)[],
    key: K,
  ): Record<string, { receipt: Prisma.Decimal; payment: Prisma.Decimal }> {
    const out: Record<string, { receipt: Prisma.Decimal; payment: Prisma.Decimal }> = {};
    for (const group of groups) {
      const bucket = (out[group[key]] ??= { receipt: ZERO, payment: ZERO });
      const amount = new Prisma.Decimal(group._sum.amount ?? ZERO);
      if (group.type === CashTxnType.RECEIPT) bucket.receipt = bucket.receipt.plus(amount);
      else bucket.payment = bucket.payment.plus(amount);
    }
    return out;
  }
}
