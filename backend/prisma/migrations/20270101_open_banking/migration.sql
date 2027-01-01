-- Open Banking: agent-synced bank accounts and transactions from Morning MCP

CREATE TABLE "bank_accounts" (
    "id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ILS',
    "iban" TEXT,
    "account_name" TEXT,
    "closing_booked" DECIMAL(12,2),
    "interim_available" DECIMAL(12,2),
    "forward_available" DECIMAL(12,2),
    "credit_limit" DECIMAL(12,2),
    "balance_date" DATE,
    "last_sync_at" TIMESTAMP(3),
    "consent_id" TEXT,
    "consent_status" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "bank_transactions" (
    "id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "bank_account_id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "type" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'ILS',
    "booking_status" TEXT NOT NULL,
    "status" INTEGER NOT NULL DEFAULT 10,
    "classification" INTEGER DEFAULT 0,
    "value_date" DATE NOT NULL,
    "booking_date" DATE,
    "description" TEXT,
    "counterparty_name" TEXT,
    "counterparty_iban" TEXT,
    "document_id" TEXT,
    "billing_period_id" TEXT,
    "match_confidence" TEXT,
    "matched_at" TIMESTAMP(3),
    "matched_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bank_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "bank_accounts_external_id_key" ON "bank_accounts"("external_id");
CREATE UNIQUE INDEX "bank_transactions_external_id_key" ON "bank_transactions"("external_id");
CREATE INDEX "bank_transactions_value_date_idx" ON "bank_transactions"("value_date");
CREATE INDEX "bank_transactions_document_id_idx" ON "bank_transactions"("document_id");
CREATE INDEX "bank_transactions_bank_account_id_value_date_idx" ON "bank_transactions"("bank_account_id", "value_date");

ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_bank_account_id_fkey"
    FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_billing_period_id_fkey"
    FOREIGN KEY ("billing_period_id") REFERENCES "billing_periods"("id") ON DELETE SET NULL ON UPDATE CASCADE;
