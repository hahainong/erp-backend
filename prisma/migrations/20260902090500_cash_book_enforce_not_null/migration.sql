-- Cash book (Sổ quỹ), step 2 of 2: enforce the invariants.
--
-- Run only after 20260902090000_add_cash_book_funds has been applied and its
-- backfill verified in every environment (ARCHITECTURE.md → Migration safety:
-- nullable → backfill → NOT NULL in a follow-up migration).

-- Defensive re-provisioning: any tenant created between the two migrations
-- still gets a default branch and fund, so the NOT NULL below cannot fail on
-- freshly inserted rows.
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

-- Re-run the backfill for anything inserted since step 1.
UPDATE "cash_transactions" t
SET "cash_account_id" = md5(t."bank_account_id" || '|cash-account')::uuid::text
WHERE t."cash_account_id" IS NULL
  AND t."bank_account_id" IS NOT NULL
  AND EXISTS (
      SELECT 1 FROM "cash_accounts" c
      WHERE c."cash_account_id" = md5(t."bank_account_id" || '|cash-account')::uuid::text
  );

UPDATE "cash_transactions" t
SET "cash_account_id" = md5(t."tenant_id" || '|default-cash-account')::uuid::text
WHERE t."cash_account_id" IS NULL;
UPDATE "cash_transactions" t
SET "branch_id" = c."branch_id"
FROM "cash_accounts" c
WHERE c."cash_account_id" = t."cash_account_id"
  AND t."branch_id" IS NULL;

-- Assign seq / balance_after to any row step 1 did not reach (it skipped rows
-- with a NULL fund, and rows inserted between the two migrations start at 0).
WITH ordered AS (
    SELECT
        "txn_id",
        "cash_account_id",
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
), stale AS (
    SELECT DISTINCT "cash_account_id"
    FROM "cash_transactions"
    WHERE "seq" = 0
)
UPDATE "cash_transactions" t
SET "seq" = o."rn",
    "balance_after" = o."running"
FROM ordered o, stale s
WHERE o."txn_id" = t."txn_id"
  AND o."cash_account_id" = s."cash_account_id";

-- AlterTable
ALTER TABLE "cash_transactions" ALTER COLUMN "cash_account_id" SET NOT NULL;

-- A movement always carries a positive amount; direction lives in `type`.
-- NOT VALID: enforced for every new row without re-scanning legacy history,
-- which may contain zero-amount rows from before this rule existed.
ALTER TABLE "cash_transactions"
    ADD CONSTRAINT "cash_transactions_amount_positive" CHECK ("amount" > 0) NOT VALID;

-- Sync the counters again so numbering issued between the two migrations is
-- reflected before the new generator takes over.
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
ON CONFLICT ("tenant_id", "key")
DO UPDATE SET "value" = GREATEST("document_counters"."value", EXCLUDED."value"), "updated_at" = NOW();
