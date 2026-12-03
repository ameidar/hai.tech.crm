-- Automatic travel per cycle: amount paid to the cycle's instructor per frontal work day.
-- Additive only (nullable column, no default) — existing rows are unaffected.
ALTER TABLE "cycles" ADD COLUMN IF NOT EXISTS "instructor_travel_per_day" DECIMAL(10,2);
