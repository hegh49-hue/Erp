-- Common foundations, Phase 4 (final phase): a generic, reusable deposit engine so ANY
-- document (sales order, work order, and — unchanged — reservations) can take an advance
-- payment or a refundable security/asset deposit, with correct IFRS/ZATCA treatment.
--
-- Investigation finding (re-read services/reservations.js + migrations/020_reservations.sql
-- fresh, as instructed, rather than trusting secondhand memory): the hypothesis was correct —
-- reservations.js already implements exactly this (liability 2200 + VAT-at-collection for
-- advance deposits, liability 2300 for refundable security deposits, a 3-way cancellation
-- policy, and damage/loss-prorated security-deposit returns crediting other-income 4900). No
-- new accounts are needed; this migration only adds new, polymorphic tables so sales_orders/
-- work_orders can drive the SAME accounting formulas through a new generic service
-- (services/deposits.js) without reservations.js's own tables or functions being touched at
-- all — see that file's header comment for exactly which two pure formulas were extracted
-- (VAT-inclusive split, cancellation refund/forfeit ratio) versus left alone (reservations.js's
-- own deliverReservation/loanItemsAtDelivery/returnLoanedItems, whose table writes and
-- BOM-aware stock issuance are reservation-specific and stay exactly as they were).
--
-- invoice_kind on pos_invoices already has 'reservation_deposit'/'reservation_final' values
-- (migration 020) whose ONLY other consumer, routes/pos.js's receipt-printing code, already
-- treats them as generic concepts ("a deposit invoice" / "a final invoice that nets off a
-- prior deposit") rather than reservation-specific — confirmed by reading that code. Reusing
-- them here for sales_order/work_order advance-deposit invoices avoids a SQLite CHECK-widening
-- table rebuild on the heavily-referenced pos_invoices table, which the extra caution this
-- phase calls for (risk of regressing POS/reservations) argues against doing without a
-- concrete need.

-- One row per open-or-closed deposit against one document. kind='advance' (liability 2200,
-- VAT 2100) or kind='security' (liability 2300, no VAT — refundable, not consideration for a
-- supply). ref_type/ref_id is the same polymorphic-reference convention work_orders introduced
-- in migration 037 (no FK — the referenced table varies: sales_orders, work_orders, ...).
CREATE TABLE deposits (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  kind text NOT NULL CHECK (kind IN ('advance', 'security')),
  ref_type text NOT NULL,
  ref_id uuid NOT NULL,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled', 'refunded')),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_deposits_ref ON deposits(ref_type, ref_id);
CREATE INDEX idx_deposits_status ON deposits(status);

-- Each advance instalment collected (kind='advance'). Mirrors reservation_payments, but points
-- at the generic `deposits` header instead of a `reservations` row, and stores its own
-- net/vat split (reservation_payments instead re-derives this from the linked pos_invoices row
-- — both are equivalent; storing it here keeps settlement/cancellation math self-contained).
CREATE TABLE deposit_payments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  deposit_id uuid NOT NULL REFERENCES deposits(id) ON DELETE CASCADE,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  net_amount numeric(18,2) NOT NULL,
  vat_amount numeric(18,2) NOT NULL,
  pay_method_label text NOT NULL,
  pay_account_id uuid NOT NULL REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  invoice_id uuid REFERENCES pos_invoices(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Settling an advance deposit against a final invoice (full or partial — a sales order can be
-- invoiced in several instalments, see salesOrders chaining from Phase 3). Allocates the
-- settled amount against the invoice via the EXISTING customer_receipt_allocations table (the
-- same mechanism routes/customers.js uses for a cash receipt), so it shows up in the customer
-- statement / open-invoices view with no new reporting code.
CREATE TABLE deposit_settlements (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  deposit_id uuid NOT NULL REFERENCES deposits(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES pos_invoices(id),
  settled_net numeric(18,2) NOT NULL,
  settled_vat numeric(18,2) NOT NULL,
  settled_total numeric(18,2) NOT NULL,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Cancelling the still-open (unsettled) part of an advance deposit. Mirrors
-- reservation_cancellations exactly (same three policies, same other-income treatment of a
-- forfeit). If a deposit was already fully settled into a final invoice, cancelling the SALE
-- itself is the existing credit-note/return flow's job (routes/salesReturns.js), not this
-- table's — there is nothing left here to cancel once status = 'settled'.
CREATE TABLE deposit_cancellations (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  deposit_id uuid NOT NULL REFERENCES deposits(id),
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

-- Security/refundable deposits (kind='security'): the specific asset(s) it covers, as a plain
-- description+qty+value snapshot (no fixed-asset register needed, per the mandate) — generalizes
-- reservation_loaned_items, optionally still pointing at a catalog item for a borrowable stock
-- item, but not requiring one (a work order's loaned tool/machine may not be a catalog item).
CREATE TABLE deposit_assets (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  deposit_id uuid NOT NULL REFERENCES deposits(id) ON DELETE CASCADE,
  item_id uuid REFERENCES items(id),
  description text NOT NULL,
  qty numeric(18,4) NOT NULL DEFAULT 1 CHECK (qty > 0),
  unit_value numeric(18,2) NOT NULL DEFAULT 0,
  qty_returned numeric(18,4) NOT NULL DEFAULT 0,
  qty_damaged numeric(18,4) NOT NULL DEFAULT 0,
  qty_lost numeric(18,4) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'out' CHECK (status IN ('out', 'returned')),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  returned_at timestamptz
);
CREATE INDEX idx_deposit_assets_status ON deposit_assets(status);

-- One row per return/settlement transaction of a security deposit (generalizes
-- reservation_deposit_refunds) — refund = original minus the damaged/lost prorated share,
-- retained share becomes other income (4900), exactly like reservations.js's returnLoanedItems.
CREATE TABLE deposit_refunds (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  deposit_id uuid NOT NULL REFERENCES deposits(id),
  refunded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  refund_amount numeric(18,2) NOT NULL DEFAULT 0,
  retained_amount numeric(18,2) NOT NULL DEFAULT 0,
  pay_account_id uuid REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  note text,
  created_by uuid REFERENCES users(id)
);
