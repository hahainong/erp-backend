-- CreateEnum
CREATE TYPE "CashTxnType" AS ENUM ('RECEIPT', 'PAYMENT');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'CARD');

-- CreateEnum
CREATE TYPE "CashCategory" AS ENUM ('sales_receipt', 'customer_refund_in', 'supplier_refund_in', 'loan_in', 'capital_in', 'other_receipt', 'purchase_payment', 'salary_payment', 'rent_payment', 'utility_payment', 'transport_payment', 'marketing_payment', 'customer_refund_out', 'loan_repayment', 'other_payment');

-- CreateTable
CREATE TABLE "bank_accounts" (
    "bank_account_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_holder" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("bank_account_id")
);

-- CreateTable
CREATE TABLE "cash_transactions" (
    "txn_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" "CashTxnType" NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "category" "CashCategory" NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "ref_type" TEXT,
    "ref_id" TEXT,
    "customer_id" TEXT,
    "supplier_id" TEXT,
    "user_id" TEXT,
    "bank_account_id" TEXT,
    "note" TEXT,
    "txn_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_transactions_pkey" PRIMARY KEY ("txn_id")
);

-- CreateTable
CREATE TABLE "commission_tiers" (
    "tier_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "min_revenue" DECIMAL(18,4) NOT NULL,
    "max_revenue" DECIMAL(18,4),
    "rate" DECIMAL(5,4) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_tiers_pkey" PRIMARY KEY ("tier_id")
);

-- CreateIndex
CREATE INDEX "bank_accounts_tenant_id_idx" ON "bank_accounts"("tenant_id");

-- CreateIndex
CREATE INDEX "cash_transactions_tenant_id_txn_date_idx" ON "cash_transactions"("tenant_id", "txn_date");

-- CreateIndex
CREATE INDEX "cash_transactions_tenant_id_type_idx" ON "cash_transactions"("tenant_id", "type");

-- CreateIndex
CREATE INDEX "cash_transactions_tenant_id_ref_id_idx" ON "cash_transactions"("tenant_id", "ref_id");

-- CreateIndex
CREATE INDEX "cash_transactions_tenant_id_code_idx" ON "cash_transactions"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "commission_tiers_tenant_id_idx" ON "commission_tiers"("tenant_id");

-- AddForeignKey
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("customer_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("supplier_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("bank_account_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_tiers" ADD CONSTRAINT "commission_tiers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;
