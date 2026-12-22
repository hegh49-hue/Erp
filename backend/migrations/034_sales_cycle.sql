-- Full customer-side sales documentary cycle, mirroring migration 033's purchasing cycle:
-- quote for customer -> sales order -> sales invoice -> sales return -> customer receipt
-- voucher. Unlike the purchasing cycle, "فاتورة المبيعات" and "مردود المبيعات" are NOT new
-- tables — they ARE the existing pos_invoices/pos_invoice_lines (doc_type 'sale'/'credit_note'),
-- which already fully implement ZATCA Phase-1 simplified QR, the full-tax-invoice distinction,
-- sequential numbering, COGS posting and customer AR linkage (see routes/pos.js). Rebuilding
-- that as a second, parallel invoice table would duplicate working, already-shipped logic and
-- fragment numbering/reporting — exactly what this phase's own instructions said not to do.
-- Only the two new preliminary documents (quote, order) get their own tables here, plus the
-- customer-side payment-allocation table and a few small additive columns on pos_invoices.

-- ---------- عرض سعر للعميل ----------
CREATE TABLE sales_quotes (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  quote_date date NOT NULL,
  valid_until date,
  warehouse_id uuid REFERENCES subledger_entities(id),
  discount_percent numeric(6,3) NOT NULL DEFAULT 0,
  subtotal numeric(18,2) NOT NULL DEFAULT 0,
  tax_total numeric(18,2) NOT NULL DEFAULT 0,
  total numeric(18,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'converted', 'cancelled')),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE sales_quote_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  quote_id uuid NOT NULL REFERENCES sales_quotes(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,4) NOT NULL DEFAULT 0,
  discount_percent numeric(6,3) NOT NULL DEFAULT 0,
  tax_status text NOT NULL DEFAULT 'subject' CHECK (tax_status IN ('subject', 'zero_rated', 'exempt')),
  line_subtotal numeric(18,2) NOT NULL DEFAULT 0,
  line_tax numeric(18,2) NOT NULL DEFAULT 0,
  line_total numeric(18,2) NOT NULL DEFAULT 0
);
CREATE INDEX idx_sales_quote_lines_quote ON sales_quote_lines(quote_id);

-- ---------- أمر البيع ----------
-- reserve_stock is informational only: this app's inventory engine has no "reserved / held"
-- quantity concept (only on-hand balances), so ticking it does NOT actually withhold stock from
-- being sold elsewhere — it only flags intent on the order for the counter staff. Disclosed as
-- such rather than faking a reservation that wouldn't actually hold anything back.
CREATE TABLE sales_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  order_date date NOT NULL,
  expected_delivery_date date,
  warehouse_id uuid REFERENCES subledger_entities(id),
  reserve_stock boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'partially_invoiced', 'invoiced', 'cancelled')),
  note text,
  source_quote_id uuid REFERENCES sales_quotes(id),
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE sales_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  order_id uuid NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,4) NOT NULL DEFAULT 0,
  discount_percent numeric(6,3) NOT NULL DEFAULT 0,
  tax_status text NOT NULL DEFAULT 'subject' CHECK (tax_status IN ('subject', 'zero_rated', 'exempt')),
  line_subtotal numeric(18,2) NOT NULL DEFAULT 0,
  line_tax numeric(18,2) NOT NULL DEFAULT 0,
  line_total numeric(18,2) NOT NULL DEFAULT 0,
  invoiced_qty numeric(18,4) NOT NULL DEFAULT 0
);
CREATE INDEX idx_sales_order_lines_order ON sales_order_lines(order_id);

-- ---------- سند قبض من العميل (تخصيص على فواتير محددة) ----------
-- Mirrors supplier_payment_allocations (migration 033) exactly, pointed at pos_invoices instead
-- of purchase_invoices — no invoice-level receipt allocation existed anywhere before this.
CREATE TABLE customer_receipt_allocations (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES pos_invoices(id),
  allocated_amount numeric(18,2) NOT NULL CHECK (allocated_amount > 0),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_customer_receipt_alloc_entry ON customer_receipt_allocations(journal_entry_id);
CREATE INDEX idx_customer_receipt_alloc_invoice ON customer_receipt_allocations(invoice_id);

-- ---------- مرفقات موحّدة لعروض الأسعار وأوامر البيع ----------
-- Separate from purchasing_attachments (whose doc_type CHECK is hardcoded to the six purchasing
-- document types — not safely alterable in SQLite without a full table rebuild). pos_invoices'
-- own sale/credit-note rows don't get attachments here; they predate this feature and have no
-- natural place for it without their own migration, which is out of scope for this addition.
CREATE TABLE sales_attachments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_type text NOT NULL CHECK (doc_type IN ('sales_quote', 'sales_order')),
  doc_id uuid NOT NULL,
  file_name text NOT NULL,
  file_data text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  uploaded_by uuid REFERENCES users(id)
);
CREATE INDEX idx_sales_attachments_doc ON sales_attachments(doc_type, doc_id);

-- ---------- small additive columns on the existing pos_invoices table ----------
-- source_order_id: links an invoice back to the sales order it was generated from (NULL for a
-- plain till sale, which is the overwhelming majority of rows and stays completely unaffected).
ALTER TABLE pos_invoices ADD COLUMN source_order_id uuid REFERENCES sales_orders(id);
-- due_date: populated only for credit-customer sales, from the customer's own extra.paymentTerms
-- at sale time (same cash/net30/net60/net90 convention as suppliers) — needed for real due-date
-- AR aging, mirroring purchase_invoices.due_date from migration 033.
ALTER TABLE pos_invoices ADD COLUMN due_date date;
-- reason: a structured return reason for credit notes (previously only folded into the free-text
-- journal description) — nullable, NULL for ordinary sale rows.
ALTER TABLE pos_invoices ADD COLUMN return_reason text;
