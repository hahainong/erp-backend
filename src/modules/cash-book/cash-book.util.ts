/**
 * @file cash-book.util.ts
 * @description Sign rules and Decimal helpers shared by the cash book (Sổ quỹ).
 *
 * Amounts are always stored positive; the direction of a movement lives in
 * {@link CashTxnType}. Keeping the sign decision in one function is what makes
 * a void (which flips the type) net to exactly zero.
 *
 * @module CashBook
 */
import { CashTxnType, Prisma } from '@prisma/client';

/** Prisma client bound to an open transaction — see PrismaService.runInTransaction. */
export type TxClient = Prisma.TransactionClient;

export const ZERO = new Prisma.Decimal(0);

/**
 * Money flows into a fund on a RECEIPT (phiếu thu) and out on a PAYMENT
 * (phiếu chi). The only place in the cash book where a sign is assigned.
 */
export function signedAmount(
  type: CashTxnType,
  amount: Prisma.Decimal | number | string,
): Prisma.Decimal {
  const value = new Prisma.Decimal(amount);
  return type === CashTxnType.RECEIPT ? value : value.negated();
}

/**
 * Collapses a `groupBy(['type'])` + `_sum.amount` aggregate into one signed
 * Decimal. Used instead of fetching rows into JS so balances stay O(index).
 */
export function netOfGroups(
  groups: { type: CashTxnType; _sum: { amount: Prisma.Decimal | null } }[],
): Prisma.Decimal {
  return groups.reduce(
    (acc, group) => acc.plus(signedAmount(group.type, group._sum.amount ?? ZERO)),
    ZERO,
  );
}

/** Midnight UTC of the given instant — the calendar day a document belongs to. */
export function toUtcDate(value: Date): Date {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

/** `YYYYMMDD` in UTC, the day component of a document code. */
export function dateKey(value: Date): string {
  return value.toISOString().slice(0, 10).replace(/-/g, '');
}
