-- Institutional order lines (ordered billing units per unit type) + links from cycles/meetings.
-- Additive only: new table and nullable columns; existing data unchanged.
CREATE TABLE IF NOT EXISTS "institutional_order_lines" (
  "id" TEXT NOT NULL,
  "institutional_order_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "unit_minutes" INTEGER,
  "unit_price" DECIMAL(10,2) NOT NULL,
  "quantity" DECIMAL(10,2) NOT NULL,
  "notes" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "institutional_order_lines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "institutional_order_lines_institutional_order_id_idx" ON "institutional_order_lines"("institutional_order_id");
DO $$ BEGIN
  ALTER TABLE "institutional_order_lines" ADD CONSTRAINT "institutional_order_lines_institutional_order_id_fkey"
    FOREIGN KEY ("institutional_order_id") REFERENCES "institutional_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "order_line_id" TEXT;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "order_line_id" TEXT;
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "billing_unit_price" DECIMAL(10,2);
