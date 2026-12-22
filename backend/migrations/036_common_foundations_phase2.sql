-- Common-foundations initiative, Phase 2: batches/lots (FEFO + expiry blocking + alerts),
-- serial numbers, real stock reservation (vs. Phase 1's informational-only sales_orders.
-- reserve_stock), and waste/spoilage documents. Everything additive/nullable, or a brand new
-- table — no existing column, CHECK, or query changes meaning.
--
-- Reuse notes (per the investigation that preceded this phase):
-- - item_batches (migration 035) already has lot_number/expiry_date/original_qty/
--   remaining_qty — exactly what batch/lot tracking and roll/partial-unit tracking both need.
--   Nothing added to that table here; only read differently (FEFO order, expiry checks).
-- - items.uses_batches (migration 035) is already the per-item "batch tracking optional" flag
--   the spec asks for — reused as-is, no new column for that.
-- - stock_counts/stock_count_lines posting (routes/inventory.js) already posts a correct
--   variance journal entry against account 5900 — reused as-is; "fast stocktake-variance
--   flow" is a frontend-only improvement in this phase, not a new backend mechanism.
-- - Waste postings reuse account 5900's sibling pattern via a NEW account (5950) — 5900
--   ("فروقات وتسويات المخزون") is a general count/manual-adjustment variance account already
--   in active use; a deliberate waste/spoilage/samples EVENT is a different thing from a
--   discovered count variance, so it gets its own account rather than overloading 5900's
--   existing meaning. No other candidate account existed (checked the full chart first).
-- - Waste stock issues are posted as ordinary stock_moves with move_type='adjustment_out'
--   (already in that column's CHECK list since migration 003) — SQLite can't add a new CHECK
--   value without a full table rebuild, and 'adjustment_out' already means exactly "a
--   decrease adjustment outside normal sales/transfers", which a waste issue is. The waste
--   document's own id (ref_type/ref_id) is what actually distinguishes "why", not the move
--   type.

-- ---------------------------------------------------------------------------------------
-- 1) Batches/lots: per-item expiry alert override + company-wide default. FEFO ordering and
-- expired-batch blocking are pure read-time logic (services/batches.js) — no schema needed
-- for those.
ALTER TABLE items ADD COLUMN expiry_alert_days integer;
ALTER TABLE companies ADD COLUMN default_expiry_alert_days integer NOT NULL DEFAULT 30;

-- ---------------------------------------------------------------------------------------
-- 2) Serial numbers: optional per item (tires, devices, warranted parts). One row per
-- physical unit — registered at purchase/receipt, linked to the invoice line that sold it.
ALTER TABLE items ADD COLUMN tracks_serials boolean NOT NULL DEFAULT false;

CREATE TABLE item_serials (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  serial_no text NOT NULL,
  warehouse_id uuid REFERENCES subledger_entities(id),
  batch_id uuid REFERENCES item_batches(id),
  status text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','sold','returned')),
  purchase_date date,
  warranty_until date,
  sold_invoice_line_id uuid,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (item_id, serial_no)
);
CREATE INDEX idx_item_serials_serial ON item_serials(serial_no);
CREATE INDEX idx_item_serials_status ON item_serials(item_id, warehouse_id, status);

-- Additive link from the one place serials get sold — pos_invoice_lines (POS checkout and
-- every admin-facing sales-invoice screen reuse the exact same table, see posCheckout.js).
ALTER TABLE pos_invoice_lines ADD COLUMN serial_id uuid REFERENCES item_serials(id);

-- ---------------------------------------------------------------------------------------
-- 3) Real stock reservation. sales_orders.reserve_stock (migration 034) stays exactly as
-- disclosed (a plain flag with no enforcement) — this is the NEW mechanism that actually
-- withholds stock, deliberately a separate table from the pre-existing "reservations"
-- feature (migration 020, table/event bookings with deposits — an unrelated domain that
-- happens to share the English word). "Available" is always computed as
-- stock_balances.qty - (sum of this item+warehouse's active reservations), never stored
-- redundantly, so it can never drift out of sync with the reservations actually held.
ALTER TABLE companies ADD COLUMN reservation_default_hold_hours integer NOT NULL DEFAULT 48;

CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE RESTRICT,
  batch_id uuid REFERENCES item_batches(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  held_for_entity_id uuid REFERENCES subledger_entities(id),
  source_type text NOT NULL DEFAULT 'manual',
  source_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','fulfilled','expired')),
  expires_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  released_at timestamptz
);
CREATE INDEX idx_stock_reservations_lookup ON stock_reservations(item_id, warehouse_id, status);
CREATE INDEX idx_stock_reservations_source ON stock_reservations(source_type, source_id);

-- ---------------------------------------------------------------------------------------
-- 4) Waste/adjustment documents: damage, spoilage, samples, or any other configurable
-- reason — distinct from a stock-count variance (routes/inventory.js's existing /counts
-- flow, unchanged) in that this is a deliberate recorded event, not a discovered difference.
CREATE TABLE waste_reasons (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  label text NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);
INSERT INTO waste_reasons (label) VALUES ('تالف'), ('عينات'), ('انتهاء صلاحية'), ('تسوية أخرى');

CREATE TABLE waste_documents (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_no text UNIQUE NOT NULL,
  doc_date date NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  reason_id uuid NOT NULL REFERENCES waste_reasons(id),
  note text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  posted_at timestamptz
);

CREATE TABLE waste_document_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_id uuid NOT NULL REFERENCES waste_documents(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  batch_id uuid REFERENCES item_batches(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18,4) NOT NULL DEFAULT 0,
  line_value numeric(18,2) NOT NULL DEFAULT 0
);

-- Numbered via the existing gapless-at-posting services/docNumbering.js (doc_seq_counters),
-- same mechanism the purchasing/sales cycle documents use — no separate counter needed.

-- New dedicated waste/spoilage expense account — see the header note on why 5900 isn't reused.
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('5950', 'هالك وتلف المخزون', 'expense', false, NULL, 'operating', NULL);
