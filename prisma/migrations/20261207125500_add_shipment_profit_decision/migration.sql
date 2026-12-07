-- AlterTable
ALTER TABLE "shipments" ADD COLUMN "profit_decision" VARCHAR(10);

-- Backfill existing Cancelled/Returned/RTO shipments as already decided ('zero')
UPDATE "shipments"
SET "profit_decision" = 'zero'
WHERE "profit_decision" IS NULL
  AND (
    LOWER("current_status") = 'cancelled'
    OR LOWER("current_status") = 'canceled'
    OR LOWER("current_status") = 'returned'
    OR LOWER("current_status") = 'rto'
    OR LOWER("current_status") LIKE '%cancel%'
    OR LOWER("current_status") LIKE '%return%'
    OR LOWER("current_status") LIKE 'rto%'
  );
