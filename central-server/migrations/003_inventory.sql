-- Items + stock, exactly the same engine the desktop app uses (src/services/inventory.js):
-- moving-average cost, warehouses as analytical elements under 1200. The factory's own
-- warehouse and each rep's van are both just rows here — see routes/warehouses.js.
CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku text UNIQUE,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'عام',
  unit text NOT NULL DEFAULT 'قطعة',
  price numeric(18,2) NOT NULL DEFAULT 0,
  -- Optional separate price list for distributors/reps (point 3's "قائمة أسعار خاصة
  -- بالموزعين") — null means "use price" for rep sales too.
  distributor_price numeric(18,2),
  taxable boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE RESTRICT,
  qty numeric(18,4) NOT NULL DEFAULT 0,
  avg_cost numeric(18,4) NOT NULL DEFAULT 0,
  UNIQUE (item_id, warehouse_id)
);

CREATE TABLE stock_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE RESTRICT,
  move_type text NOT NULL CHECK (move_type IN ('receipt','issue')),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18,4) NOT NULL DEFAULT 0,
  ref_type text NOT NULL DEFAULT 'manual',
  ref_id uuid,
  move_date date NOT NULL,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_moves_item_wh ON stock_moves(item_id, warehouse_id);
CREATE INDEX idx_stock_moves_ref ON stock_moves(ref_type, ref_id);

-- Loading a rep: a transfer from the factory warehouse to the rep's van warehouse (point 2).
CREATE TABLE stock_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_date date NOT NULL,
  from_warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  to_warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  note text,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_warehouse_id <> to_warehouse_id)
);

CREATE TABLE stock_transfer_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18,4) NOT NULL DEFAULT 0
);
