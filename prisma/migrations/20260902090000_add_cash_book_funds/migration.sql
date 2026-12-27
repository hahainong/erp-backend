-- Cash book (Sổ quỹ), step 1 of 2: additive only.
--
-- Adds funds (quỹ), branches, category→GL mapping, period lock (chốt sổ) and
-- gapless document counters, then provisions a default fund per tenant and
-- backfills every existing cash_transactions row onto it.
--
-- The new cash_transactions.cash_account_id stays NULLABLE here on purpose;
-- 20260902090500_cash_book_enforce_not_null promotes it once this backfill has
-- run in every environment (see ARCHITECTURE.md → Migration safety).
--
-- Requires PostgreSQL 12+: ALTER TYPE … ADD VALUE runs inside the migration
-- transaction and the new labels are not referenced by any statement below.

-- CreateEnum
CREATE TYPE "CashAccountKind" AS ENUM ('CASH', 'BANK');

-- CreateEnum
CREATE TYPE "AccountingPeriodStatus" AS ENUM ('OPEN', 'CLOSED');

-- AlterEnum
ALTER TYPE "CashCategory" ADD VALUE 'transfer_in';
ALTER TYPE "CashCategory" ADD VALUE 'transfer_out';

-- CreateTable
CREATE TABLE "branches" (
    "branch_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("branch_id")
);

-- CreateTable
CREATE TABLE "cash_accounts" (
    "cash_account_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CashAccountKind" NOT NULL DEFAULT 'CASH',
    "branch_id" TEXT,
    "bank_account_id" TEXT,
    "gl_account_id" TEXT,
    "opening_balance" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "opening_date" DATE,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cash_accounts_pkey" PRIMARY KEY ("cash_account_id")
);
-- CreateTable
CREATE TABLE "cash_gl_mappings" (
    "mapping_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "category" "CashCategory" NOT NULL,
    "gl_account_id" TEXT NOT NULL,
    "affects_p_and_l" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cash_gl_mappings_pkey" PRIMARY KEY ("mapping_id")
);

-- CreateTable
CREATE TABLE "accounting_periods" (
    "period_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "status" "AccountingPeriodStatus" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMP(3),
    "closed_by" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("period_id")
);

-- CreateTable
CREATE TABLE "document_counters" (
    "counter_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_counters_pkey" PRIMARY KEY ("counter_id")
);
-- AlterTable
ALTER TABLE "cash_transactions"
    ADD COLUMN "cash_account_id" TEXT,
    ADD COLUMN "branch_id" TEXT,
    ADD COLUMN "seq" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "balance_after" DECIMAL(18,4) NOT NULL DEFAULT 0,
    ADD COLUMN "transfer_group_id" TEXT,
    ADD COLUMN "reversal_of_id" TEXT,
    ADD COLUMN "journal_entry_id" TEXT,
    ADD COLUMN "voided_at" TIMESTAMP(3),
    ADD COLUMN "voided_by" TEXT,
    ADD COLUMN "void_reason" TEXT;

-- AlterTable
ALTER TABLE "journal_entries"
    ADD COLUMN "source_type" TEXT,
    ADD COLUMN "source_id" TEXT;

-- Provision one default branch per tenant. Deterministic ids keep this
-- statement idempotent and let the fund backfill below join without a lookup.
INSERT INTO "branches" ("branch_id", "tenant_id", "code", "name", "is_default", "is_active", "created_at", "updated_at")
SELECT
    md5(t."tenant_id" || '|default-branch')::uuid::text,
    t."tenant_id",
    'CN01',
    'Chi nhánh trung tâm',
    true,
    true,
    NOW(),
    NOW()
FROM "tenants" t
ON CONFLICT ("branch_id") DO NOTHING;

-- Provision the default cash fund (quỹ tiền mặt) per tenant.
INSERT INTO "cash_accounts" (
    "cash_account_id", "tenant_id", "code", "name", "kind", "branch_id",
    "is_default", "is_active", "created_at", "updated_at"
)
SELECT
    md5(t."tenant_id" || '|default-cash-account')::uuid::text,
    t."tenant_id",
    'QUY-TIENMAT',
    'Quỹ tiền mặt',
    'CASH',
    md5(t."tenant_id" || '|default-branch')::uuid::text,
    true,
    true,
    NOW(),
    NOW()
FROM "tenants" t
ON CONFLICT ("cash_account_id") DO NOTHING;
-- Promote every existing bank account to its own BANK fund, numbered per
-- tenant so the generated codes stay unique.
INSERT INTO "cash_accounts" (
    "cash_account_id", "tenant_id", "code", "name", "kind", "branch_id",
    "bank_account_id", "is_default", "is_active", "created_at", "updated_at"
)
SELECT
    md5(b."bank_account_id" || '|cash-account')::uuid::text,
    b."tenant_id",
    'QUY-NH-' || LPAD(
        (ROW_NUMBER() OVER (PARTITION BY b."tenant_id" ORDER BY b."created_at", b."bank_account_id"))::text,
        2, '0'
    ),
    'Quỹ ' || b."bank_name" || ' - ' || b."account_number",
    'BANK',
    md5(b."tenant_id" || '|default-branch')::uuid::text,
    b."bank_account_id",
    false,
    b."is_active",
    NOW(),
    NOW()
FROM "bank_accounts" b
ON CONFLICT ("cash_account_id") DO NOTHING;

-- Backfill: a movement that names a bank account belongs to that bank fund,
-- everything else lands in the tenant's default cash fund.
UPDATE "cash_transactions" t
SET "cash_account_id" = md5(t."bank_account_id" || '|cash-account')::uuid::text
WHERE t."cash_account_id" IS NULL
  AND t."bank_account_id" IS NOT NULL;

UPDATE "cash_transactions" t
SET "cash_account_id" = md5(t."tenant_id" || '|default-cash-account')::uuid::text
WHERE t."cash_account_id" IS NULL;

-- Inherit the branch from the fund the row was just assigned to.
UPDATE "cash_transactions" t
SET "branch_id" = c."branch_id"
FROM "cash_accounts" c
WHERE c."cash_account_id" = t."cash_account_id"
  AND t."branch_id" IS NULL;
-- Legacy voids were written as a free-text "Reversal of <code>" row with no
-- link back to the original. Recover the link so the new void semantics (a
-- cancelled row plus its reversing row netting to zero) can be audited.
UPDATE "cash_transactions" r
SET "reversal_of_id" = o."txn_id"
FROM "cash_transactions" o
WHERE r."reversal_of_id" IS NULL
  AND r."txn_id" <> o."txn_id"
  AND r."tenant_id" = o."tenant_id"
  AND o."cancelled" = true
  AND r."note" LIKE 'Reversal of ' || o."code" || ':%';

UPDATE "cash_transactions" o
SET "voided_at" = r."created_at",
    "voided_by" = 'system',
    "void_reason" = 'Backfilled from legacy reversal'
FROM "cash_transactions" r
WHERE r."reversal_of_id" = o."txn_id"
  AND o."voided_at" IS NULL;

-- Per-fund sequence and running balance. Both the cancelled original and its
-- reversal are included: summing every row is exactly what makes a voided
-- pair net to zero.
WITH ordered AS (
    SELECT
        "txn_id",
        ROW_NUMBER() OVER (
            PARTITION BY "cash_account_id"
            ORDER BY "txn_date", "created_at", "txn_id"
        ) AS "rn",
        SUM(CASE WHEN "type" = 'RECEIPT' THEN "amount" ELSE -"amount" END) OVER (
            PARTITION BY "cash_account_id"
            ORDER BY "txn_date", "created_at", "txn_id"
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS "running"
    FROM "cash_transactions"
    WHERE "cash_account_id" IS NOT NULL
)
UPDATE "cash_transactions" t
SET "seq" = o."rn",
    "balance_after" = o."running"
FROM ordered o
WHERE o."txn_id" = t."txn_id";
-- The old code index was not unique and the old generator read-then-wrote, so
-- concurrent saves could mint the same number. Suffix the losers with a slice
-- of their own txn_id (unique by construction) before enforcing uniqueness.
WITH dupes AS (
    SELECT
        "txn_id",
        "code",
        ROW_NUMBER() OVER (
            PARTITION BY "tenant_id", "code"
            ORDER BY "created_at", "txn_id"
        ) AS "rn"
    FROM "cash_transactions"
)
UPDATE "cash_transactions" t
SET "code" = d."code" || '-D' || SUBSTRING(REPLACE(d."txn_id", '-', '') FROM 1 FOR 8)
FROM dupes d
WHERE d."txn_id" = t."txn_id"
  AND d."rn" > 1;

-- Seed the gapless counters from the highest number already issued per
-- PT-YYYYMMDD / PC-YYYYMMDD key, so numbering continues instead of colliding.
INSERT INTO "document_counters" ("counter_id", "tenant_id", "key", "value", "updated_at")
SELECT
    md5(s."tenant_id" || '|' || s."key")::uuid::text,
    s."tenant_id",
    s."key",
    s."max_seq",
    NOW()
FROM (
    SELECT
        "tenant_id",
        SUBSTRING("code" FROM 1 FOR 11) AS "key",
        MAX(SPLIT_PART("code", '-', 3)::int) AS "max_seq"
    FROM "cash_transactions"
    WHERE "code" ~ '^(PT|PC)-[0-9]{8}-[0-9]+'
    GROUP BY 1, 2
) s
ON CONFLICT ("counter_id") DO NOTHING;
-- CreateIndex
CREATE UNIQUE INDEX "branches_tenant_id_code_key" ON "branches"("tenant_id", "code");
CREATE INDEX "branches_tenant_id_idx" ON "branches"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_accounts_tenant_id_code_key" ON "cash_accounts"("tenant_id", "code");
CREATE INDEX "cash_accounts_tenant_id_kind_idx" ON "cash_accounts"("tenant_id", "kind");
CREATE INDEX "cash_accounts_tenant_id_branch_id_idx" ON "cash_accounts"("tenant_id", "branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_gl_mappings_tenant_id_category_key" ON "cash_gl_mappings"("tenant_id", "category");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_periods_tenant_id_period_start_key" ON "accounting_periods"("tenant_id", "period_start");
CREATE INDEX "accounting_periods_tenant_id_period_start_period_end_idx" ON "accounting_periods"("tenant_id", "period_start", "period_end");

-- CreateIndex
CREATE UNIQUE INDEX "document_counters_tenant_id_key_key" ON "document_counters"("tenant_id", "key");

-- DropIndex: replaced by the unique index below.
DROP INDEX IF EXISTS "cash_transactions_tenant_id_code_idx";

-- CreateIndex
CREATE UNIQUE INDEX "cash_transactions_tenant_id_code_key" ON "cash_transactions"("tenant_id", "code");
CREATE UNIQUE INDEX "cash_transactions_cash_account_id_seq_key" ON "cash_transactions"("cash_account_id", "seq");
CREATE INDEX "cash_transactions_tenant_id_cash_account_id_txn_date_idx" ON "cash_transactions"("tenant_id", "cash_account_id", "txn_date");
CREATE INDEX "cash_transactions_tenant_id_branch_id_txn_date_idx" ON "cash_transactions"("tenant_id", "branch_id", "txn_date");
CREATE INDEX "cash_transactions_tenant_id_transfer_group_id_idx" ON "cash_transactions"("tenant_id", "transfer_group_id");
CREATE INDEX "cash_transactions_reversal_of_id_idx" ON "cash_transactions"("reversal_of_id");

-- CreateIndex
CREATE INDEX "journal_entries_tenant_id_source_type_source_id_idx" ON "journal_entries"("tenant_id", "source_type", "source_id");
-- AddForeignKey
ALTER TABLE "branches" ADD CONSTRAINT "branches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_accounts" ADD CONSTRAINT "cash_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cash_accounts" ADD CONSTRAINT "cash_accounts_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "cash_accounts" ADD CONSTRAINT "cash_accounts_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("bank_account_id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "cash_accounts" ADD CONSTRAINT "cash_accounts_gl_account_id_fkey" FOREIGN KEY ("gl_account_id") REFERENCES "gl_accounts"("account_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_gl_mappings" ADD CONSTRAINT "cash_gl_mappings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cash_gl_mappings" ADD CONSTRAINT "cash_gl_mappings_gl_account_id_fkey" FOREIGN KEY ("gl_account_id") REFERENCES "gl_accounts"("account_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_counters" ADD CONSTRAINT "document_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_cash_account_id_fkey" FOREIGN KEY ("cash_account_id") REFERENCES "cash_accounts"("cash_account_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("journal_id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_reversal_of_id_fkey" FOREIGN KEY ("reversal_of_id") REFERENCES "cash_transactions"("txn_id") ON DELETE SET NULL ON UPDATE CASCADE;
