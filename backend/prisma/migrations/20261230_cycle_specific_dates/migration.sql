-- AlterTable: add specific_dates (JSONB array of date strings) to cycles.
-- When present, meeting generation uses these exact dates instead of weekly recurrence.
ALTER TABLE "cycles" ADD COLUMN "specific_dates" JSONB;
