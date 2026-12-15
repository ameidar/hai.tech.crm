-- Monthly freelancer payment-request flow (invoice request → Morning invoice check → gap/deferral).
-- Additive only: new table, no changes to existing tables/rows.
CREATE TABLE IF NOT EXISTS "freelancer_payment_requests" (
    "id" TEXT NOT NULL,
    "instructor_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "crm_amount" DECIMAL(12,2),
    "invoice_amount" DECIMAL(12,2),
    "invoice_amount_exclude_vat" DECIMAL(12,2),
    "invoice_expense_id" TEXT,
    "invoice_expense_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "under_billed" BOOLEAN NOT NULL DEFAULT false,
    "requested_at" TIMESTAMP(3),
    "invoice_found_at" TIMESTAMP(3),
    "gap_notified_at" TIMESTAMP(3),
    "deferred_at" TIMESTAMP(3),
    "matched_at" TIMESTAMP(3),
    "missing_reminded_at" TIMESTAMP(3),
    "last_check_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "freelancer_payment_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "freelancer_payment_requests_instructor_id_month_key"
    ON "freelancer_payment_requests"("instructor_id", "month");
CREATE INDEX IF NOT EXISTS "freelancer_payment_requests_month_status_idx"
    ON "freelancer_payment_requests"("month", "status");
ALTER TABLE "freelancer_payment_requests" ADD CONSTRAINT "freelancer_payment_requests_instructor_id_fkey"
    FOREIGN KEY ("instructor_id") REFERENCES "instructors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
