-- Line-wise RFQ award: management can give different lines to different
-- vendors, and the award raises one PO per vendor chosen. Each line records
-- the vendor that won it and the PO it went on.
ALTER TABLE "FinRFQ" ADD COLUMN "awardNote" TEXT;

ALTER TABLE "FinRFQLineItem" ADD COLUMN "awardedVendorId" INTEGER,
  ADD COLUMN "awardedPoId" INTEGER;
CREATE INDEX "FinRFQLineItem_awardedPoId_idx" ON "FinRFQLineItem"("awardedPoId");
ALTER TABLE "FinRFQLineItem" ADD CONSTRAINT "FinRFQLineItem_awardedPoId_fkey"
  FOREIGN KEY ("awardedPoId") REFERENCES "FinPurchaseOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill POs raised from an RFQ before this change: each line goes to the
-- PO whose vendor priced it. If several such POs exist, the oldest one wins.
UPDATE "FinRFQLineItem" li
SET "awardedVendorId" = m."vendorId",
    "awardedPoId" = m."poId"
FROM (
  SELECT DISTINCT ON (l."id") l."id" AS "lineId", po."id" AS "poId", po."vendorId"::int AS "vendorId"
  FROM "FinRFQLineItem" l
  JOIN "FinPurchaseOrder" po ON po."rfqId" = l."rfqId" AND po."vendorId" ~ '^[0-9]+$'
  JOIN "FinRFQBid" b ON b."rfqId" = l."rfqId" AND b."lineItemId" = l."id"
                    AND b."vendorId" = po."vendorId"::int AND b."unitPrice" > 0
  ORDER BY l."id", po."id"
) m
WHERE li."id" = m."lineId" AND li."awardedPoId" IS NULL;
