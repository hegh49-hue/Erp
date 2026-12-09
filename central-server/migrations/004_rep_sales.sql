-- Rep sales invoices (point 3) — cash or on-credit against the بقالة's account, with a real
-- ZATCA Phase-1 QR exactly like the desktop POS (src/routes/sales.js re-derives the same
-- TLV/QR code, kept as its own small copy rather than a shared package across two otherwise
-- fully independent deployable servers).
CREATE TABLE rep_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text UNIQUE NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  rep_user_id uuid NOT NULL REFERENCES users(id),
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  customer_id uuid NOT NULL REFERENCES subledger_entities(id),
  pay_method text NOT NULL CHECK (pay_method IN ('cash','credit')),
  is_full_tax_invoice boolean NOT NULL DEFAULT false,
  subtotal numeric(18,2) NOT NULL,
  vat numeric(18,2) NOT NULL,
  total numeric(18,2) NOT NULL,
  cogs_total numeric(18,2) NOT NULL DEFAULT 0,
  qr_base64 text,
  journal_entry_id uuid REFERENCES journal_entries(id),
  cogs_entry_id uuid REFERENCES journal_entries(id),
  -- Set once a credit-note (point 5, a later phase) reverses this invoice; kept here now so
  -- that phase's migration only needs to ADD the credit_notes table, not touch this one.
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_rep_invoices_rep ON rep_invoices(rep_user_id);
CREATE INDEX idx_rep_invoices_customer ON rep_invoices(customer_id);

CREATE TABLE rep_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES rep_invoices(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,2) NOT NULL,
  taxable boolean NOT NULL DEFAULT true,
  unit_cost numeric(18,4) NOT NULL DEFAULT 0
);

-- Collections from a بقالة (point 4): cash in the rep's own cashbox, or a bank transfer
-- straight to the company (no cashbox entity involved). Applying to specific invoices is
-- optional — any unapplied amount is still a valid payment, just a general credit against
-- the customer's account rather than tied to one invoice.
CREATE TABLE rep_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text UNIQUE NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  rep_user_id uuid NOT NULL REFERENCES users(id),
  customer_id uuid NOT NULL REFERENCES subledger_entities(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cash','transfer')),
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_rep_receipts_customer ON rep_receipts(customer_id);

CREATE TABLE rep_receipt_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES rep_receipts(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES rep_invoices(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0)
);
