/**
 * @file partner-debt.spec.ts
 * @description Unit tests for the dual-role partner debt sub-ledger.
 *
 * Covers the five scenarios required by the feature spec:
 *  (a) ledger entries are created when selling / purchasing (and on cash),
 *  (b) netting removes exactly the right figure from both balances,
 *  (c) netting more than the balance is rejected,
 *  (d) two concurrent nettings never net more than the balance in total,
 *  (e) cancelling a netting restores both balances exactly.
 *
 * The suite runs against an in-memory Prisma double that models the two
 * behaviours the production guarantees depend on:
 *  - `SELECT … FOR UPDATE` (`lockPartner`) serialises writers per partner and
 *    is re-entrant inside one transaction;
 *  - a failed transaction is rolled back through an undo log, so an entry
 *    written before the failure disappears together with the document.
 *
 * The double lives inside this file on purpose: `tsconfig.json` has no
 * `exclude`, so a separate helper module would end up compiled into `dist/`.
 *
 * @module Partners
 */
import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  AccountingPeriodStatus,
  CashAccountKind,
  CashCategory,
  CashTxnType,
  DebtNettingStatus,
  LedgerDirection,
  LedgerSourceType,
  PartnerStatus,
  PaymentMethod,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { PartnerLedgerService } from './partner-ledger.service';
import { DebtNettingService } from './debt-netting.service';
import { RequestUser } from './partners.service';
import {
  PurchaseInvoicesService,
  SalesInvoicesService,
} from '../remaining.modules';
import { AccountingPeriodsService } from '../cash-book/accounting-periods.service';
import { CashAccountsService } from '../cash-book/cash-accounts.service';
import { CashGlPostingService } from '../cash-book/cash-gl-posting.service';
import { DocumentCounterService } from '../cash-book/document-counter.service';
import { CashTransactionsService } from '../cash-transactions/cash-transactions.service';

// ── In-memory Prisma double ───────────────────────────────────────────────
type Row = Record<string, any>;

/** One transaction: the locks it holds and how to undo its writes. */
interface TxCtx {
  locks: Set<string>;
  undo: (() => void)[];
}

/** Fields stored as `Prisma.Decimal`, mirroring `@db.Decimal(18,4)`. */
const DECIMAL_FIELDS = new Set([
  'amount',
  'balanceAfter',
  'openingBalance',
  'totalAmount',
  'receivableAmountUsed',
  'payableAmountUsed',
  'nettingAmount',
  'quantity',
  'unitPrice',
  'debit',
  'credit',
]);

const MODELS = [
  'partner',
  'customer',
  'supplier',
  'partnerLedgerEntry',
  'debtNettingRecord',
  'salesInvoice',
  'purchaseInvoice',
  'cashTransaction',
  // The cash book a phiếu thu now writes through.
  'cashAccount',
  'branch',
  'bankAccount',
  'accountingPeriod',
  'cashGlMapping',
  'documentCounter',
  'journalEntry',
  'glAccount',
] as const;

/**
 * Relations `include` may ask for that are not a plain `<name>Id` lookup.
 * `reversedBy` is the void trail: every row pointing back at this one.
 */
const RELATIONS: Record<string, { model: string; foreignKey?: string; listBy?: string }> = {
  reversalOf: { model: 'cashTransaction', foreignKey: 'reversalOfId' },
  reversedBy: { model: 'cashTransaction', listBy: 'reversalOfId' },
};

let idSeq = 0;
const nextId = (prefix: string) => `${prefix}-${++idSeq}`;

/** Text of a `Prisma.sql` statement, used only to tell the raw queries apart. */
const sqlTextOf = (statement: any): string =>
  Array.isArray(statement?.strings)
    ? statement.strings.join(' ')
    : String(statement?.sql ?? statement?.text ?? '');

/**
 * Flattens a composite-unique `where` such as `{ tenantId_code: { … } }` into
 * the plain field map the row filter understands.
 */
function flattenWhere(where: Row = {}): Row {
  const flat: Row = {};
  for (const [key, value] of Object.entries(where ?? {})) {
    const composite =
      key.includes('_') &&
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      !Prisma.Decimal.isDecimal(value);
    if (composite) Object.assign(flat, value as Row);
    else flat[key] = value;
  }
  return flat;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where ?? {}).every(([field, cond]) => {
    if (cond === undefined) return true;
    const value = row[field];

    const isOperator =
      cond !== null &&
      typeof cond === 'object' &&
      !(cond instanceof Date) &&
      !Prisma.Decimal.isDecimal(cond);

    if (!isOperator) return value === cond;

    return Object.entries(cond as Row).every(([op, operand]) => {
      switch (op) {
        case 'equals':
          return value === operand;
        case 'not':
          return value !== operand;
        case 'in':
          return (operand as any[]).includes(value);
        case 'notIn':
          return !(operand as any[]).includes(value);
        case 'startsWith':
          return String(value ?? '').startsWith(String(operand));
        case 'gt':
          return new Date(value).getTime() > new Date(operand as any).getTime();
        case 'gte':
          return new Date(value).getTime() >= new Date(operand as any).getTime();
        case 'lte':
          return new Date(value).getTime() <= new Date(operand as any).getTime();
        case 'lt':
          return new Date(value).getTime() < new Date(operand as any).getTime();
        default:
          throw new Error(`FakePrisma: unsupported where operator "${op}"`);
      }
    });
  });
}

/** `orderBy` may be one key or the `[{ txnDate }, { seq }]` list the sổ quỹ uses. */
function sortRows(rows: Row[], orderBy?: Row | Row[]): Row[] {
  if (!orderBy) return rows;
  const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((clause) =>
    Object.entries(clause),
  );
  if (keys.length === 0) return rows;

  return [...rows].sort((a, b) => {
    for (const [field, direction] of keys) {
      const left = a[field];
      const right = b[field];
      const cmp = left === right ? 0 : left > right ? 1 : -1;
      if (cmp !== 0) return direction === 'desc' ? -cmp : cmp;
    }
    return 0;
  });
}

class FakePrisma {
  readonly store: Record<string, Row[]> = Object.fromEntries(
    MODELS.map((model) => [model, [] as Row[]]),
  );

  /** Locks currently held, keyed `partner:<id>`. */
  private readonly heldLocks = new Map<
    string,
    { owner: TxCtx; waiters: { ctx: TxCtx; resolve: () => void }[] }
  >();

  /** Autocommit context used by non-transactional calls. */
  private readonly autoCtx: TxCtx = { locks: new Set(), undo: [] };

  /** How many times a transaction had to WAIT on a row lock. */
  lockWaits = 0;

  partner!: any;
  customer!: any;
  supplier!: any;
  partnerLedgerEntry!: any;
  debtNettingRecord!: any;
  salesInvoice!: any;
  purchaseInvoice!: any;
  cashTransaction!: any;
  cashAccount!: any;
  branch!: any;
  bankAccount!: any;
  accountingPeriod!: any;
  cashGlMapping!: any;
  documentCounter!: any;
  journalEntry!: any;
  glAccount!: any;
  $queryRaw!: any;

  constructor() {
    Object.assign(this, this.client(this.autoCtx));
  }

  /** Typed as the real service so the tested code sees no difference. */
  asPrisma(): PrismaService {
    return this as unknown as PrismaService;
  }

  runInTransaction = async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
    const ctx: TxCtx = { locks: new Set(), undo: [] };
    try {
      return await fn(this.client(ctx));
    } catch (error) {
      while (ctx.undo.length > 0) ctx.undo.pop()!();
      throw error;
    } finally {
      this.release(ctx);
    }
  };

  private rows(model: string): Row[] {
    if (!this.store[model]) throw new Error(`FakePrisma: unknown model ${model}`);
    return this.store[model];
  }

  private client(ctx: TxCtx) {
    const delegate = (model: string) => ({
      findFirst: async ({ where, orderBy, include }: Row = {}) =>
        this.hydrate(
          sortRows(this.rows(model).filter((row) => matches(row, where)), orderBy)[0],
          include,
        ),
      findMany: async ({ where, orderBy, skip = 0, take, include }: Row = {}) =>
        sortRows(this.rows(model).filter((row) => matches(row, where)), orderBy)
          .slice(skip, take === undefined ? undefined : skip + take)
          .map((row) => this.hydrate(row, include)),
      count: async ({ where }: Row = {}) =>
        this.rows(model).filter((row) => matches(row, where)).length,
      create: async ({ data, include }: Row) =>
        this.insert(ctx, model, data, include),
      update: async ({ where, data }: Row) => this.patch(ctx, model, where, data),
      updateMany: async ({ where, data }: Row) => {
        const rows = this.rows(model).filter((row) => matches(row, where));
        for (const row of rows) this.patchRow(ctx, row, data);
        return { count: rows.length };
      },
      upsert: async ({ where, create, update }: Row) => {
        const criteria = flattenWhere(where);
        const existing = this.rows(model).find((row) => matches(row, criteria));
        if (existing) return this.patchRow(ctx, existing, update ?? {});
        return this.insert(ctx, model, { ...criteria, ...create });
      },
      groupBy: async ({ by, where, _sum }: Row) =>
        this.aggregate(model, by, where, _sum),
      aggregate: async ({ where, _sum }: Row = {}) => {
        const [group] = this.aggregate(model, [], where, _sum);
        const empty = Object.fromEntries(
          Object.keys(_sum ?? {}).map((field) => [field, null]),
        );
        return { _sum: group?._sum ?? empty };
      },
    });

    return {
      ...Object.fromEntries(MODELS.map((model) => [model, delegate(model)])),
      $queryRaw: async (statement: any, ...values: any[]) => {
        // `lockPartner` uses the tagged-template form, so the first argument is
        // the strings array and the values follow. The cash book passes a single
        // `Prisma.sql` object with its values embedded.
        if (Array.isArray(statement)) return this.lockPartnerRow(ctx, values);

        const text = sqlTextOf(statement);
        const embedded: any[] = statement?.values ?? [];
        if (text.includes('document_counters')) {
          return this.bumpCounter(ctx, embedded[1], embedded[2]);
        }
        if (text.includes('cash_accounts')) {
          return this.lockCashAccountRow(ctx, embedded[0], embedded[1]);
        }
        throw new Error(`FakePrisma: unsupported raw statement ${text}`);
      },
    };
  }

  private hydrate(row: Row | undefined, include?: Row): Row | null {
    if (!row) return null;
    if (!include) return row;

    const hydrated: Row = { ...row };
    for (const [relation, spec] of Object.entries(include)) {
      if (!spec) continue;
      if (hydrated[relation] !== undefined) continue;
      const wiring = RELATIONS[relation] ?? {
        model: relation,
        foreignKey: `${relation}Id`,
      };
      const related = this.store[wiring.model];
      if (!related) {
        hydrated[relation] = null;
        continue;
      }
      hydrated[relation] = wiring.listBy
        ? related.filter((candidate) => candidate[wiring.listBy!] === row.id)
        : (related.find((candidate) => candidate.id === row[wiring.foreignKey!]) ?? null);
    }
    return hydrated;
  }

  private toStored(field: string, value: any) {
    if (value === null || value === undefined) return value ?? null;
    return DECIMAL_FIELDS.has(field) ? new Prisma.Decimal(value) : value;
  }

  private insert(ctx: TxCtx, model: string, data: Row, include?: Row): Row | null {
    const row: Row = { id: nextId(model), createdAt: new Date(), updatedAt: new Date() };

    for (const [field, value] of Object.entries(data ?? {})) {
      const nested =
        value !== null && typeof value === 'object' && 'create' in (value as Row);
      if (nested) {
        const children = (value as Row).create;
        row[field] = (Array.isArray(children) ? children : [children]).map(
          (child: Row) => ({
            id: nextId(field),
            ...Object.fromEntries(
              Object.entries(child).map(([key, raw]) => [key, this.toStored(key, raw)]),
            ),
          }),
        );
        continue;
      }
      row[field] = this.toStored(field, value);
    }

    // Column defaults the schema declares.
    if (model === 'partner') {
      row.isCustomer ??= false;
      row.isSupplier ??= false;
      row.status ??= PartnerStatus.ACTIVE;
    }
    if (model === 'debtNettingRecord') row.status ??= DebtNettingStatus.CONFIRMED;
    if (model === 'cashTransaction') {
      row.cancelled ??= false;
      row.journalEntryId ??= null;
      row.reversalOfId ??= null;
      row.transferGroupId ??= null;
    }
    if (model === 'cashAccount') {
      row.kind ??= CashAccountKind.CASH;
      row.openingBalance = new Prisma.Decimal(row.openingBalance ?? 0);
      row.branchId ??= null;
      row.bankAccountId ??= null;
      row.glAccountId ??= null;
      row.isDefault ??= false;
      row.isActive ??= true;
    }
    if (model === 'accountingPeriod') row.status ??= AccountingPeriodStatus.OPEN;
    if (model === 'cashGlMapping') row.affectsPandL ??= true;
    if (model === 'customer' || model === 'supplier') row.isActive ??= true;

    this.rows(model).push(row);
    ctx.undo.push(() => {
      const rows = this.rows(model);
      const index = rows.indexOf(row);
      if (index >= 0) rows.splice(index, 1);
    });

    return this.hydrate(row, include);
  }

  private patch(ctx: TxCtx, model: string, where: Row, data: Row): Row {
    const criteria = flattenWhere(where);
    const row = this.rows(model).find((candidate) => matches(candidate, criteria));
    if (!row) throw new Error(`FakePrisma: no ${model} row matches ${JSON.stringify(where)}`);
    return this.patchRow(ctx, row, data);
  }

  private patchRow(ctx: TxCtx, row: Row, data: Row): Row {
    const previous: Row = {};
    for (const [field, value] of Object.entries(data ?? {})) {
      previous[field] = row[field];
      row[field] = this.toStored(field, value);
    }
    ctx.undo.push(() => Object.assign(row, previous));

    return row;
  }

  private aggregate(model: string, by: string[], where: Row, sum?: Row): Row[] {
    const groups = new Map<string, Row[]>();
    for (const row of this.rows(model).filter((candidate) => matches(candidate, where))) {
      const key = by.map((field) => String(row[field])).join('|');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }

    return [...groups.values()].map((rows) => {
      const group: Row = {};
      for (const field of by) group[field] = rows[0][field];
      if (sum) {
        group._sum = {};
        for (const field of Object.keys(sum)) {
          group._sum[field] = rows.reduce(
            (total: Prisma.Decimal, row) => total.plus(new Prisma.Decimal(row[field] ?? 0)),
            new Prisma.Decimal(0),
          );
        }
      }
      return group;
    });
  }

  /**
   * `SELECT … FOR UPDATE`: returns the row, but only once this transaction owns
   * the partner lock. Re-entrant, and released when the transaction ends —
   * exactly the PostgreSQL behaviour the netting guarantee relies on.
   */
  private async lockPartnerRow(ctx: TxCtx, values: any[]): Promise<Row[]> {
    const [partnerId, tenantId] = values;
    const partner = this.rows('partner').find(
      (row) => row.id === partnerId && row.tenantId === tenantId,
    );
    if (!partner) return [];

    if (ctx !== this.autoCtx) await this.acquire(`partner:${partnerId}`, ctx);
    return [{ partner_id: partner.id }];
  }

  /** The quỹ row lock every sổ quỹ writer serialises on. */
  private async lockCashAccountRow(
    ctx: TxCtx,
    cashAccountId: string,
    tenantId: string,
  ): Promise<Row[]> {
    const fund = this.rows('cashAccount').find(
      (row) => row.id === cashAccountId && row.tenantId === tenantId,
    );
    if (!fund) return [];

    if (ctx !== this.autoCtx) await this.acquire(`cash:${cashAccountId}`, ctx);
    return [{ cash_account_id: fund.id }];
  }

  /**
   * `INSERT … ON CONFLICT DO UPDATE … RETURNING "value"`. Read-modify-write with
   * no `await` in between, which is how PostgreSQL's single statement behaves:
   * two concurrent callers can never be handed the same number. The increment is
   * undone with the transaction, so a rolled back phiếu does not burn a code.
   */
  private bumpCounter(ctx: TxCtx, tenantId: string, key: string): Row[] {
    const rows = this.rows('documentCounter');
    const existing = rows.find((row) => row.tenantId === tenantId && row.key === key);
    if (existing) {
      existing.value += 1;
      ctx.undo.push(() => {
        existing.value -= 1;
      });
      return [{ value: existing.value }];
    }

    const created: Row = { id: nextId('documentCounter'), tenantId, key, value: 1 };
    rows.push(created);
    ctx.undo.push(() => {
      const index = rows.indexOf(created);
      if (index >= 0) rows.splice(index, 1);
    });
    return [{ value: 1 }];
  }

  private async acquire(key: string, ctx: TxCtx): Promise<void> {
    if (ctx.locks.has(key)) return; // already held by this transaction

    const held = this.heldLocks.get(key);
    if (!held) {
      this.heldLocks.set(key, { owner: ctx, waiters: [] });
      ctx.locks.add(key);
      return;
    }

    this.lockWaits += 1;
    await new Promise<void>((resolve) => held.waiters.push({ ctx, resolve }));
    ctx.locks.add(key);
  }

  private release(ctx: TxCtx): void {
    for (const key of ctx.locks) {
      const held = this.heldLocks.get(key);
      if (!held) continue;
      const next = held.waiters.shift();
      if (next) {
        held.owner = next.ctx;
        next.resolve();
      } else {
        this.heldLocks.delete(key);
      }
    }
    ctx.locks.clear();
  }



}

// ── Shared fixtures ───────────────────────────────────────────────────────
const TENANT = 'tenant-1';
const USER: RequestUser = {
  userId: 'user-1',
  tenantId: TENANT,
  roles: ['admin'],
  permissions: ['debt_netting:manage'],
};

const money = (value: Prisma.Decimal | number | string) =>
  new Prisma.Decimal(value).toFixed(4);

/**
 * A cash service wired to the fake with its real cash-book collaborators. No
 * quỹ is seeded on purpose: `resolve` provisions the tenant's default cash fund
 * on first use, and a fund with no GL account simply skips journal posting — the
 * debt effect asserted here is independent of the chart of accounts.
 */
const makeCash = (db: FakePrisma, ledger: PartnerLedgerService) =>
  new CashTransactionsService(
    db.asPrisma(),
    ledger,
    new CashAccountsService(db.asPrisma()),
    new DocumentCounterService(),
    new AccountingPeriodsService(db.asPrisma()),
    new CashGlPostingService(db.asPrisma()),
  );

describe('Dual-role partner debt sub-ledger', () => {
  let db: FakePrisma;
  let ledger: PartnerLedgerService;
  let netting: DebtNettingService;

  beforeEach(() => {
    db = new FakePrisma();
    ledger = new PartnerLedgerService(db.asPrisma());
    netting = new DebtNettingService(db.asPrisma(), ledger);
  });

  const seedPartner = (overrides: Row = {}): Row => {
    const partner: Row = {
      id: 'partner-1',
      tenantId: TENANT,
      code: 'DT-000001',
      name: 'Công ty ABC',
      isCustomer: true,
      isSupplier: true,
      status: PartnerStatus.ACTIVE,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    };
    db.store.partner.push(partner);
    return partner;
  };

  const seedCustomer = (overrides: Row = {}): Row => {
    const customer: Row = {
      id: 'cust-1',
      tenantId: TENANT,
      partnerId: null,
      name: 'Công ty ABC',
      phone: '0900000001',
      address: 'Hà Nội',
      isActive: true,
      ...overrides,
    };
    db.store.customer.push(customer);
    return customer;
  };

  const seedSupplier = (overrides: Row = {}): Row => {
    const supplier: Row = {
      id: 'supp-1',
      tenantId: TENANT,
      partnerId: null,
      name: 'Công ty ABC',
      phone: '0900000001',
      address: 'Hà Nội',
      isActive: true,
      ...overrides,
    };
    db.store.supplier.push(supplier);
    return supplier;
  };

  /** Arranges an opening balance through the real ledger service. */
  const post = (
    partnerId: string,
    direction: LedgerDirection,
    amount: number,
  ) =>
    db.asPrisma().runInTransaction((tx) =>
      ledger.postEntry(tx as any, {
        tenantId: TENANT,
        partnerId,
        direction,
        sourceType: LedgerSourceType.ADJUSTMENT,
        amount,
        createdBy: 'system',
      }),
    );

  const balances = (partnerId: string) => ledger.getBalances(TENANT, partnerId);

  // ── (a) Ledger entries are created by selling / purchasing ──────────────
  describe('(a) posting from Sales, Purchasing and Cash', () => {
    it('creates a RECEIVABLE entry in the same transaction as a sales invoice', async () => {
      const customer = seedCustomer();
      const sales = new SalesInvoicesService(db.asPrisma(), {} as any, ledger);

      const invoice: any = await sales.create(
        TENANT,
        {
          customerId: customer.id,
          invoiceDate: '2026-08-31',
          lines: [{ itemId: 'item-1', quantity: 2, unitPrice: 500 }],
        },
        USER.userId,
      );

      expect(money(invoice.totalAmount)).toBe('1000.0000');

      // A partner identity was provisioned lazily for the legacy customer row.
      const partner = db.store.partner[0];
      expect(partner.code).toBe('AUTO-KH-CUST1');
      expect(db.store.customer[0].partnerId).toBe(partner.id);

      expect(db.store.partnerLedgerEntry).toHaveLength(1);
      const entry = db.store.partnerLedgerEntry[0];
      expect(entry.direction).toBe(LedgerDirection.RECEIVABLE);
      expect(entry.sourceType).toBe(LedgerSourceType.SALES_INVOICE);
      expect(entry.sourceId).toBe(invoice.id);
      expect(money(entry.amount)).toBe('1000.0000');
      expect(money(entry.balanceAfter)).toBe('1000.0000');
      expect(entry.createdBy).toBe(USER.userId);

      const { receivable, payable } = await balances(partner.id);
      expect(money(receivable)).toBe('1000.0000');
      expect(money(payable)).toBe('0.0000');
    });

    it('creates a PAYABLE entry in the same transaction as a purchase invoice', async () => {
      const supplier = seedSupplier();
      const purchasing = new PurchaseInvoicesService(db.asPrisma(), ledger);

      const invoice: any = await purchasing.create(
        TENANT,
        {
          supplierId: supplier.id,
          invoiceDate: '2026-08-31',
          lines: [{ itemId: 'item-1', quantity: 3, unitPrice: 250 }],
        },
        USER.userId,
      );

      const partner = db.store.partner[0];
      expect(partner.code).toBe('AUTO-NCC-SUPP1');

      expect(db.store.partnerLedgerEntry).toHaveLength(1);
      const entry = db.store.partnerLedgerEntry[0];
      expect(entry.direction).toBe(LedgerDirection.PAYABLE);
      expect(entry.sourceType).toBe(LedgerSourceType.PURCHASE_INVOICE);
      expect(entry.sourceId).toBe(invoice.id);
      expect(money(entry.amount)).toBe('750.0000');

      const { receivable, payable } = await balances(partner.id);
      expect(money(receivable)).toBe('0.0000');
      expect(money(payable)).toBe('750.0000');
    });

    it('settles the receivable when cash is collected, and restores it on cancel', async () => {
      const partner = seedPartner();
      seedCustomer({ partnerId: partner.id });
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);

      const cash = makeCash(db, ledger);
      const receipt: any = await cash.create(
        TENANT,
        {
          type: CashTxnType.RECEIPT,
          method: PaymentMethod.CASH,
          category: CashCategory.SALES_RECEIPT,
          amount: 400,
          customerId: 'cust-1',
        },
        USER.userId,
      );

      const settlement = db.store.partnerLedgerEntry.at(-1)!;
      expect(settlement.sourceType).toBe(LedgerSourceType.RECEIPT);
      expect(settlement.sourceId).toBe(receipt.id);
      expect(money(settlement.amount)).toBe('-400.0000');
      expect(money((await balances(partner.id)).receivable)).toBe('600.0000');

      // Cancelling books a reversing receipt, which un-settles the debt.
      await cash.cancel(TENANT, receipt.id);
      expect(money((await balances(partner.id)).receivable)).toBe('1000.0000');
      expect(db.store.cashTransaction[0].cancelled).toBe(true);
    });

    it('never touches a balance for a non-debt category', async () => {
      const partner = seedPartner();
      seedCustomer({ partnerId: partner.id });

      const cash = makeCash(db, ledger);
      await cash.create(
        TENANT,
        {
          type: CashTxnType.PAYMENT,
          method: PaymentMethod.CASH,
          category: CashCategory.SALARY_PAYMENT,
          amount: 5000,
          customerId: 'cust-1',
        },
        USER.userId,
      );

      expect(db.store.partnerLedgerEntry).toHaveLength(0);
    });

    it('rolls the invoice back when the ledger entry cannot be posted', async () => {
      // partner_id points at a partner that no longer exists → the lock finds
      // no row, so the whole invoice transaction must be undone.
      seedCustomer({ partnerId: 'partner-gone' });
      const sales = new SalesInvoicesService(db.asPrisma(), {} as any, ledger);

      await expect(
        sales.create(
          TENANT,
          {
            customerId: 'cust-1',
            invoiceDate: '2026-08-31',
            lines: [{ itemId: 'item-1', quantity: 1, unitPrice: 100 }],
          },
          USER.userId,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(db.store.salesInvoice).toHaveLength(0);
      expect(db.store.partnerLedgerEntry).toHaveLength(0);
    });

  });

  // ── (b) Netting offset removes the exact figure from both balances ──────
  describe('(b) netting offset', () => {
    it('nets min(receivable, payable) and books two negative entries', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 700);

      const result = (await netting.create(
        TENANT,
        partner.id,
        { amount: 700 },
        USER,
      )) as any;

      expect(money(result.balances.receivable)).toBe('300.0000');
      expect(money(result.balances.payable)).toBe('0.0000');

      expect(db.store.debtNettingRecord).toHaveLength(1);
      const record = db.store.debtNettingRecord[0];
      expect(record.id).toBe(result.netting.id);
      expect(record.status).toBe(DebtNettingStatus.CONFIRMED);
      expect(money(record.nettingAmount)).toBe('700.0000');
      expect(money(record.receivableAmountUsed)).toBe('700.0000');
      expect(money(record.payableAmountUsed)).toBe('700.0000');

      const entries = db.store.partnerLedgerEntry.filter(
        (entry) => entry.sourceType === LedgerSourceType.NETTING,
      );
      expect(entries).toHaveLength(2);
      for (const entry of entries) {
        expect(entry.sourceId).toBe(record.id);
        expect(money(entry.amount)).toBe('-700.0000');
        expect(entry.note).toBe(`Cấn trừ công nợ #${record.id}`);
      }
    });
  });

  // ── (c) Netting above the balance / invalid input is rejected ───────────
  describe('(c) netting limits and validation', () => {
    it('rejects an amount above min(receivable, payable) and rolls back', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 700);

      const failure = await netting
        .create(TENANT, partner.id, { amount: 800 }, USER)
        .then(
          () => null,
          (err: Error) => err,
        );
      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure?.message).toContain('exceeds');

      // The failed transaction left nothing behind.
      expect(db.store.debtNettingRecord).toHaveLength(0);
      expect(
        db.store.partnerLedgerEntry.filter(
          (entry) => entry.sourceType === LedgerSourceType.NETTING,
        ),
      ).toHaveLength(0);
    });

    it('rejects mismatched receivableAmountUsed / payableAmountUsed', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 700);

      await expect(
        netting.create(
          TENANT,
          partner.id,
          { receivableAmountUsed: 500, payableAmountUsed: 400 },
          USER,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a single-role partner', async () => {
      const partner = seedPartner({ isSupplier: false });
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await expect(
        netting.create(TENANT, partner.id, { amount: 100 }, USER),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an inactive partner', async () => {
      const partner = seedPartner({ status: PartnerStatus.INACTIVE });
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await expect(
        netting.create(TENANT, partner.id, { amount: 100 }, USER),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when there is nothing to net (one balance is zero)', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);

      await expect(
        netting.create(TENANT, partner.id, { amount: 100 }, USER),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── (d) Concurrent nettings are serialised by the partner row lock ──────
  describe('(d) concurrent netting requests', () => {
    it('lets only one of two overlapping 600-nettings through', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 1000);

      const results = await Promise.allSettled([
        netting.create(TENANT, partner.id, { amount: 600 }, USER),
        netting.create(TENANT, partner.id, { amount: 600 }, USER),
      ]);

      const fulfilled = results.filter(
        (r) => r.status === 'fulfilled',
      );
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        BadRequestException,
      );

      // The second request had to wait for the first one to finish.
      expect(db.lockWaits).toBeGreaterThanOrEqual(1);

      const { receivable, payable } = await balances(partner.id);
      expect(money(receivable)).toBe('400.0000');
      expect(money(payable)).toBe('400.0000');

      const totalNetted = db.store.debtNettingRecord
        .filter((r) => r.status === DebtNettingStatus.CONFIRMED)
        .reduce(
          (sum, r) => sum.plus(new Prisma.Decimal(r.nettingAmount)),
          new Prisma.Decimal(0),
        );
      expect(totalNetted.lessThanOrEqualTo(new Prisma.Decimal(1000))).toBe(true);
    });

    it('lets both of two 400-nettings through without exceeding the balance', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 1000);

      const results = await Promise.allSettled([
        netting.create(TENANT, partner.id, { amount: 400 }, USER),
        netting.create(TENANT, partner.id, { amount: 400 }, USER),
      ]);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);

      const { receivable } = await balances(partner.id);
      expect(money(receivable)).toBe('200.0000');

      const totalNetted = db.store.debtNettingRecord
        .filter((r) => r.status === DebtNettingStatus.CONFIRMED)
        .reduce(
          (sum, r) => sum.plus(new Prisma.Decimal(r.nettingAmount)),
          new Prisma.Decimal(0),
        );
      expect(money(totalNetted)).toBe('800.0000');
      expect(totalNetted.lessThanOrEqualTo(new Prisma.Decimal(1000))).toBe(true);
    });
  });

  // ── (e) Cancelling a netting restores both balances exactly ─────────────
  describe('(e) netting cancellation', () => {
    it('reverses the netting and restores the pre-netting balances', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 700);

      const netted = (await netting.create(
        TENANT,
        partner.id,
        { amount: 700 },
        USER,
      )) as any;
      const recordId = netted.netting.id;

      const cancelled = (await netting.cancel(TENANT, recordId, USER)) as any;
      expect(cancelled.netting.status).toBe(DebtNettingStatus.CANCELLED);
      expect(money(cancelled.balances.receivable)).toBe('1000.0000');
      expect(money(cancelled.balances.payable)).toBe('700.0000');

      // 2 original negative entries + 2 reversing positive entries.
      const entries = db.store.partnerLedgerEntry.filter(
        (entry) =>
          entry.sourceType === LedgerSourceType.NETTING &&
          entry.sourceId === recordId,
      );
      expect(entries).toHaveLength(4);

      const original = entries.filter(
        (entry) => money(entry.amount) === '-700.0000',
      );
      const reversing = entries.filter(
        (entry) => money(entry.amount) === '700.0000',
      );
      expect(original).toHaveLength(2);
      expect(reversing).toHaveLength(2);

      for (const entry of reversing) {
        expect(entry.note).toBe(`Đảo ngược cấn trừ #${recordId}`);
      }

      // The recorded balances agree with the recomputed ledger.
      const { receivable, payable } = await balances(partner.id);
      expect(money(receivable)).toBe('1000.0000');
      expect(money(payable)).toBe('700.0000');
    });

    it('rejects a second cancellation of the same record', async () => {
      const partner = seedPartner();
      await post(partner.id, LedgerDirection.RECEIVABLE, 1000);
      await post(partner.id, LedgerDirection.PAYABLE, 700);

      const netted = (await netting.create(
        TENANT,
        partner.id,
        { amount: 700 },
        USER,
      )) as any;
      const recordId = netted.netting.id;

      await netting.cancel(TENANT, recordId, USER);
      await expect(netting.cancel(TENANT, recordId, USER)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

});


