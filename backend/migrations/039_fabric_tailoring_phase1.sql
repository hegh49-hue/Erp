-- Fabric/tailoring store ("أقمشة وتفصيل"), Phase 1 (fabric inventory + POS). The user's own
-- scope clarification: this shop sells ready fabric by roll/meter and tailors garments to each
-- customer's own measurements — it never holds a ready-made-garment size matrix in inventory.
-- Almost everything this phase needs already exists from the common-foundations initiative:
-- units/fractional qty + conversions (متر/سم/رول already seeded, migration 035), fabric
-- custom fields (color/width/composition/origin, already seeded, migration 035), item
-- variants via parent_item_id (migration 035), price lists with qty-break auto-apply
-- (migration 035), and roll-level remaining-length tracking via the existing generic
-- item_batches table (migration 035) + services/units.js's receiveBatch/deductFromBatch/
-- pickFefoBatch (a roll's batch_no = roll number, original_qty/remaining_qty = original/
-- remaining length, lot_number = dye lot — all reused as-is, zero new columns needed there).
--
-- This migration only adds the two integration gaps investigation found:
-- 1) Purchase invoices had no way to receive a line directly into a NEW batch/roll (the only
--    existing batch-receiving path was routes/units.js's standalone admin tool, which posts
--    its own ad-hoc opening-balance-style journal entry — wrong for a real supplier purchase).
--    These three nullable columns let a purchase-invoice line optionally specify a roll to
--    create on posting; see routes/purchaseInvoices.js's posting loop, which now calls the
--    exact same services/units.js receiveBatch() the admin tool uses, but folds the receipt
--    into the invoice's own existing consolidated AP journal entry instead of posting a
--    second, separate one.
-- 2) No invoice line recorded WHICH price list resolved its price, so a "wholesale vs retail
--    sales" report had nothing to group by. Purely additive/display — never fed back into any
--    costing or tax calculation.
ALTER TABLE purchase_invoice_lines ADD COLUMN batch_no text;
ALTER TABLE purchase_invoice_lines ADD COLUMN lot_number text;
ALTER TABLE purchase_invoice_lines ADD COLUMN expiry_date date;
-- Set at posting time to the item_batches row actually created for this line, so cancelling
-- the invoice later can deduct from (and correctly deplete/retire) that exact roll instead of
-- a generic non-batch stock issue that would leave a phantom, never-depleted batch behind.
ALTER TABLE purchase_invoice_lines ADD COLUMN created_batch_id uuid REFERENCES item_batches(id);

ALTER TABLE pos_invoice_lines ADD COLUMN price_list_id uuid REFERENCES price_lists(id);
