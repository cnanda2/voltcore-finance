-- RFQ award integrity.
-- 1. A PO raised by awarding an RFQ now records which RFQ it came from,
--    replacing the old "descriptionOfWork starts with the RFQ No" text match.
ALTER TABLE "FinPurchaseOrder" ADD COLUMN "rfqId" INTEGER;
CREATE INDEX "FinPurchaseOrder_rfqId_idx" ON "FinPurchaseOrder"("rfqId");
ALTER TABLE "FinPurchaseOrder" ADD CONSTRAINT "FinPurchaseOrder_rfqId_fkey"
  FOREIGN KEY ("rfqId") REFERENCES "FinRFQ"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill the link for POs raised from an RFQ before this column existed.
UPDATE "FinPurchaseOrder" po
SET "rfqId" = r."id"
FROM "FinRFQ" r
WHERE po."rfqId" IS NULL
  AND po."descriptionOfWork" LIKE r."rfqNo" || ' — %';

-- 2. One bid per vendor per line item. Keep the newest row of any duplicate.
DELETE FROM "FinRFQBid" b
USING "FinRFQBid" newer
WHERE b."rfqId" = newer."rfqId"
  AND b."vendorId" = newer."vendorId"
  AND b."lineItemId" = newer."lineItemId"
  AND b."id" < newer."id";
CREATE UNIQUE INDEX "FinRFQBid_rfqId_vendorId_lineItemId_key"
  ON "FinRFQBid"("rfqId", "vendorId", "lineItemId");
