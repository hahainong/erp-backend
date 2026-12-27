/**
 * @file cash-book.spec.ts
 * @description Unit tests for the Sổ quỹ invariants.
 *
 * The seven properties the cash book is built on, one describe block each:
 *  (a) document numbering is gapless per prefix + document DATE, race-free, and
 *      a rolled back phiếu does not burn a number,
 *  (b) `seq` / `balanceAfter` are handed out under the quỹ's row lock, so
 *      concurrent phiếu cannot read the same running total,
 *  (c) huỷ phiếu nets to exactly zero — the original stays, the reversal is a
 *      new row, and no balance query filters `cancelled`,
 *  (d) a closed period (chốt sổ) freezes both posting and voiding,
 *  (e) a chuyển quỹ is two linked legs and one journal entry, and leaves total
 *      cash unchanged,
 *  (f) a loại thu chi may only be recorded in its own direction, and a payment
 *      method may not contradict the kind of quỹ,
 *  (g) GL posting follows the category map, is skipped rather than guessed when
 *      the map is incomplete, and can be reposted later.
 *
 * As in `partner-debt.spec.ts`, the Prisma double lives inside this file: the
 * root `tsconfig.json` has no `exclude`, so a shared helper module would be
 * compiled into `dist/`.
 *
 * @module CashBook
 */
import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountingPeriodStatus,
  CashAccountKind,
  CashCategory,
  CashTxnType,
  LedgerDirection,
  PartnerStatus,
  PaymentMethod,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { PartnerLedgerService } from '../partners/partner-ledger.service';
import { CashTransactionsService } from '../cash-transactions/cash-transactions.service';
import { AccountingPeriodsService } from './accounting-periods.service';
import { CashAccountsService } from './cash-accounts.service';
import { CashGlPostingService } from './cash-gl-posting.service';
import { DocumentCounterService } from './document-counter.service';

// ── In-memory Prisma double ───────────────────────────────────────────────
type Row = Record<string, any>;

/** One transaction: the row locks it holds and how to undo its writes. */
interface TxCtx {
  locks: Set<string>;
  undo: (() => void)[];
}

/** Fields stored as `Prisma.Decimal`, mirroring the `@db.Decimal` columns. */
const DECIMAL_FIELDS = new Set([
  'amount',
  'balanceAfter',
  'openingBalance',
  'totalAmount',
  'quantity',
  'unitPrice',
  'debit',
  'credit',
]);

const MODELS = [
  'cashAccount',
  'cashTransaction',
  'cashGlMapping',
  'accountingPeriod',
  'documentCounter',
  'journalEntry',
  'glAccount',
  'branch',
  'bankAccount',
  'partner',
  'partnerLedgerEntry',
  'customer',
  'supplier',
  'salesInvoice',
  'purchaseInvoice',
] as const;

/** Relations `include` may ask for that are not a plain `<name>Id` lookup. */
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

/** Flattens a composite unique such as `{ tenantId_code: { … } }`. */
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
        default:
          return compareDates(op, value, operand);
      }
    });
  });
}

/** Date range operators — the only comparisons the cash book queries use. */
function compareDates(op: string, value: any, operand: any): boolean {
  const left = new Date(value).getTime();
  const right = new Date(operand).getTime();
  switch (op) {
    case 'gt':
      return left > right;
    case 'gte':
      return left >= right;
    case 'lt':
      return left < right;
    case 'lte':
      return left <= right;
    default:
      throw new Error(`FakePrisma: unsupported where operator "${op}"`);
  }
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

  /** Locks currently held, keyed `cash:<id>` or `partner:<id>`. */
  private readonly heldLocks = new Map<
    string,
    { owner: TxCtx; waiters: { ctx: TxCtx; resolve: () => void }[] }
  >();

  private readonly autoCtx: TxCtx = { locks: new Set(), undo: [] };

  /** How many times a transaction had to WAIT on a row lock. */
  lockWaits = 0;

  cashAccount!: any;
  cashTransaction!: any;
  cashGlMapping!: any;
  accountingPeriod!: any;
  documentCounter!: any;
  journalEntry!: any;
  glAccount!: any;
  branch!: any;
  bankAccount!: any;
  partner!: any;
  partnerLedgerEntry!: any;
  customer!: any;
  supplier!: any;
  salesInvoice!: any;
  purchaseInvoice!: any;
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
      create: async ({ data, include }: Row) => this.insert(ctx, model, data, include),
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
      groupBy: async ({ by, where, _sum }: Row) => this.aggregate(model, by, where, _sum),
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
        // `lockPartner` uses the tagged-template form: strings first, then the
        // values. The cash book passes one `Prisma.sql` with them embedded.
        if (Array.isArray(statement)) return this.lockPartnerRow(ctx, values[0]);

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
      const wiring = RELATIONS[relation] ?? { model: relation, foreignKey: `${relation}Id` };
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
      const nested = value !== null && typeof value === 'object' && 'create' in (value as Row);
      if (nested) {
        const children = (value as Row).create;
        row[field] = (Array.isArray(children) ? children : [children]).map((child: Row) => ({
          id: nextId(field),
          ...Object.fromEntries(
            Object.entries(child).map(([key, raw]) => [key, this.toStored(key, raw)]),
          ),
        }));
        continue;
      }
      row[field] = this.toStored(field, value);
    }
    this.applyDefaults(model, row);

    this.rows(model).push(row);
    ctx.undo.push(() => {
      const rows = this.rows(model);
      const index = rows.indexOf(row);
      if (index >= 0) rows.splice(index, 1);
    });

    return this.hydrate(row, include);
  }

  /** The column defaults the schema declares, in the order the tests rely on. */
  private applyDefaults(model: string, row: Row): void {
    if (model === 'cashTransaction') {
      row.cancelled ??= false;
      row.journalEntryId ??= null;
      row.reversalOfId ??= null;
      row.transferGroupId ??= null;
      row.refType ??= null;
      row.refId ??= null;
      row.customerId ??= null;
      row.supplierId ??= null;
      row.branchId ??= null;
      row.bankAccountId ??= null;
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
    if (model === 'partner') {
      row.isCustomer ??= false;
      row.isSupplier ??= false;
      row.status ??= PartnerStatus.ACTIVE;
    }
    if (model === 'customer' || model === 'supplier') row.isActive ??= true;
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

  /** `SELECT … FOR UPDATE` on a partner, as the debt sub-ledger takes it. */
  private async lockPartnerRow(ctx: TxCtx, partnerId: string): Promise<Row[]> {
    const partner = this.rows('partner').find((row) => row.id === partnerId);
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
   * no `await` in between, which is how the single PostgreSQL statement behaves:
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
    if (ctx.locks.has(key)) return; // re-entrant within one transaction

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

// ── Fixtures ──────────────────────────────────────────────────────────────
const TENANT = 'tenant-1';
const USER = 'user-1';
/** Fund ids, fixed so assertions can name a quỹ directly. */
const TILL = 'fund-till';
const BANK = 'fund-bank';

/** Midnight UTC of a calendar day — the date a phiếu belongs to. */
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const money = (value: Prisma.Decimal | number | string) =>
  new Prisma.Decimal(value).toFixed(4);

const seedGl = (db: FakePrisma, code: string, name: string): Row => {
  const account: Row = { id: `gl-${code}`, tenantId: TENANT, code, name };
  db.store.glAccount.push(account);
  return account;
};

const seedFund = (db: FakePrisma, row: Row): Row => {
  const fund: Row = {
    tenantId: TENANT,
    kind: CashAccountKind.CASH,
    branchId: null,
    bankAccountId: null,
    glAccountId: null,
    isDefault: false,
    isActive: true,
    ...row,
    openingBalance: new Prisma.Decimal(row.openingBalance ?? 0),
  };
  db.store.cashAccount.push(fund);
  return fund;
};

const seedMapping = (
  db: FakePrisma,
  category: CashCategory,
  glAccountId: string,
  affectsPandL = true,
): Row => {
  const mapping: Row = { id: nextId('mapping'), tenantId: TENANT, category, glAccountId, affectsPandL };
  db.store.cashGlMapping.push(mapping);
  return mapping;
};

interface Harness {
  db: FakePrisma;
  funds: CashAccountsService;
  periods: AccountingPeriodsService;
  gl: CashGlPostingService;
  cash: CashTransactionsService;
}

/**
 * A tenant with two quỹ and a small chart of accounts, wired to the REAL
 * services — only the Prisma client is a double, so every invariant below is
 * asserted against the production code path.
 *
 * QUY-TM  (CASH) opens at 1000, GL 1000 "Tiền mặt"
 * QUY-VCB (BANK) opens at 5000, GL 1010 "Tiền gửi ngân hàng", mirrors bank-1
 */
function boot(): Harness {
  const db = new FakePrisma();
  const prisma = db.asPrisma();
  const funds = new CashAccountsService(prisma);
  const periods = new AccountingPeriodsService(prisma);
  const gl = new CashGlPostingService(prisma);
  const cash = new CashTransactionsService(
    prisma,
    new PartnerLedgerService(prisma),
    funds,
    new DocumentCounterService(),
    periods,
    gl,
  );

  seedGl(db, '1000', 'Tiền mặt');
  seedGl(db, '1010', 'Tiền gửi ngân hàng');
  seedGl(db, '4900', 'Thu nhập khác');
  seedGl(db, '6200', 'Chi phí thuê mặt bằng');
  db.store.bankAccount.push({
    id: 'bank-1',
    tenantId: TENANT,
    bankName: 'Vietcombank',
    accountNumber: '0011001234567',
  });
  seedFund(db, {
    id: TILL,
    code: 'QUY-TM',
    name: 'Quỹ tiền mặt',
    kind: CashAccountKind.CASH,
    openingBalance: 1000,
    glAccountId: 'gl-1000',
    isDefault: true,
  });
  seedFund(db, {
    id: BANK,
    code: 'QUY-VCB',
    name: 'Quỹ Vietcombank',
    kind: CashAccountKind.BANK,
    openingBalance: 5000,
    glAccountId: 'gl-1010',
    bankAccountId: 'bank-1',
  });

  return { db, funds, periods, gl, cash };
}

/** A phiếu thu of 400 into the till on 2026-09-02 unless overridden. */
const receipt = (h: Harness, over: Row = {}) =>
  h.cash.create(
    TENANT,
    {
      type: CashTxnType.RECEIPT,
      method: PaymentMethod.CASH,
      category: CashCategory.OTHER_RECEIPT,
      amount: 400,
      cashAccountId: TILL,
      txnDate: '2026-09-02',
      ...over,
    } as any,
    USER,
  );

/** A phiếu chi out of the same till, same defaults. */
const payment = (h: Harness, over: Row = {}) =>
  receipt(h, {
    type: CashTxnType.PAYMENT,
    category: CashCategory.OTHER_PAYMENT,
    ...over,
  });

const rows = (h: Harness): Row[] => h.db.store.cashTransaction;

// ── (a) Document numbering ────────────────────────────────────────────────
describe('Sổ quỹ — số phiếu is gapless per prefix and per document date', () => {
  let h: Harness;
  beforeEach(() => {
    h = boot();
  });

  it('numbers PT and PC as separate series, keyed on the document date', async () => {
    const first = await receipt(h);
    const second = await receipt(h);
    const chi = await payment(h, { amount: 100 });
    const backdated = await receipt(h, { amount: 50, txnDate: '2026-09-01' });

    expect(first.code).toBe('PT-20260902-001');
    expect(second.code).toBe('PT-20260902-002');
    // A phiếu chi does not consume a phiếu thu number…
    expect(chi.code).toBe('PC-20260902-001');
    // …and a back-dated phiếu joins its OWN day's series, not today's.
    expect(backdated.code).toBe('PT-20260901-001');
  });

  it('does not burn a number when the phiếu rolls back', async () => {
    // A ghost customer makes the debt posting fail after the code was minted.
    await expect(
      receipt(h, { category: CashCategory.SALES_RECEIPT, customerId: 'ghost' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(rows(h)).toHaveLength(0);
    expect(h.db.store.documentCounter).toHaveLength(0);

    const retry = await receipt(h);
    expect(retry.code).toBe('PT-20260902-001');
  });

  it('hands out distinct codes to phiếu saved in the same instant', async () => {
    const saved = await Promise.all([
      receipt(h, { amount: 100 }),
      receipt(h, { amount: 100 }),
      receipt(h, { amount: 100 }),
    ]);

    const minted = saved.map((txn) => txn.code).sort();
    expect(minted).toEqual([
      'PT-20260902-001',
      'PT-20260902-002',
      'PT-20260902-003',
    ]);
  });
});

// ── (b) Running balance under the quỹ row lock ────────────────────────────
describe('Sổ quỹ — seq and balanceAfter are handed out under the quỹ lock', () => {
  it('serialises concurrent phiếu on one quỹ instead of tearing the total', async () => {
    const h = boot();
    await Promise.all([100, 100, 100].map((amount) => receipt(h, { amount })));

    const ledger = [...rows(h)].sort((a, b) => a.seq - b.seq);
    expect(ledger.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(ledger.map((row) => money(row.balanceAfter))).toEqual([
      money(1100),
      money(1200),
      money(1300),
    ]);
    // At least one writer had to queue on `SELECT … FOR UPDATE`.
    expect(h.db.lockWaits).toBeGreaterThanOrEqual(1);
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(1300));
  });

  it('keeps a seq series per quỹ, not per tenant', async () => {
    const h = boot();
    await receipt(h, { amount: 100 });
    const bank = await receipt(h, {
      amount: 200,
      method: PaymentMethod.BANK_TRANSFER,
      cashAccountId: BANK,
    });

    expect(bank.seq).toBe(1);
    expect(money(bank.balanceAfter)).toBe(money(5200));
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(1100));
  });
});

// ── (c) Huỷ phiếu ─────────────────────────────────────────────────────────
describe('Huỷ phiếu — a void nets to exactly zero', () => {
  let h: Harness;
  let original: any;

  beforeEach(async () => {
    h = boot();
    original = await receipt(h, { amount: 400 });
  });

  it('returns the balance to where it started and keeps both rows', async () => {
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(1400));

    const { voided, reversals } = await h.cash.voidTransaction(
      TENANT,
      original.id,
      USER,
      { reason: 'Thu sai quỹ' },
    );

    expect(voided).toEqual([{ id: original.id, code: original.code }]);
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(1000));
    expect(rows(h)).toHaveLength(2);

    const reversal = reversals[0] as any;
    expect(reversal.reversalOfId).toBe(original.id);
    expect(reversal.type).toBe(CashTxnType.PAYMENT);
    // The category is KEPT and the type flipped, so per-category reporting has
    // to net the two directions rather than filter on type.
    expect(reversal.category).toBe(CashCategory.OTHER_RECEIPT);
    expect(reversal.txnDate).toEqual(original.txnDate);
    expect(reversal.seq).toBe(2);
    expect(money(reversal.balanceAfter)).toBe(money(1000));

    const stored = rows(h).find((row) => row.id === original.id)!;
    expect(stored.cancelled).toBe(true);
    expect(stored.voidedBy).toBe(USER);
    expect(stored.voidReason).toBe('Thu sai quỹ');
    expect(stored.voidedAt).toBeInstanceOf(Date);
  });

  it('shows both directions in the sổ quỹ summary instead of hiding the pair', async () => {
    await h.cash.voidTransaction(TENANT, original.id, USER);

    const summary = await h.cash.getLedgerSummary(
      TENANT,
      day('2026-09-01'),
      day('2026-09-30'),
      undefined,
      { cashAccountId: TILL },
    );

    expect(money(summary.openingBalance)).toBe(money(1000));
    expect(money(summary.totalReceipts)).toBe(money(400));
    expect(money(summary.totalPayments)).toBe(money(400));
    expect(money(summary.closingBalance)).toBe(money(summary.openingBalance));

    const bucket = summary.byCategory[CashCategory.OTHER_RECEIPT];
    expect(money(bucket.receipt)).toBe(money(400));
    expect(money(bucket.payment)).toBe(money(400));
    expect(summary.transactions).toHaveLength(2);
  });

  it('lists the voided phiếu by default and hides the whole pair on request', async () => {
    await h.cash.voidTransaction(TENANT, original.id, USER);

    expect((await h.cash.findAll(TENANT, {} as any)).meta.total).toBe(2);
    expect(
      (await h.cash.findAll(TENANT, { includeVoided: false } as any)).meta.total,
    ).toBe(0);
  });

  it('refuses to void twice, and refuses to void a reversal', async () => {
    const { reversals } = await h.cash.voidTransaction(TENANT, original.id, USER);

    await expect(h.cash.voidTransaction(TENANT, original.id, USER)).rejects.toThrow(
      /already voided/,
    );
    await expect(
      h.cash.voidTransaction(TENANT, reversals[0].id, USER),
    ).rejects.toThrow(/a reversal cannot itself be voided/);
    expect(rows(h)).toHaveLength(2);
  });

});

// ── (d) Chốt sổ ───────────────────────────────────────────────────────────
describe('Chốt sổ — a closed period freezes posting and voiding', () => {
  let h: Harness;
  beforeEach(() => {
    h = boot();
  });

  const closePeriod = async (name: string, start: string, end: string) => {
    const period = await h.periods.create(TENANT, {
      name,
      periodStart: start,
      periodEnd: end,
    } as any);
    return h.periods.close(TENANT, period.id, USER);
  };

  it('rejects a phiếu dated inside the closed month but not outside it', async () => {
    await closePeriod('Tháng 08/2026', '2026-08-01', '2026-08-31');

    await expect(receipt(h, { txnDate: '2026-08-15' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(receipt(h, { txnDate: '2026-08-31' })).rejects.toThrow(/đã chốt sổ/);
    expect(rows(h)).toHaveLength(0);
    expect(h.db.store.documentCounter).toHaveLength(0);

    const september = await receipt(h, { txnDate: '2026-09-02' });
    expect(september.code).toBe('PT-20260902-001');
  });

  it('freezes voiding too, because the reversal carries the original date', async () => {
    const phieu = await receipt(h, { txnDate: '2026-09-02' });
    await closePeriod('Tháng 09/2026', '2026-09-01', '2026-09-30');

    await expect(
      h.cash.voidTransaction(TENANT, phieu.id, USER),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rows(h)).toHaveLength(1);
    expect(rows(h)[0].cancelled).toBe(false);
  });

  it('lets the correction through once the period is reopened', async () => {
    const phieu = await receipt(h, { txnDate: '2026-09-02' });
    const period = await closePeriod('Tháng 09/2026', '2026-09-01', '2026-09-30');
    await h.periods.reopen(TENANT, period.id);

    const { reversals } = await h.cash.voidTransaction(TENANT, phieu.id, USER);
    expect(reversals).toHaveLength(1);
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(1000));
  });

  it('refuses overlapping periods and a second chốt sổ', async () => {
    const period = await closePeriod('Tháng 09/2026', '2026-09-01', '2026-09-30');

    await expect(
      h.periods.create(TENANT, {
        name: 'Nửa sau tháng 09',
        periodStart: '2026-09-15',
        periodEnd: '2026-10-15',
      } as any),
    ).rejects.toThrow(/must not overlap/);
    await expect(h.periods.close(TENANT, period.id, USER)).rejects.toThrow(
      /already closed/,
    );
  });
});

// ── (e) Chuyển quỹ ────────────────────────────────────────────────────────
describe('Chuyển quỹ — two linked legs, one journal entry, total cash unchanged', () => {
  let h: Harness;
  beforeEach(() => {
    h = boot();
  });

  const move = (over: Row = {}) =>
    h.cash.transfer(
      TENANT,
      {
        fromCashAccountId: TILL,
        toCashAccountId: BANK,
        amount: 300,
        txnDate: '2026-09-02',
        ...over,
      } as any,
      USER,
    );

  it('writes both legs and one entry, and total cash does not move', async () => {
    const before = await h.funds.getBalances(TENANT);
    expect(money(before.totals.all)).toBe(money(6000));

    const result = await move();

    expect(result.from.type).toBe(CashTxnType.PAYMENT);
    expect(result.from.category).toBe(CashCategory.TRANSFER_OUT);
    expect(money(result.from.balanceAfter)).toBe(money(700));
    expect(result.to.type).toBe(CashTxnType.RECEIPT);
    expect(result.to.category).toBe(CashCategory.TRANSFER_IN);
    expect(money(result.to.balanceAfter)).toBe(money(5300));
    // A bank quỹ on either side forces the method for both legs.
    expect(result.from.method).toBe(PaymentMethod.BANK_TRANSFER);
    expect(result.from.transferGroupId).toBe(result.to.transferGroupId);

    const entries = h.db.store.journalEntry;
    expect(entries).toHaveLength(1);
    expect(
      entries[0].lines.map((line: Row) => [
        line.accountId,
        money(line.debit),
        money(line.credit),
      ]),
    ).toEqual([
      ['gl-1010', money(300), money(0)],
      ['gl-1000', money(0), money(300)],
    ]);
    expect(result.from.journalEntryId).toBe(entries[0].id);
    expect(result.to.journalEntryId).toBe(entries[0].id);

    const after = await h.funds.getBalances(TENANT);
    expect(money(after.totals.cash)).toBe(money(700));
    expect(money(after.totals.bank)).toBe(money(5300));
    expect(money(after.totals.all)).toBe(money(6000));
  });

  it('refuses one quỹ on both sides and a hand-entered TRANSFER category', async () => {
    await expect(move({ toCashAccountId: TILL })).rejects.toThrow(
      /two different quỹ/,
    );
    await expect(
      receipt(h, { category: CashCategory.TRANSFER_IN }),
    ).rejects.toThrow(/cash-transactions\/transfers/);
    expect(rows(h)).toHaveLength(0);
  });

  it('voids both legs together and books a second, opposite entry', async () => {
    const result = await move();
    const { voided, reversals } = await h.cash.voidTransaction(
      TENANT,
      result.from.id,
      USER,
    );

    expect(voided).toHaveLength(2);
    expect(reversals).toHaveLength(2);
    expect(rows(h).filter((row) => row.cancelled)).toHaveLength(2);

    // One PAYMENT and one RECEIPT per group, so the reversing pair needs its own.
    const groups = new Set(reversals.map((leg: any) => leg.transferGroupId));
    expect(groups.size).toBe(1);
    expect(groups.has(result.transferGroupId)).toBe(false);

    const entries = h.db.store.journalEntry;
    expect(entries).toHaveLength(2);
    expect(
      entries[1].lines.map((line: Row) => [line.accountId, money(line.debit)]),
    ).toEqual([
      ['gl-1000', money(300)],
      ['gl-1010', money(0)],
    ]);

    const after = await h.funds.getBalances(TENANT);
    expect(money(after.totals.cash)).toBe(money(1000));
    expect(money(after.totals.bank)).toBe(money(5000));
    expect(money(after.totals.all)).toBe(money(6000));
  });

  it('moves cash between two cash quỹ without a bank method', async () => {
    const petty = seedFund(h.db, {
      id: 'fund-petty',
      code: 'QUY-LE',
      name: 'Quỹ lẻ',
      kind: CashAccountKind.CASH,
      openingBalance: 0,
    });

    const result = await move({ toCashAccountId: petty.id, amount: 250 });
    expect(result.from.method).toBe(PaymentMethod.CASH);
    expect(money(result.to.balanceAfter)).toBe(money(250));
    // The petty quỹ has no GL account, so posting is skipped, not guessed.
    expect(result.journalEntryId).toBeNull();
    expect(h.db.store.journalEntry).toHaveLength(0);
    expect(money((await h.funds.getBalances(TENANT)).totals.all)).toBe(money(6000));
  });

});

// ── (f) Loại thu chi direction and method / quỹ consistency ───────────────
describe('A loại thu chi has one direction, and a method needs a matching quỹ', () => {
  let h: Harness;
  beforeEach(() => {
    h = boot();
  });

  it('rejects a category recorded in the wrong direction', async () => {
    await expect(receipt(h, { type: CashTxnType.PAYMENT })).rejects.toThrow(
      /can only be recorded as RECEIPT/,
    );
    await expect(payment(h, { type: CashTxnType.RECEIPT })).rejects.toThrow(
      /can only be recorded as PAYMENT/,
    );
    await expect(receipt(h, { type: CashTxnType.PAYMENT })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(rows(h)).toHaveLength(0);
  });

  it('will not book a bank method against a cash quỹ, or the reverse', async () => {
    await expect(
      receipt(h, { method: PaymentMethod.BANK_TRANSFER }),
    ).rejects.toThrow(/BANK_TRANSFER needs a bank quỹ; QUY-TM is a cash quỹ/);
    await expect(receipt(h, { cashAccountId: BANK })).rejects.toThrow(
      /CASH needs a cash quỹ; QUY-VCB is a bank quỹ/,
    );
  });

  it('requires a bank account when a BANK_TRANSFER names no quỹ', async () => {
    await expect(
      receipt(h, { method: PaymentMethod.BANK_TRANSFER, cashAccountId: undefined }),
    ).rejects.toThrow(/required for BANK_TRANSFER/);
  });

  it('resolves the quỹ of a named bank account instead of creating a second one', async () => {
    const txn = await receipt(h, {
      method: PaymentMethod.BANK_TRANSFER,
      cashAccountId: undefined,
      bankAccountId: 'bank-1',
    });

    expect(txn.cashAccountId).toBe(BANK);
    expect(h.db.store.cashAccount).toHaveLength(2);
  });

  it('falls back to the default cash quỹ when nothing is named', async () => {
    const txn = await receipt(h, { cashAccountId: undefined });

    expect(txn.cashAccountId).toBe(TILL);
    expect(h.db.store.cashAccount).toHaveLength(2);
  });

  it('refuses an inactive quỹ', async () => {
    seedFund(h.db, {
      id: 'fund-old',
      code: 'QUY-CU',
      name: 'Quỹ đã đóng',
      kind: CashAccountKind.CASH,
      isActive: false,
    });

    await expect(receipt(h, { cashAccountId: 'fund-old' })).rejects.toThrow(
      /QUY-CU is inactive/,
    );
  });
});

// ── (g) GL posting ────────────────────────────────────────────────────────
describe('GL posting follows the category map, and is skipped rather than guessed', () => {
  let h: Harness;
  beforeEach(() => {
    h = boot();
  });

  it('debits the quỹ account and credits the mapped account for a phiếu thu', async () => {
    seedMapping(h.db, CashCategory.OTHER_RECEIPT, 'gl-4900');
    const txn = await receipt(h, { amount: 400 });

    const entry = h.db.store.journalEntry[0];
    expect(txn.journalEntryId).toBe(entry.id);
    expect(entry.sourceType).toBe('cash_transaction');
    expect(entry.sourceId).toBe(txn.id);
    expect(
      entry.lines.map((line: Row) => [
        line.accountId,
        money(line.debit),
        money(line.credit),
      ]),
    ).toEqual([
      ['gl-1000', money(400), money(0)],
      ['gl-4900', money(0), money(400)],
    ]);
  });

  it('mirrors the entry when the phiếu is voided', async () => {
    seedMapping(h.db, CashCategory.OTHER_RECEIPT, 'gl-4900');
    const txn = await receipt(h, { amount: 400 });
    await h.cash.voidTransaction(TENANT, txn.id, USER);

    const [, reversalEntry] = h.db.store.journalEntry;
    expect(h.db.store.journalEntry).toHaveLength(2);
    expect(
      reversalEntry.lines.map((line: Row) => [line.accountId, money(line.debit)]),
    ).toEqual([
      ['gl-4900', money(400)],
      ['gl-1000', money(0)],
    ]);
  });

  it('records the phiếu without an entry when the mapping is missing, then reposts it', async () => {
    const chi = await payment(h, {
      category: CashCategory.RENT_PAYMENT,
      amount: 250,
    });

    // The cashier is not blocked by an incomplete chart of accounts…
    expect(chi.journalEntryId).toBeNull();
    expect(h.db.store.journalEntry).toHaveLength(0);
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(750));

    // …the movement is simply queued for a later repost.
    const unposted = await h.gl.listUnposted(TENANT);
    expect(unposted.meta.total).toBe(1);
    expect(unposted.data[0].code).toBe(chi.code);

    await h.gl.upsertMapping(TENANT, {
      category: CashCategory.RENT_PAYMENT,
      glAccountId: 'gl-6200',
    } as any);
    const { journalEntryId, movements } = await h.gl.repost(TENANT, chi.id);

    expect(movements).toBe(1);
    const entry = h.db.store.journalEntry[0];
    expect(entry.id).toBe(journalEntryId);
    expect(
      entry.lines.map((line: Row) => [
        line.accountId,
        money(line.debit),
        money(line.credit),
      ]),
    ).toEqual([
      ['gl-6200', money(250), money(0)],
      ['gl-1000', money(0), money(250)],
    ]);
    expect((await h.gl.listUnposted(TENANT)).meta.total).toBe(0);
    await expect(h.gl.repost(TENANT, chi.id)).rejects.toThrow(/already posted/);
  });

  it('never lets a chuyển quỹ reach the P&L, even if the mapping asks for it', async () => {
    const mapping = await h.gl.upsertMapping(TENANT, {
      category: CashCategory.TRANSFER_OUT,
      glAccountId: 'gl-4900',
      affectsPandL: true,
    } as any);

    expect(mapping.affectsPandL).toBe(false);
  });

});

// ── Settlement against a document ─────────────────────────────────────────
describe('Invoice settlement defaults to what is still outstanding', () => {
  let h: Harness;

  beforeEach(() => {
    h = boot();
    h.db.store.customer.push({
      id: 'cus-1',
      tenantId: TENANT,
      name: 'Chị Hoa',
      phone: '0900000001',
      address: null,
      partnerId: null,
      isActive: true,
    });
    h.db.store.salesInvoice.push({
      id: 'inv-1',
      tenantId: TENANT,
      customerId: 'cus-1',
      invoiceDate: day('2026-09-02'),
      createdAt: day('2026-09-02'),
      totalAmount: new Prisma.Decimal(1000),
      status: 'PAID',
    });
  });

  const collect = (options: Row = {}) =>
    h.cash.createFromSalesInvoice(TENANT, 'inv-1', {
      cashAccountId: TILL,
      createdBy: USER,
      ...options,
    });

  it('collects a deposit, then exactly the remainder, then refuses a third phiếu', async () => {
    expect(money((await collect({ amount: 400 })).amount)).toBe(money(400));
    expect(money((await collect()).amount)).toBe(money(600));

    await expect(collect()).rejects.toThrow(/already settled in full/);
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(2000));
  });

  it('refuses to collect more than the invoice still owes', async () => {
    await collect({ amount: 400 });
    await expect(collect({ amount: 700 })).rejects.toThrow(
      /exceeds the 600.00 still outstanding/,
    );
  });

  it('restores the outstanding amount when a settlement phiếu is voided', async () => {
    const first = await collect({ amount: 400 });
    await h.cash.voidTransaction(TENANT, first.id, USER);

    // settledAgainst counts the voided row AND its reversal, so it self-corrects.
    expect(money((await collect()).amount)).toBe(money(1000));
    expect(
      h.db.store.partnerLedgerEntry.map((entry) => money(entry.amount)),
    ).toEqual([money(-400), money(400), money(-1000)]);
    // Cash settlement only ever touches the receivable side of the sub-ledger.
    expect(
      h.db.store.partnerLedgerEntry.every(
        (entry) => entry.direction === LedgerDirection.RECEIVABLE,
      ),
    ).toBe(true);
    expect(money(await h.funds.getBalance(TENANT, TILL))).toBe(money(2000));
  });
});
