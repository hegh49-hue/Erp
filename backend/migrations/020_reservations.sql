-- Customer reservations (حجوزات العملاء) in POS, with full accounting treatment: advance
-- deposits as a liability (not revenue) with VAT recognized at collection time per ZATCA,
-- revenue recognized at delivery netting out prior deposits so VAT is never double-counted,
-- a configurable cancellation policy, and borrowable-asset (trays/tables/equipment) loans
-- secured by a refundable deposit.

-- New accounts. 2200/2300 are liabilities with no subledger (the reservations/loan tables
-- below are themselves the detail ledger for these pooled totals — same role stock_balances
-- plays for 1200). 4900 is "other revenue" for amounts the business keeps that didn't arise
-- from an ordinary sale (forfeited deposits, retained damage/loss value).
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('2200', 'دفعات مقدمة من العملاء - حجوزات', 'liability', false, NULL, 'operating', NULL),
  ('2300', 'تأمينات عملاء مستردة', 'liability', false, NULL, 'operating', NULL),
  ('4900', 'إيرادات أخرى', 'revenue', false, NULL, 'operating', NULL);

-- Borrowable assets (صواني/طاولات/معدات): a plain flag + suggested per-unit refundable
-- deposit on the existing items catalog, rather than a separate catalog table.
ALTER TABLE items ADD COLUMN is_borrowable boolean NOT NULL DEFAULT false;
ALTER TABLE items ADD COLUMN borrow_deposit_amount numeric(18,2) NOT NULL DEFAULT 0;

-- Cancellation policy (admin-configurable, see routes/settings.js PUT /reservations) and the
-- "unpaid reservation approaching" alert threshold used by the dashboard.
ALTER TABLE companies ADD COLUMN reservation_cancellation_policy text NOT NULL DEFAULT 'partial_refund'
  CHECK (reservation_cancellation_policy IN ('full_refund', 'partial_refund', 'forfeit'));
ALTER TABLE companies ADD COLUMN reservation_cancellation_forfeit_percent numeric(5,2) NOT NULL DEFAULT 50;
ALTER TABLE companies ADD COLUMN reservation_unpaid_alert_hours integer NOT NULL DEFAULT 48;

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_no text UNIQUE NOT NULL,
  customer_id uuid NOT NULL REFERENCES subledger_entities(id),
  event_at timestamptz,
  event_type text,
  delivery_at timestamptz,
  delivery_type text NOT NULL DEFAULT 'pickup' CHECK (delivery_type IN ('delivery', 'pickup')),
  delivery_location text,
  warehouse_id uuid REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled')),
  subtotal numeric(18,2) NOT NULL DEFAULT 0,
  vat numeric(18,2) NOT NULL DEFAULT 0,
  total numeric(18,2) NOT NULL DEFAULT 0,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  delivered_at timestamptz,
  cancelled_at timestamptz
);
CREATE INDEX idx_reservations_event ON reservations(event_at);
CREATE INDEX idx_reservations_delivery ON reservations(delivery_at);
CREATE INDEX idx_reservations_status ON reservations(status);

CREATE TABLE reservation_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_id uuid NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,2) NOT NULL,
  taxable boolean NOT NULL DEFAULT true,
  customization_note text
);

-- Reservation invoices (deposit receipts and the final delivery invoice) are issued as plain
-- pos_invoices rows — same table, same gapless pos_invoice_seq numbering, same QR/printing —
-- just tagged with which reservation they belong to and which role they play. doc_type keeps
-- its existing meaning (sale vs. credit_note); invoice_kind is an orthogonal, purely additive
-- classification so no existing row or query is affected.
ALTER TABLE pos_invoices ADD COLUMN invoice_kind text NOT NULL DEFAULT 'sale' CHECK (invoice_kind IN ('sale', 'reservation_deposit', 'reservation_final'));
ALTER TABLE pos_invoices ADD COLUMN reservation_id uuid REFERENCES reservations(id);
-- Only set on a 'reservation_final' invoice, purely for printing/display — the invoice's own
-- subtotal/vat/total already correctly hold only the remaining (incremental) amount.
ALTER TABLE pos_invoices ADD COLUMN reservation_full_total numeric(18,2);
ALTER TABLE pos_invoices ADD COLUMN reservation_deposits_total numeric(18,2);

-- Every advance payment (the initial عربون and any later instalment) before delivery. Each
-- one immediately issues its own simplified tax invoice (pos_invoices.invoice_kind =
-- 'reservation_deposit') since ZATCA treats VAT as due when the payment is received, not when
-- the goods are eventually delivered.
CREATE TABLE reservation_payments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_id uuid NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  pay_method_label text NOT NULL,
  pay_account_id uuid NOT NULL REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  invoice_id uuid REFERENCES pos_invoices(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- The delivery event: closes the deposit liability, recognizes the full sale's revenue, and
-- (if anything is still owed) collects + invoices the remainder — all in one journal entry
-- plus a normal COGS entry for the stock issued now.
CREATE TABLE reservation_deliveries (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_id uuid NOT NULL UNIQUE REFERENCES reservations(id),
  delivered_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  remaining_amount numeric(18,2) NOT NULL DEFAULT 0,
  pay_method_label text,
  pay_account_id uuid REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  invoice_id uuid REFERENCES pos_invoices(id),
  revenue_entry_id uuid REFERENCES journal_entries(id),
  cogs_entry_id uuid REFERENCES journal_entries(id),
  cogs_total numeric(18,2) NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id)
);

CREATE TABLE reservation_cancellations (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_id uuid NOT NULL UNIQUE REFERENCES reservations(id),
  cancelled_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  policy_applied text NOT NULL CHECK (policy_applied IN ('full_refund', 'partial_refund', 'forfeit')),
  deposits_total numeric(18,2) NOT NULL,
  refund_amount numeric(18,2) NOT NULL DEFAULT 0,
  forfeited_amount numeric(18,2) NOT NULL DEFAULT 0,
  reason text,
  refund_pay_account_id uuid REFERENCES accounts(id),
  refund_pay_entity_id uuid REFERENCES subledger_entities(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id)
);

-- Borrowable assets (trays/tables/equipment) handed to the customer at delivery, secured by a
-- refundable deposit snapshotted per line (so a later change to items.borrow_deposit_amount
-- never affects an already-loaned line).
CREATE TABLE reservation_loaned_items (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_id uuid NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty_loaned numeric(18,4) NOT NULL CHECK (qty_loaned > 0),
  deposit_amount numeric(18,2) NOT NULL DEFAULT 0,
  qty_returned numeric(18,4) NOT NULL DEFAULT 0,
  qty_damaged numeric(18,4) NOT NULL DEFAULT 0,
  qty_lost numeric(18,4) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'out' CHECK (status IN ('out', 'returned')),
  loaned_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  returned_at timestamptz
);
CREATE INDEX idx_loaned_items_status ON reservation_loaned_items(status);

-- One row per return transaction (a reservation's loaned trays are usually all returned
-- together, but this allows partial/staged returns too).
CREATE TABLE reservation_deposit_refunds (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  reservation_id uuid NOT NULL REFERENCES reservations(id),
  refunded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  refund_amount numeric(18,2) NOT NULL DEFAULT 0,
  retained_amount numeric(18,2) NOT NULL DEFAULT 0,
  pay_account_id uuid REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  note text,
  created_by uuid REFERENCES users(id)
);

INSERT INTO seq_counters (name, value) VALUES ('reservation_seq', 0);
