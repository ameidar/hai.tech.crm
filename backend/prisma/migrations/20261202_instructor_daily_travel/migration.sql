-- Automatic daily travel for instructors: one travel payment per frontal work day.
-- Additive only (nullable column, no default) — existing rows are unaffected.
ALTER TABLE "instructors" ADD COLUMN IF NOT EXISTS "daily_travel" DECIMAL(10,2);
