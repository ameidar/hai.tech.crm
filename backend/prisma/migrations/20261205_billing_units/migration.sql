-- Billing units: bill institutional_fixed clients per unit (academic hour / hour / 75 min / ...)
-- instead of per meeting. Additive only — nullable columns, no defaults; existing cycles keep
-- billing per meeting (no unit price set = unchanged behavior).
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "billing_unit_label" TEXT;
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "billing_unit_minutes" INTEGER;
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "billing_unit_price" DECIMAL(10,2);
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "billing_units_per_meeting" DECIMAL(10,2);
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "billing_units" DECIMAL(10,2);
