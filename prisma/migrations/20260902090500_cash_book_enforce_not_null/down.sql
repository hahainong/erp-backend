-- Down for 20260902090500_cash_book_enforce_not_null.
-- Relaxes the invariants again; the backfilled values are left in place
-- because they are correct data, not schema.

ALTER TABLE "cash_transactions" DROP CONSTRAINT IF EXISTS "cash_transactions_amount_positive";

ALTER TABLE "cash_transactions" ALTER COLUMN "cash_account_id" DROP NOT NULL;
