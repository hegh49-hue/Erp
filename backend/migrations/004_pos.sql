-- POS module, re-pointed at the real items/warehouses catalog instead of an in-memory qty field.
-- SQLite port note: warehouse_id is nullable from the start (an all-service-items invoice has
-- none to deduct from) rather than being loosened later via ALTER COLUMN, which SQLite can't do
-- — see 006_pos_optional_warehouse.sql's (now empty) stub. CREATE SEQUENCE has no SQLite
-- equivalent, so invoice numbering uses a tiny single-row counter table instead (see
-- seq_counters below and its use in src/routes/pos.js), incremented inside the same
-- transaction as the invoice insert — SQLite's whole-database write locking makes this exactly
-- as gap-free and race-free as a real sequence would be for this single-connection app.
CREATE TABLE pos_invoices (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  warehouse_id uuid REFERENCES subledger_entities(id),
  cashier_id uuid NOT NULL REFERENCES subledger_entities(id),
  order_type text NOT NULL DEFAULT 'محلي',
  order_source text NOT NULL DEFAULT 'محلي',
  pay_method_label text NOT NULL,
  pay_account_id uuid NOT NULL REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  subtotal numeric(18,2) NOT NULL,
  vat numeric(18,2) NOT NULL,
  total numeric(18,2) NOT NULL,
  cogs_total numeric(18,2) NOT NULL DEFAULT 0,
  qr_base64 text,
  journal_entry_id uuid REFERENCES journal_entries(id),
  cogs_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE pos_invoice_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  invoice_id uuid NOT NULL REFERENCES pos_invoices(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,2) NOT NULL,
  taxable boolean NOT NULL DEFAULT true,
  unit_cost numeric(18,4) NOT NULL DEFAULT 0
);

CREATE TABLE seq_counters (
  name text PRIMARY KEY,
  value integer NOT NULL DEFAULT 0
);
INSERT INTO seq_counters (name, value) VALUES ('pos_invoice_seq', 0);
