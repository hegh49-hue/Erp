-- Common-foundations initiative, Phase 3: BOM enhancements (labor lines, estimated waste %,
-- per-item-unit components) and a generic Work Order document (nameable per activity template
-- via a plain label, usable for production, tailoring, service tickets, etc.), with a
-- configurable stage pipeline, an audit trail of who moved it through which stage and when,
-- progressive/partial material consumption, and IAS-2-consistent costing. Everything additive.
--
-- Investigation findings (read the actual code before building, per the established practice):
-- - branch_orders -> production_orders aggregation (migration 019, services/production.js
--   convertBranchOrdersToProduction) ALREADY does exactly what point 3(a) of this phase asks for
--   (aggregating several branches' same-item/same-date requests into one production order) — it
--   is schema-agnostic about business type already (just UI-labeled "إنتاج"/"فروع"); nothing
--   changed here, it's reused as-is and NOT folded into the new generic work_orders table, to
--   keep zero regression risk on the existing branch-ordering feature.
-- - boms/bom_lines (migration 003) has no labor-line concept, no waste %, and bom_lines.qty has
--   no unit — always implicitly the component's own stock unit. Extended additively below.
-- - services/production.js's finishProductionOrderLine already implements the IAS-2 waste
--   treatment this phase needs (good-share capitalized into the output item's inventory value,
--   waste-share expensed immediately to account 5900) — the new work-order completion logic
--   below reuses the exact same proportional-split formula, not a new costing philosophy.
-- - No work-in-process (WIP) account exists, and production.js's own single-shot design never
--   needed one (it issues every BOM component and receives the finished good in one atomic
--   transaction, so inventory and its journal entry never drift apart even without WIP). A
--   generic work order explicitly needs to support TRUE partial/incremental consumption across
--   separate stages/separate API calls/separate transactions, so inventory decreasing at
--   consumption time must have an immediate GL counterpart or the inventory-vs-trial-balance
--   invariant this app's own tests already enforce would break between consumption and
--   completion. A minimal WIP asset account is the standard IAS-2 way to do this and is added
--   below (flagged here, same as the waste account in Phase 2, rather than invented silently).
-- - No "wages payable" liability account exists: 1500 is an ASSET (advances/custody owed BY
--   employees TO the company — the opposite direction), and 5200 is an EXPENSE (wages cost), not
--   a payable. A new liability account is added below, deliberately named/scoped broadly
--   ("مستحقات للعاملين (أجور وعمولات)") rather than "wages only", since several already-queued
--   future sector requests (salon/rep/tailor commissions) will need the exact same
--   amount-owed-to-staff-pending-payment mechanism — flagged here for the same reason as above.

-- ---------------------------------------------------------------------------------------
-- 1) New accounts (flagged for review, see header note).
-- 2200/2300 are already taken (reservations deposits/insurance, migration 020) — 2250 fits
-- numerically between them.
-- 2250 has no subledger of its own: a subledger_entities row belongs to exactly one control
-- account (employees already belong to 1500), so per-employee wage-payable balances are tracked
-- in work_order_labor itself (queried/reported directly, same as production_order_lines'
-- own waste_qty breakdown already lives outside the GL subledger system) rather than by
-- reusing the employee entity as a second subledger under a different account.
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('1250', 'أعمال تحت التشغيل (WIP)', 'asset', false, NULL, 'operating', NULL),
  ('2250', 'مستحقات للعاملين (أجور وعمولات)', 'liability', false, NULL, 'operating', NULL);

-- ---------------------------------------------------------------------------------------
-- 2) BOM: estimated waste % (informational/planning use — actual costing still uses the real
-- produced/waste qty entered at completion, exactly like production.js today), and an optional
-- per-line unit (null = component's own stock unit, the existing implicit behavior, unchanged).
ALTER TABLE boms ADD COLUMN estimated_waste_percent numeric(6,3) NOT NULL DEFAULT 0;
ALTER TABLE bom_lines ADD COLUMN unit_id uuid REFERENCES units(id);

-- Labor/wages as its own BOM line type, kept as a separate table rather than retrofitting
-- bom_lines (which has a NOT NULL component_item_id — a labor line has no item at all, and
-- SQLite can't relax that NOT NULL without a full table rebuild; a new table is additive and
-- zero-risk to the existing, already-proven bom_lines/getBomMap path).
CREATE TABLE bom_labor_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  bom_id uuid NOT NULL REFERENCES boms(id) ON DELETE CASCADE,
  label text NOT NULL,
  hours numeric(10,3) NOT NULL DEFAULT 1,
  rate numeric(18,4) NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------------------
-- 3) Generic work orders. `kind` is a plain label slot (e.g. "أمر إنتاج"/"طلب تفصيل"/"بطاقة
-- صيانة") resolved by the activity-template/custom-fields mechanism from Phase 1 at the
-- frontend — no schema difference per sector. `ref_type`/`ref_id` is a simple polymorphic
-- reference (a sales order, a customer, a vehicle, a branch, or nothing) since no existing
-- polymorphic-reference mechanism was found elsewhere in this codebase to reuse (reservations.js
-- points at one fixed domain only).
CREATE TABLE work_order_stages (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  label text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);
INSERT INTO work_order_stages (code, label, sort_order) VALUES
  ('received', 'مستلم', 10),
  ('in_progress', 'قيد التنفيذ', 20),
  ('ready', 'جاهز', 30),
  ('delivered', 'مُسلَّم', 40);

CREATE TABLE work_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_no text UNIQUE NOT NULL,
  kind text NOT NULL DEFAULT 'work_order',
  ref_type text,
  ref_id uuid,
  customer_entity_id uuid REFERENCES subledger_entities(id),
  bom_id uuid REFERENCES boms(id),
  output_item_id uuid REFERENCES items(id),
  planned_qty numeric(18,4) NOT NULL DEFAULT 1 CHECK (planned_qty > 0),
  produced_qty numeric(18,4) NOT NULL DEFAULT 0,
  waste_qty numeric(18,4) NOT NULL DEFAULT 0,
  source_warehouse_id uuid REFERENCES subledger_entities(id),
  target_warehouse_id uuid REFERENCES subledger_entities(id),
  current_stage_id uuid REFERENCES work_order_stages(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','in_progress','completed','cancelled')),
  due_date date,
  note text,
  planned_material_cost numeric(18,2) NOT NULL DEFAULT 0,
  planned_labor_cost numeric(18,2) NOT NULL DEFAULT 0,
  actual_material_cost numeric(18,2) NOT NULL DEFAULT 0,
  actual_labor_cost numeric(18,2) NOT NULL DEFAULT 0,
  actual_waste_cost numeric(18,2) NOT NULL DEFAULT 0,
  completion_journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_work_orders_stage ON work_orders(current_stage_id, status);
CREATE INDEX idx_work_orders_ref ON work_orders(ref_type, ref_id);
CREATE INDEX idx_work_orders_due ON work_orders(due_date);

-- Required OUTPUT lines — most work orders have exactly one, but a bulk/group order (several
-- queued sector requests need this) can have several distinct output items in one order.
CREATE TABLE work_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0)
);

-- Audit trail: who moved the order through which stage, when.
CREATE TABLE work_order_stage_log (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  stage_id uuid NOT NULL REFERENCES work_order_stages(id),
  entered_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  entered_by uuid REFERENCES users(id)
);
CREATE INDEX idx_wo_stage_log_order ON work_order_stage_log(work_order_id);

-- Actual material consumption, recorded progressively (one row per /consume call) — each one
-- posts its own Dr 1250(WIP)/Cr 1200(inventory) entry so inventory and the GL never drift apart
-- between separate consumption calls (see header note).
CREATE TABLE work_order_components (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  batch_id uuid REFERENCES item_batches(id),
  stage_id uuid REFERENCES work_order_stages(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(18,4) NOT NULL DEFAULT 0,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_wo_components_order ON work_order_components(work_order_id);

-- Actual labor/wages recorded against a worker — each one posts its own
-- Dr 1250(WIP)/Cr 2250(wages payable) accrual entry immediately (IAS 2: direct labor is
-- capitalized into WIP same as materials), settled later via an ordinary payment voucher
-- (ذمم موظفين — reuses the existing employee-as-subledger-entity mechanism, migration 032).
CREATE TABLE work_order_labor (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  employee_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  stage_id uuid REFERENCES work_order_stages(id),
  label text,
  hours numeric(10,3) NOT NULL DEFAULT 0,
  rate numeric(18,4) NOT NULL DEFAULT 0,
  amount numeric(18,2) NOT NULL DEFAULT 0,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_wo_labor_order ON work_order_labor(work_order_id);
CREATE INDEX idx_wo_labor_employee ON work_order_labor(employee_entity_id);

-- Numbered via the existing gapless-at-posting services/docNumbering.js (doc_seq_counters),
-- the modern convention every Phase-1/2-era document uses — no separate counter seed needed,
-- unlike the older production_order_seq scheme in seq_counters that predates docNumbering.js.
