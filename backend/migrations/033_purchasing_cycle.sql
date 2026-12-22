-- Full supplier-side purchasing document cycle: quote requests -> supplier quotes -> internal
-- purchase requisitions -> purchase orders -> purchase invoices -> purchase returns, plus
-- invoice-level supplier payment allocations. No preliminary document (quote/requisition/
-- order) ever posts a journal entry — only purchase_invoices and purchase_returns do, via the
-- existing postJournalEntry chokepoint (services/accounting.js), which already enforces fiscal
-- period locks and balance for free.
--
-- Document numbers are assigned at the moment that matters for each type (creation for the
-- preliminary documents — gaps there are normal and expected; POSTING for invoices/returns,
-- so a cancelled-before-posting draft never consumes a number and posted numbering stays
-- gapless), and are segmented by the CALENDAR YEAR of the document's own date rather than by
-- the optional fiscal-year feature (fiscal years are not required to exist in this app — see
-- services/fiscalPeriods.js's own backward-compatibility note — so numbering must not depend
-- on one being configured).
CREATE TABLE doc_seq_counters (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL,
  year_code text NOT NULL,
  value int NOT NULL DEFAULT 0,
  UNIQUE (name, year_code)
);

-- ---------- طلب عرض سعر وعروض أسعار الموردين ----------
CREATE TABLE purchase_quote_requests (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  request_date date NOT NULL,
  needed_by_date date,
  warehouse_id uuid REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'closed', 'cancelled')),
  note text,
  source_requisition_id uuid,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE purchase_quote_request_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  request_id uuid NOT NULL REFERENCES purchase_quote_requests(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  note text
);
CREATE INDEX idx_pqr_lines_request ON purchase_quote_request_lines(request_id);

-- One row per supplier's response to a quote request; its lines mirror the request's items
-- with that supplier's own price/discount/tax so every invited supplier can be compared
-- side by side for the same request.
CREATE TABLE supplier_quotes (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  request_id uuid NOT NULL REFERENCES purchase_quote_requests(id),
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  quote_date date NOT NULL,
  valid_until date,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'selected', 'rejected', 'converted')),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_supplier_quotes_request ON supplier_quotes(request_id);
CREATE TABLE supplier_quote_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  quote_id uuid NOT NULL REFERENCES supplier_quotes(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,4) NOT NULL DEFAULT 0,
  discount_percent numeric(6,3) NOT NULL DEFAULT 0,
  tax_status text NOT NULL DEFAULT 'subject' CHECK (tax_status IN ('subject', 'zero_rated', 'exempt')),
  line_subtotal numeric(18,2) NOT NULL DEFAULT 0,
  line_tax numeric(18,2) NOT NULL DEFAULT 0,
  line_total numeric(18,2) NOT NULL DEFAULT 0
);
CREATE INDEX idx_supplier_quote_lines_quote ON supplier_quote_lines(quote_id);

-- ---------- طلب الشراء الداخلي ----------
-- Deliberately a separate table/route from the existing purchase_requests (migration 014,
-- mounted at /api/purchase-requests) — that one is a free-text staff wish-list with no items,
-- quantities or approval-to-PO workflow; this is the real line-itemed internal requisition the
-- user asked for. Mounted at /api/purchase-requisitions to avoid any path collision.
CREATE TABLE purchase_requisitions (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  request_date date NOT NULL,
  needed_by_date date,
  warehouse_id uuid REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'converted', 'cancelled')),
  note text,
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE purchase_requisition_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  requisition_id uuid NOT NULL REFERENCES purchase_requisitions(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  note text
);
CREATE INDEX idx_requisition_lines_requisition ON purchase_requisition_lines(requisition_id);

-- ---------- أمر الشراء ----------
CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE NOT NULL,
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  order_date date NOT NULL,
  expected_date date,
  warehouse_id uuid REFERENCES subledger_entities(id),
  payment_terms text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'partially_invoiced', 'invoiced', 'cancelled')),
  note text,
  source_requisition_id uuid REFERENCES purchase_requisitions(id),
  source_quote_id uuid REFERENCES supplier_quotes(id),
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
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
CREATE INDEX idx_po_lines_order ON purchase_order_lines(order_id);

-- ---------- فاتورة المشتريات ----------
CREATE TABLE purchase_invoices (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE,                        -- assigned only at posting (see note above)
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  supplier_invoice_number text,
  supplier_invoice_date date,
  invoice_date date NOT NULL,
  -- invoice_date + the supplier's payment-terms day count at creation time (net30/60/90 —
  -- 'cash' means due the same day) — real per-invoice due-date aging (أعمار الديون حسب تاريخ
  -- الاستحقاق) needs this; nothing in this app tracked a due date anywhere before.
  due_date date,
  warehouse_id uuid REFERENCES subledger_entities(id),
  discount_percent numeric(6,3) NOT NULL DEFAULT 0,
  subtotal numeric(18,2) NOT NULL DEFAULT 0,
  tax_total numeric(18,2) NOT NULL DEFAULT 0,
  total numeric(18,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  source_order_id uuid REFERENCES purchase_orders(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  cancellation_entry_id uuid REFERENCES journal_entries(id),
  note text,
  created_by uuid REFERENCES users(id),
  posted_by uuid REFERENCES users(id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE purchase_invoice_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  invoice_id uuid NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18,4) NOT NULL DEFAULT 0,
  discount_percent numeric(6,3) NOT NULL DEFAULT 0,
  tax_status text NOT NULL DEFAULT 'subject' CHECK (tax_status IN ('subject', 'zero_rated', 'exempt')),
  line_subtotal numeric(18,2) NOT NULL DEFAULT 0,
  line_tax numeric(18,2) NOT NULL DEFAULT 0,
  line_total numeric(18,2) NOT NULL DEFAULT 0,
  source_order_line_id uuid REFERENCES purchase_order_lines(id),
  returned_qty numeric(18,4) NOT NULL DEFAULT 0
);
CREATE INDEX idx_pinv_lines_invoice ON purchase_invoice_lines(invoice_id);

-- ---------- فاتورة مردود المشتريات ----------
CREATE TABLE purchase_returns (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  number text UNIQUE,                        -- assigned only at posting
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  return_date date NOT NULL,
  warehouse_id uuid REFERENCES subledger_entities(id),
  source_invoice_id uuid REFERENCES purchase_invoices(id),
  reason text,
  settlement text NOT NULL DEFAULT 'credit_to_balance' CHECK (settlement IN ('credit_to_balance', 'cash_refund')),
  refund_account_code text,
  subtotal numeric(18,2) NOT NULL DEFAULT 0,
  tax_total numeric(18,2) NOT NULL DEFAULT 0,
  total numeric(18,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  journal_entry_id uuid REFERENCES journal_entries(id),
  cancellation_entry_id uuid REFERENCES journal_entries(id),
  note text,
  created_by uuid REFERENCES users(id),
  posted_by uuid REFERENCES users(id),
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE purchase_return_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  return_id uuid NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18,4) NOT NULL DEFAULT 0,
  tax_status text NOT NULL DEFAULT 'subject' CHECK (tax_status IN ('subject', 'zero_rated', 'exempt')),
  line_subtotal numeric(18,2) NOT NULL DEFAULT 0,
  line_tax numeric(18,2) NOT NULL DEFAULT 0,
  line_total numeric(18,2) NOT NULL DEFAULT 0,
  source_invoice_line_id uuid REFERENCES purchase_invoice_lines(id)
);
CREATE INDEX idx_pret_lines_return ON purchase_return_lines(return_id);

-- ---------- سند صرف/سداد المورد (مع تخصيص على فواتير محددة) ----------
-- The payment/voucher itself is still just a journal entry (same postJournalEntry shape the
-- existing POST /suppliers/:id/payments already uses) — this table only records which
-- specific invoice(s) that entry's debit-to-the-supplier settles, and how much of each. No
-- invoice-level allocation existed anywhere in this app before (confirmed by investigation).
CREATE TABLE supplier_payment_allocations (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES purchase_invoices(id),
  allocated_amount numeric(18,2) NOT NULL CHECK (allocated_amount > 0),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_supplier_payment_alloc_entry ON supplier_payment_allocations(journal_entry_id);
CREATE INDEX idx_supplier_payment_alloc_invoice ON supplier_payment_allocations(invoice_id);

-- ---------- مرفقات موحّدة لكل مستندات دورة الشراء ----------
-- One shared table (doc_type + doc_id) instead of six near-identical per-document-type
-- attachment tables — same base64-in-TEXT convention already used by supplier_attachments/
-- employee_documents.
CREATE TABLE purchasing_attachments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_type text NOT NULL CHECK (doc_type IN ('quote_request', 'supplier_quote', 'requisition', 'purchase_order', 'purchase_invoice', 'purchase_return')),
  doc_id uuid NOT NULL,
  file_name text NOT NULL,
  file_data text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  uploaded_by uuid REFERENCES users(id)
);
CREATE INDEX idx_purchasing_attachments_doc ON purchasing_attachments(doc_type, doc_id);
