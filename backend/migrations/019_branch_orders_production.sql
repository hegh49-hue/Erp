-- Daily branch ordering + BOM-based production orders.
--
-- A "branch" is simply one of the existing warehouse subledger_entities (under account 1200,
-- see 003_inventory.sql) — no new concept needed, since "the branch's warehouse" already models
-- a physical location holding its own stock. A "branch user" is any user whose
-- branch_warehouse_id points at one, mirroring the existing cashier_entity_id pattern from
-- 010_rbac.sql, rather than widening the users.role CHECK (which SQLite can't do via ALTER
-- for an existing install anyway).
ALTER TABLE users ADD COLUMN branch_warehouse_id uuid REFERENCES subledger_entities(id);

-- Optional automatic daily conversion of approved branch orders into a production order, at a
-- time the admin picks — see src/services/scheduler.js.
ALTER TABLE companies ADD COLUMN branch_order_auto_convert boolean NOT NULL DEFAULT false;
ALTER TABLE companies ADD COLUMN branch_order_auto_convert_time text NOT NULL DEFAULT '22:00';
ALTER TABLE companies ADD COLUMN branch_order_last_auto_run_date date;
-- Which warehouse raw materials are consumed from / finished goods land in when a production
-- order is created automatically (same two warehouses the admin would otherwise pick manually
-- on the "تحويل إلى أمر إنتاج" screen).
ALTER TABLE companies ADD COLUMN production_source_warehouse_id uuid REFERENCES subledger_entities(id);
ALTER TABLE companies ADD COLUMN production_target_warehouse_id uuid REFERENCES subledger_entities(id);

CREATE TABLE branch_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  order_date date NOT NULL,
  requested_delivery_at timestamptz,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','approved','in_production','ready','delivered','cancelled')),
  note text,
  created_by uuid REFERENCES users(id),
  submitted_at timestamptz,
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (warehouse_id, order_date)
);
CREATE INDEX idx_branch_orders_date ON branch_orders(order_date);

CREATE TABLE branch_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  branch_order_id uuid NOT NULL REFERENCES branch_orders(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty_requested numeric(18,4) NOT NULL CHECK (qty_requested > 0),
  qty_approved numeric(18,4),
  note text,
  rejected boolean NOT NULL DEFAULT false,
  reject_reason text,
  UNIQUE (branch_order_id, item_id)
);

CREATE TABLE production_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  order_no text UNIQUE NOT NULL,
  order_date date NOT NULL,
  source_warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  target_warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','in_progress','finished','cancelled')),
  note text,
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_production_orders_date ON production_orders(order_date);

CREATE TABLE production_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  production_order_id uuid NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  planned_qty numeric(18,4) NOT NULL CHECK (planned_qty > 0),
  produced_qty numeric(18,4) NOT NULL DEFAULT 0,
  waste_qty numeric(18,4) NOT NULL DEFAULT 0
);

-- Traceability: which branch-order lines (and how much of each) a production line's planned
-- qty was aggregated from — a production line is normally fed by several branches at once.
CREATE TABLE production_order_line_sources (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  production_order_line_id uuid NOT NULL REFERENCES production_order_lines(id) ON DELETE CASCADE,
  branch_order_line_id uuid NOT NULL REFERENCES branch_order_lines(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0)
);
CREATE INDEX idx_pol_sources_line ON production_order_line_sources(production_order_line_id);
CREATE INDEX idx_pol_sources_bol ON production_order_line_sources(branch_order_line_id);

-- Delivering finished goods to each branch reuses the existing stock_transfers engine
-- (003_inventory.sql) as-is; this column just traces a delivery back to the branch order it
-- fulfils so reports can compare requested vs. delivered per branch.
ALTER TABLE stock_transfers ADD COLUMN branch_order_id uuid REFERENCES branch_orders(id);

INSERT INTO seq_counters (name, value) VALUES ('production_order_seq', 0);
