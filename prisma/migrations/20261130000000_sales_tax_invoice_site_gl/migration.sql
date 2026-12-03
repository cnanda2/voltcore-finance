-- Sales tax invoices now carry a Site (and optional Job code) so the invoice
-- can post a Tally-style double-entry voucher to the General Ledger
-- (Dr Accounts Receivable / Cr Sales Revenue / Cr GST Payable). Posting is
-- skipped when no site is set, matching the GL helper's site requirement.
ALTER TABLE "SalesTaxInvoice" ADD COLUMN "siteId" INTEGER,
  ADD COLUMN "jobCode" TEXT;
