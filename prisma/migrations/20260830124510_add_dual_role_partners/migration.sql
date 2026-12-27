-- ============================================================
-- Dual-role partners (Đối tác vừa là Nhà cung cấp vừa là Khách hàng)
--
-- Strategy (option "a" — migrate thật, non-destructive):
--   1. Create `partners` as the unified counterparty identity.
--   2. Add a nullable mapping column `partner_id` to `customers` and
--      `suppliers`. Every existing FK (sales_invoices.customer_id,
--      purchase_invoices.supplier_id, cash_transactions.*, …) is LEFT
--      UNTOUCHED — Sales/Purchasing keep working exactly as before.
--   3. Backfill one Partner per existing customer and per existing supplier.
--      Customers and suppliers are NOT auto-merged (no reliable key exists:
--      `customers`/`suppliers` have no tax_code and name matching is unsafe).
--      Merging a customer + supplier into one dual-role partner is an
--      explicit operator action: POST /api/v1/partners/:id/link
--   4. Create the append-only debt sub-ledger + netting records.
--
-- Rollback: see `down.sql` in this folder.
-- ============================================================

-- CreateEnum
CREATE TYPE "PartnerStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "LedgerDirection" AS ENUM ('RECEIVABLE', 'PAYABLE');

-- CreateEnum
CREATE TYPE "LedgerSourceType" AS ENUM ('SALES_INVOICE', 'PURCHASE_INVOICE', 'PAYMENT', 'RECEIPT', 'NETTING', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "DebtNettingStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'CANCELLED');

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "partner_id" TEXT;

-- AlterTable
ALTER TABLE "suppliers" ADD COLUMN     "partner_id" TEXT;

-- CreateTable
CREATE TABLE "partners" (
    "partner_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tax_code" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "is_customer" BOOLEAN NOT NULL DEFAULT false,
    "is_supplier" BOOLEAN NOT NULL DEFAULT false,
    "customer_group_id" TEXT,
    "supplier_group_id" TEXT,
    "status" "PartnerStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partners_pkey" PRIMARY KEY ("partner_id")
);

-- CreateTable
CREATE TABLE "partner_ledger_entries" (
    "entry_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "direction" "LedgerDirection" NOT NULL,
    "source_type" "LedgerSourceType" NOT NULL,
    "source_id" TEXT,
    "amount" DECIMAL(18,4) NOT NULL,
    "balance_after" DECIMAL(18,4) NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,

    CONSTRAINT "partner_ledger_entries_pkey" PRIMARY KEY ("entry_id")
);

-- CreateTable
CREATE TABLE "debt_netting_records" (
    "netting_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "receivable_amount_used" DECIMAL(18,4) NOT NULL,
    "payable_amount_used" DECIMAL(18,4) NOT NULL,
    "netting_amount" DECIMAL(18,4) NOT NULL,
    "status" "DebtNettingStatus" NOT NULL DEFAULT 'CONFIRMED',
    "confirmed_by" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "attachment_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,

    CONSTRAINT "debt_netting_records_pkey" PRIMARY KEY ("netting_id")
);

-- CreateIndex
CREATE INDEX "partners_tenant_id_idx" ON "partners"("tenant_id");

-- CreateIndex
CREATE INDEX "partners_tenant_id_is_customer_idx" ON "partners"("tenant_id", "is_customer");

-- CreateIndex
CREATE INDEX "partners_tenant_id_is_supplier_idx" ON "partners"("tenant_id", "is_supplier");

-- CreateIndex
CREATE UNIQUE INDEX "partners_tenant_id_code_key" ON "partners"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "partner_ledger_entries_tenant_id_partner_id_direction_creat_idx" ON "partner_ledger_entries"("tenant_id", "partner_id", "direction", "created_at");

-- CreateIndex
CREATE INDEX "partner_ledger_entries_tenant_id_source_type_source_id_idx" ON "partner_ledger_entries"("tenant_id", "source_type", "source_id");

-- CreateIndex
CREATE INDEX "partner_ledger_entries_tenant_id_created_at_idx" ON "partner_ledger_entries"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "debt_netting_records_tenant_id_partner_id_idx" ON "debt_netting_records"("tenant_id", "partner_id");

-- CreateIndex
CREATE INDEX "debt_netting_records_tenant_id_created_at_idx" ON "debt_netting_records"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "debt_netting_records_tenant_id_created_by_idx" ON "debt_netting_records"("tenant_id", "created_by");

-- CreateIndex
CREATE UNIQUE INDEX "customers_partner_id_key" ON "customers"("partner_id");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_partner_id_key" ON "suppliers"("partner_id");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("partner_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("partner_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partners" ADD CONSTRAINT "partners_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_ledger_entries" ADD CONSTRAINT "partner_ledger_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_ledger_entries" ADD CONSTRAINT "partner_ledger_entries_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("partner_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_netting_records" ADD CONSTRAINT "debt_netting_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "debt_netting_records" ADD CONSTRAINT "debt_netting_records_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("partner_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================================================
-- Backfill — one Partner per existing customer / supplier
-- Deterministic ids (md5 of the source id) keep this block re-runnable.
-- ============================================================

-- Customers → partners (is_customer = true)
INSERT INTO "partners" (
    "partner_id", "tenant_id", "code", "name", "phone", "address",
    "is_customer", "is_supplier", "status", "created_at", "updated_at"
)
SELECT
    md5(c."customer_id" || '|customer')::uuid::text,
    c."tenant_id",
    'KH-' || LPAD(
        (ROW_NUMBER() OVER (PARTITION BY c."tenant_id" ORDER BY c."created_at", c."customer_id"))::text,
        6, '0'
    ),
    c."name",
    c."phone",
    c."address",
    TRUE,
    FALSE,
    (CASE WHEN c."is_active" THEN 'ACTIVE' ELSE 'INACTIVE' END)::"PartnerStatus",
    c."created_at",
    NOW()
FROM "customers" c
WHERE c."partner_id" IS NULL;

UPDATE "customers" c
SET "partner_id" = md5(c."customer_id" || '|customer')::uuid::text
WHERE c."partner_id" IS NULL;

-- Suppliers → partners (is_supplier = true)
INSERT INTO "partners" (
    "partner_id", "tenant_id", "code", "name", "phone", "address",
    "is_customer", "is_supplier", "status", "created_at", "updated_at"
)
SELECT
    md5(s."supplier_id" || '|supplier')::uuid::text,
    s."tenant_id",
    'NCC-' || LPAD(
        (ROW_NUMBER() OVER (PARTITION BY s."tenant_id" ORDER BY s."created_at", s."supplier_id"))::text,
        6, '0'
    ),
    s."name",
    s."phone",
    s."address",
    FALSE,
    TRUE,
    (CASE WHEN s."is_active" THEN 'ACTIVE' ELSE 'INACTIVE' END)::"PartnerStatus",
    s."created_at",
    NOW()
FROM "suppliers" s
WHERE s."partner_id" IS NULL;

UPDATE "suppliers" s
SET "partner_id" = md5(s."supplier_id" || '|supplier')::uuid::text
WHERE s."partner_id" IS NULL;

-- ============================================================
-- Append-only enforcement for the debt sub-ledger.
-- Guarantees at the DB level that no code path (application, script or
-- psql session) can mutate history: balances may only change by INSERT.
-- ============================================================
CREATE OR REPLACE FUNCTION "partner_ledger_entries_append_only"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'partner_ledger_entries is append-only: % is not allowed (entry_id=%)',
        TG_OP,
        COALESCE(OLD."entry_id", '?');
END;
$$;

CREATE TRIGGER "partner_ledger_entries_no_update_delete"
    BEFORE UPDATE OR DELETE ON "partner_ledger_entries"
    FOR EACH ROW
    EXECUTE FUNCTION "partner_ledger_entries_append_only"();
