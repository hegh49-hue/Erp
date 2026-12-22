-- Fabric/tailoring store, Phase 2 (tailoring + bulk/group orders). Reuses Phase 3's generic
-- work-order engine (a tailoring order is simply a work order with kind='تفصيل', no schema
-- changes needed there) and Phase 4's generic deposit engine (ref_type='work_order') — this
-- migration only adds the genuinely new pieces: customer measurement profiles, a generic
-- (doc-type-agnostic) attachment table for work orders/measurement-profile photos, and the
-- bulk/group-order schema that Phase 3's own PR explicitly deferred to this phase.
--
-- No new accounts: tailoring invoicing reuses the existing pos_invoices/performCheckout path
-- (revenue 4000/VAT 2100/AR 1100), work-order costing reuses 1250/2250/5000/5900 from Phase 3,
-- and deposits reuse 2200/2300 from Phase 4.

-- ---------------------------------------------------------------------------------------
-- 1) Customer measurement profiles: MULTIPLE per customer (a single customer may need several
-- garment profiles — a thobe and a shirt have different measurement sets, and the SAME
-- garment type may need re-measuring over time) — custom_field_values' own
-- UNIQUE(field_def_id, entity_id) means one value per (field, entity), which cannot represent
-- "several profiles" if entity_id were the customer directly. So this small dedicated table IS
-- the profile entity (the thing custom_field_values.entity_id points at), while the actual
-- measurement VALUES (chest/waist/shoulder/sleeve/length, ...) reuse the existing generic
-- custom-fields mechanism unchanged, just registered against a new entity_type
-- ('measurement_profile' — see config/customFieldEntities.js) instead of a new fields system.
CREATE TABLE customer_measurement_profiles (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  garment_type text,
  label text NOT NULL,
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_measurement_profiles_customer ON customer_measurement_profiles(customer_entity_id);

INSERT INTO custom_field_defs (entity_type, field_key, label, field_type, is_searchable, display_order, applicable_biz_types) VALUES
  ('measurement_profile', 'chest', 'الصدر', 'number', false, 1, '["fabric_tailoring"]'),
  ('measurement_profile', 'waist', 'الخصر', 'number', false, 2, '["fabric_tailoring"]'),
  ('measurement_profile', 'shoulder', 'الكتف', 'number', false, 3, '["fabric_tailoring"]'),
  ('measurement_profile', 'sleeve', 'الكم', 'number', false, 4, '["fabric_tailoring"]'),
  ('measurement_profile', 'length', 'الطول', 'number', false, 5, '["fabric_tailoring"]'),
  ('measurement_profile', 'neck', 'الرقبة', 'number', false, 6, '["fabric_tailoring"]');

-- ---------------------------------------------------------------------------------------
-- 2) Generic, doc-type-agnostic attachments (notes/photos) — same shape as the existing
-- purchasing_attachments/sales_attachments tables, but doc_type has NO CHECK constraint (it's
-- validated at the app layer, same convention custom_field_defs.entity_type already uses)
-- specifically so this one table can serve BOTH work orders and measurement profiles without
-- yet another near-identical table, and so a future sector can reuse it too with zero
-- migration.
CREATE TABLE tailoring_attachments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_type text NOT NULL,
  doc_id uuid NOT NULL,
  file_name text NOT NULL,
  file_data text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  uploaded_by uuid REFERENCES users(id)
);
CREATE INDEX idx_tailoring_attachments_doc ON tailoring_attachments(doc_type, doc_id);

-- ---------------------------------------------------------------------------------------
-- 3) Bulk/group orders (schools/factories/companies): one order for one entity containing a
-- line-items table. Each line's `item_id` is a "garment type" — just an ordinary item (service
-- nature, not stock-tracked) that MAY have its own BOM (migration 003/037's existing boms
-- table) for fabric/accessory consumption — no new "garment type" concept needed, a garment
-- type already IS whatever an item+BOM already model.
--
-- Design decision (flagged per the mandate): rather than extending work_orders itself to
-- support several independently-costed outputs in one row (Phase 3's own PR flagged this as
-- deferred here), each line generates its OWN work order(s) — kind='bulk_tailoring',
-- ref_type='bulk_order_line', ref_id=bulk_order_lines.id — reusing 100% of the existing,
-- already-tested work-order lifecycle/costing/stages engine unchanged. Rationale: work_orders'
-- singular bom_id/output_item_id/planned_qty design is woven into computePlannedCost/
-- consumeComponents/completeWorkOrder's own cost-split math; retrofitting a multi-output
-- version would mean redesigning that already-shipped engine for a problem that doesn't
-- actually exist here (each line already has ITS OWN distinct recipe/cost — there is no single
-- pool of materials to split across heterogeneous outputs). A bulk_order_line can have SEVERAL
-- work orders over time (each a "batch"), which is exactly what "partial delivery in batches"
-- needs: `delivered_qty`/`invoiced_qty` accumulate as each batch work order completes/invoices,
-- with no new work-order mechanism required — querying work_orders by
-- (ref_type='bulk_order_line', ref_id) already works via the existing generic ref filter.
CREATE TABLE bulk_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_no text UNIQUE NOT NULL,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  order_date date NOT NULL,
  due_date date,
  source_warehouse_id uuid REFERENCES subledger_entities(id),
  target_warehouse_id uuid REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'in_progress', 'completed', 'cancelled')),
  note text,
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE bulk_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  bulk_order_id uuid NOT NULL REFERENCES bulk_orders(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  measurement_profile_id uuid REFERENCES customer_measurement_profiles(id),
  size_label text,
  person_name text,
  person_note text,
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,2) NOT NULL DEFAULT 0,
  delivered_qty numeric(18,4) NOT NULL DEFAULT 0,
  invoiced_qty numeric(18,4) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_bulk_order_lines_order ON bulk_order_lines(bulk_order_id);

INSERT INTO seq_counters (name, value) VALUES ('bulk_order_seq', 0);

-- ---------------------------------------------------------------------------------------
-- 4) Lets a direct work-order invoice (routes/workOrders.js's new POST /:id/invoice — a
-- tailoring order sold straight to a walk-in customer, with no backing sales_order) be traced
-- back to its work order for the profitability report, the same way pos_invoices.source_order_id
-- already traces a sales-order-chained invoice back to its order.
ALTER TABLE pos_invoices ADD COLUMN source_work_order_id uuid REFERENCES work_orders(id);
