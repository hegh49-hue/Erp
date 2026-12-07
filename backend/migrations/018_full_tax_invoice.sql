-- Minimum fields for a ZATCA "Tax Invoice" (not simplified) when the buyer is a
-- VAT-registered customer: a flag on the invoice, plus the buyer's own tax fields
-- (VAT number, trade name, CR number, detailed national address) live in the
-- existing subledger_entities.extra jsonb for customers, so no schema change is
-- needed there.
ALTER TABLE pos_invoices ADD COLUMN is_full_tax_invoice boolean NOT NULL DEFAULT false;
