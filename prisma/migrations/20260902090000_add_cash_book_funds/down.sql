-- Down for 20260902090000_add_cash_book_funds.
--
-- Removes funds, branches, GL mapping, period lock and counters, and returns
-- cash_transactions to its pre-cash-book shape. Provisioned default funds and
-- the seq / balance_after backfill disappear with the columns; the code
-- de-duplication suffixes are NOT reverted (they are harmless once unique).

-- DropForeignKey
ALTER TABLE "cash_transactions" DROP CONSTRAINT IF EXISTS "cash_transactions_cash_account_id_fkey";
ALTER TABLE "cash_transactions" DROP CONSTRAINT IF EXISTS "cash_transactions_branch_id_fkey";
ALTER TABLE "cash_transactions" DROP CONSTRAINT IF EXISTS "cash_transactions_journal_entry_id_fkey";
ALTER TABLE "cash_transactions" DROP CONSTRAINT IF EXISTS "cash_transactions_reversal_of_id_fkey";

-- DropIndex
DROP INDEX IF EXISTS "cash_transactions_tenant_id_code_key";
DROP INDEX IF EXISTS "cash_transactions_cash_account_id_seq_key";
DROP INDEX IF EXISTS "cash_transactions_tenant_id_cash_account_id_txn_date_idx";
DROP INDEX IF EXISTS "cash_transactions_tenant_id_branch_id_txn_date_idx";
DROP INDEX IF EXISTS "cash_transactions_tenant_id_transfer_group_id_idx";
DROP INDEX IF EXISTS "cash_transactions_reversal_of_id_idx";
DROP INDEX IF EXISTS "journal_entries_tenant_id_source_type_source_id_idx";

-- Restore the original non-unique code index.
CREATE INDEX IF NOT EXISTS "cash_transactions_tenant_id_code_idx" ON "cash_transactions"("tenant_id", "code");

-- AlterTable
ALTER TABLE "cash_transactions"
    DROP COLUMN IF EXISTS "cash_account_id",
    DROP COLUMN IF EXISTS "branch_id",
    DROP COLUMN IF EXISTS "seq",
    DROP COLUMN IF EXISTS "balance_after",
    DROP COLUMN IF EXISTS "transfer_group_id",
    DROP COLUMN IF EXISTS "reversal_of_id",
    DROP COLUMN IF EXISTS "journal_entry_id",
    DROP COLUMN IF EXISTS "voided_at",
    DROP COLUMN IF EXISTS "voided_by",
    DROP COLUMN IF EXISTS "void_reason";

-- AlterTable
ALTER TABLE "journal_entries"
    DROP COLUMN IF EXISTS "source_type",
    DROP COLUMN IF EXISTS "source_id";

-- DropTable
DROP TABLE IF EXISTS "document_counters";
DROP TABLE IF EXISTS "accounting_periods";
DROP TABLE IF EXISTS "cash_gl_mappings";
DROP TABLE IF EXISTS "cash_accounts";
DROP TABLE IF EXISTS "branches";

-- DropEnum
DROP TYPE IF EXISTS "AccountingPeriodStatus";
DROP TYPE IF EXISTS "CashAccountKind";
-- AlterEnum: PostgreSQL cannot drop a single enum label, so CashCategory is
-- rebuilt without the transfer values. This aborts if any movement still uses
-- them — rolling back would otherwise silently corrupt those rows.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "cash_transactions"
        WHERE "category"::text IN ('transfer_in', 'transfer_out')
    ) THEN
        RAISE EXCEPTION 'Cannot roll back: fund transfers exist. Void them before downgrading.';
    END IF;
END $$;

ALTER TABLE "cash_transactions" ALTER COLUMN "category" TYPE TEXT;

DROP TYPE "CashCategory";

CREATE TYPE "CashCategory" AS ENUM (
    'sales_receipt',
    'customer_refund_in',
    'supplier_refund_in',
    'loan_in',
    'capital_in',
    'other_receipt',
    'purchase_payment',
    'salary_payment',
    'rent_payment',
    'utility_payment',
    'transport_payment',
    'marketing_payment',
    'customer_refund_out',
    'loan_repayment',
    'other_payment'
);

ALTER TABLE "cash_transactions"
    ALTER COLUMN "category" TYPE "CashCategory" USING "category"::"CashCategory";
