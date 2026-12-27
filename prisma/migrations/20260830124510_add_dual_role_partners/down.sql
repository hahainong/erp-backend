-- ============================================================
-- ROLLBACK for 20260830124510_add_dual_role_partners
--
-- Prisma Migrate has no native `migrate down`, so this rollback is a
-- hand-maintained companion script. Apply it manually:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f prisma/migrations/20260830124510_add_dual_role_partners/down.sql
--   npx prisma migrate resolve --rolled-back 20260830124510_add_dual_role_partners
--
-- WARNING — this DROPS the debt sub-ledger and all netting records.
-- Nothing outside this migration reads those tables, and `customers` /
-- `suppliers` are restored to their exact pre-migration shape (only the
-- added `partner_id` column is removed), so no Sales/Purchasing data is
-- affected. Take a dump first if the ledger already holds live data.
-- ============================================================

-- Append-only guard
DROP TRIGGER IF EXISTS "partner_ledger_entries_no_update_delete" ON "partner_ledger_entries";
DROP FUNCTION IF EXISTS "partner_ledger_entries_append_only"();

-- Mapping columns on the untouched master-data tables
ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_partner_id_fkey";
ALTER TABLE "suppliers" DROP CONSTRAINT IF EXISTS "suppliers_partner_id_fkey";
DROP INDEX IF EXISTS "customers_partner_id_key";
DROP INDEX IF EXISTS "suppliers_partner_id_key";
ALTER TABLE "customers" DROP COLUMN IF EXISTS "partner_id";
ALTER TABLE "suppliers" DROP COLUMN IF EXISTS "partner_id";

-- Feature tables (children first)
DROP TABLE IF EXISTS "debt_netting_records";
DROP TABLE IF EXISTS "partner_ledger_entries";
DROP TABLE IF EXISTS "partners";

-- Enums
DROP TYPE IF EXISTS "DebtNettingStatus";
DROP TYPE IF EXISTS "LedgerSourceType";
DROP TYPE IF EXISTS "LedgerDirection";
DROP TYPE IF EXISTS "PartnerStatus";
