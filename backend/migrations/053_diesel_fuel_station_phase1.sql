-- Request J (محطة وقود ديزل) — Phase 1: tanks/pumps/nozzles/calibration, shift + meter
-- readings (reusing the existing cashier_shifts cash-reconciliation flow as-is), daily tank
-- gauge reconciliation (reusing the existing manual-stock-adjustment posting primitives), and
-- tanker receiving (reusing receiveStock()'s weighted-average costing + the purchasing
-- cycle's own posting, via two new nullable override columns on purchase_invoice_lines).
-- Deferred to Phase 2: fleet customers/vehicles + credit-limit enforcement, prepaid fuel
-- cards/vouchers, the attached mini-mart's own reports, and the remaining report set.
-- Safe/additive only — every widened CHECK uses the established "rebuild _new, copy, drop,
-- rename" convention (SQLite can't ALTER a CHECK in place); everything else is a plain CREATE
-- TABLE or ALTER TABLE ADD COLUMN. Nothing here touches cashier/ZATCA flows or
-- DEFAULT_ADMIN_ONE.

-- ---------------------------------------------------------------------------------------
-- 0) companies.business_type: widen with 'fuel_station'.
CREATE TABLE companies_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL DEFAULT 'منشأتي',
  vat_number text,
  phone text,
  address text,
  logo text,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  business_day_start_hour int NOT NULL DEFAULT 6 CHECK (business_day_start_hour BETWEEN 0 AND 23),
  loyalty_riyal_per_point numeric(10,2) NOT NULL DEFAULT 10,
  loyalty_point_value numeric(10,4) NOT NULL DEFAULT 0.5,
  currency_denominations TEXT NOT NULL DEFAULT '[500,200,100,50,20,10,5,1,0.5,0.25]',
  branch_order_auto_convert boolean NOT NULL DEFAULT false,
  branch_order_auto_convert_time text NOT NULL DEFAULT '22:00',
  branch_order_last_auto_run_date date,
  production_source_warehouse_id uuid REFERENCES subledger_entities(id),
  production_target_warehouse_id uuid REFERENCES subledger_entities(id),
  reservation_cancellation_policy text NOT NULL DEFAULT 'partial_refund'
    CHECK (reservation_cancellation_policy IN ('full_refund', 'partial_refund', 'forfeit')),
  reservation_cancellation_forfeit_percent numeric(5,2) NOT NULL DEFAULT 50,
  reservation_unpaid_alert_hours integer NOT NULL DEFAULT 48,
  backup_dir text,
  backup_daily_time text,
  backup_retention_count integer NOT NULL DEFAULT 14,
  backup_last_auto_date date,
  printer_customer_name text,
  printer_kitchen_name text,
  printer_customer_copies integer NOT NULL DEFAULT 1,
  printer_paper_width_mm text NOT NULL DEFAULT '80' CHECK (printer_paper_width_mm IN ('58','80')),
  printer_use_arabic_indic_digits boolean NOT NULL DEFAULT false,
  backup_peak_hours text NOT NULL DEFAULT '12:00-15:00,19:00-23:00',
  device_id text,
  smtp_host text,
  smtp_port integer,
  smtp_user text,
  smtp_password_enc text,
  smtp_sender text,
  smtp_secure boolean NOT NULL DEFAULT true,
  login_show_fiscal_year boolean NOT NULL DEFAULT false,
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  commercial_registration text,
  business_type text NOT NULL DEFAULT 'other'
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','govt_office','beauty_salon','fuel_station','custom','other')),
  default_expiry_alert_days integer NOT NULL DEFAULT 30,
  reservation_default_hold_hours integer NOT NULL DEFAULT 48,
  tailoring_occasion_alert_days integer NOT NULL DEFAULT 3,
  tailoring_default_deposit_percent numeric(5,2) NOT NULL DEFAULT 50,
  scale_port text,
  scale_baud_rate integer NOT NULL DEFAULT 9600,
  scale_reading_format text NOT NULL DEFAULT 'simple',
  weight_barcode_prefix text NOT NULL DEFAULT '20',
  weight_barcode_code_digits integer NOT NULL DEFAULT 5,
  weight_barcode_value_digits integer NOT NULL DEFAULT 5,
  weight_barcode_value_type text NOT NULL DEFAULT 'weight_grams'
    CHECK (weight_barcode_value_type IN ('weight_grams', 'price_cents')),
  weight_barcode_enabled boolean NOT NULL DEFAULT false,
  printer_label_name text,
  return_window_days integer,
  loyalty_enabled boolean NOT NULL DEFAULT true
);
INSERT INTO companies_new SELECT * FROM companies;
DROP TABLE companies;
ALTER TABLE companies_new RENAME TO companies;

-- ---------------------------------------------------------------------------------------
-- 1) A dedicated cash-shortage/overage account. No existing account fit: 5900 is already
-- "فروقات وتسويات المخزون" (INVENTORY count/adjustment variance — reused as-is below for the
-- tank-gauge reconciliation, point 5, since that genuinely IS an inventory variance), but cash
-- till variance is a different ledger category and mixing the two would misstate either line
-- in the trial balance. cashier_shifts.variance itself already existed (migration 009) but
-- was never posted to the GL for ANY sector — point 4 explicitly asks for a real accounting
-- entry, so this account exists for that purpose, used only when closing a fuel-station shift
-- (see routes/pos.js's shift-close handler) — zero behavior change for every other sector.
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type)
VALUES ('5910', 'فروقات الصندوق (عجز/زيادة نقدية)', 'expense', false, NULL, 'operating', NULL);

-- ---------------------------------------------------------------------------------------
-- 2) Tanks — a tank IS a warehouse (subledger_entities under the existing 1200 control
-- account), holding its one fuel item's stock_balances row in liters with the existing
-- moving-weighted-average costing — this reuses stock_balances/stock_moves/receiveStock/
-- issueStock/the trial-balance tie-out verbatim; nothing new needed for "fuel inventory" as a
-- concept, only the tank's own physical attributes (capacity, calibration) are new.
CREATE TABLE fuel_tanks (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  warehouse_id uuid NOT NULL UNIQUE REFERENCES subledger_entities(id),
  fuel_item_id uuid NOT NULL REFERENCES items(id),
  capacity_liters numeric(18,3) NOT NULL DEFAULT 0,
  -- لا قيمة افتراضية مخترَعة — تبقى NULL حتى يُدخلها المختص فعلياً؛ المطابقة اليومية (البند 5)
  -- تتطلب أن تكون محدَّدة قبل اعتماد أي تسوية.
  tolerance_percent numeric(6,3),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Calibration table (height cm → liters) — linear interpolation between adjacent points is
-- done in app code (services/fuelStation.js); never extrapolated beyond the table's own range
-- (no invented reading outside what the facility measured and entered/imported).
CREATE TABLE fuel_tank_calibration_points (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  tank_id uuid NOT NULL REFERENCES fuel_tanks(id) ON DELETE CASCADE,
  height_cm numeric(10,2) NOT NULL CHECK (height_cm >= 0),
  liters numeric(18,3) NOT NULL CHECK (liters >= 0),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (tank_id, height_cm)
);
CREATE INDEX idx_fuel_calibration_tank ON fuel_tank_calibration_points(tank_id, height_cm);

-- ---------------------------------------------------------------------------------------
-- 3) Pumps and nozzles — a nozzle is linked to exactly one tank (NOT NULL FK), per the spec.
CREATE TABLE fuel_pumps (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE fuel_nozzles (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  pump_id uuid NOT NULL REFERENCES fuel_pumps(id),
  tank_id uuid NOT NULL REFERENCES fuel_tanks(id),
  code text NOT NULL,
  label text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (pump_id, code)
);

-- ---------------------------------------------------------------------------------------
-- 4) Nozzle meter readings — attached to the EXISTING cashier_shifts row (migration 009,
-- opened/closed via the SAME /pos/shifts/open and /pos/shifts/:id/close endpoints every other
-- sector already uses for cash-till reconciliation) instead of a parallel "fuel shift" header
-- table. A nozzle cannot record a reading against a shift that isn't 'open' (enforced in
-- routes/fuelStation.js, not here). price_per_liter is snapshotted at opening time (the price
-- the nozzle sells at for that shift) so a later catalog price change never silently
-- retrofits an already-open shift's figures.
CREATE TABLE fuel_nozzle_readings (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  cashier_shift_id uuid NOT NULL REFERENCES cashier_shifts(id) ON DELETE CASCADE,
  nozzle_id uuid NOT NULL REFERENCES fuel_nozzles(id),
  price_per_liter numeric(18,4) NOT NULL CHECK (price_per_liter >= 0),
  opening_reading numeric(18,3) NOT NULL CHECK (opening_reading >= 0),
  closing_reading numeric(18,3),
  liters_sold numeric(18,3),
  -- تصحيح قراءة إغلاق أقل من الافتتاح (عدّاد أُعيد تصفيره، ميكانيكي استُبدل...) — يتطلّب سبباً
  -- موثَّقاً وصلاحية (fuel_shift_close_approve، انظر config/permissions.js)، لا افتراضاً صامتاً.
  override_reason text,
  override_by uuid REFERENCES users(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at timestamptz
);
CREATE INDEX idx_fuel_readings_shift ON fuel_nozzle_readings(cashier_shift_id);
CREATE UNIQUE INDEX idx_one_open_reading_per_nozzle ON fuel_nozzle_readings(nozzle_id) WHERE closing_reading IS NULL;

-- ---------------------------------------------------------------------------------------
-- 5) Daily tank gauge reconciliation. The adjustment itself (fuel loss/gain) reuses the exact
-- same stock-adjustment primitives routes/inventory.js's POST /items/:id/adjust already posts
-- through (account 5900, admin-approved) — extracted into services/inventory.js's
-- adjustStock() so both callers share one implementation instead of two copies.
CREATE TABLE fuel_daily_gauges (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  tank_id uuid NOT NULL REFERENCES fuel_tanks(id),
  gauge_date date NOT NULL,
  opening_gauge_cm numeric(10,2) NOT NULL,
  closing_gauge_cm numeric(10,2) NOT NULL,
  opening_liters numeric(18,3) NOT NULL,
  closing_liters numeric(18,3) NOT NULL,
  received_liters numeric(18,3) NOT NULL DEFAULT 0,
  metered_sales_liters numeric(18,3) NOT NULL DEFAULT 0,
  expected_closing_liters numeric(18,3) NOT NULL,
  variance_liters numeric(18,3) NOT NULL,
  variance_percent numeric(8,3),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  adjustment_journal_entry_id uuid REFERENCES journal_entries(id),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  UNIQUE (tank_id, gauge_date)
);

-- ---------------------------------------------------------------------------------------
-- 6) Tanker receiving — linked to a real purchase_invoice (the supplier's actual invoice,
-- created through the existing purchasing-cycle screens) rather than a parallel receiving
-- document; the two new nullable columns on purchase_invoice_lines let THIS ONE line's
-- received qty/cost differ from what was invoiced (same accounting idea already used for
-- produce's purchase_loss_percent: the supplier invoice/AP stays at face value, only the
-- actual stock receipt is adjusted) — zero behavior change for every existing line that never
-- sets them (POST /purchase-invoices/:id/post already reads `l.*`, so no route change needed
-- beyond honoring these two columns when present).
ALTER TABLE purchase_invoice_lines ADD COLUMN received_qty_override numeric(18,4);
ALTER TABLE purchase_invoice_lines ADD COLUMN received_unit_cost_override numeric(18,4);

CREATE TABLE fuel_tanker_receipts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  tank_id uuid NOT NULL REFERENCES fuel_tanks(id),
  tanker_number text,
  driver_name text,
  purchase_invoice_id uuid NOT NULL REFERENCES purchase_invoices(id),
  purchase_invoice_line_id uuid NOT NULL REFERENCES purchase_invoice_lines(id),
  invoiced_qty_liters numeric(18,3) NOT NULL,
  gauge_before_cm numeric(10,2) NOT NULL,
  gauge_after_cm numeric(10,2) NOT NULL,
  computed_liters_before numeric(18,3) NOT NULL,
  computed_liters_after numeric(18,3) NOT NULL,
  actual_received_liters numeric(18,3) NOT NULL,
  variance_liters numeric(18,3) NOT NULL,
  -- حقول اختيارية بحتة (البند 6) — لا تدخل في أي حساب آلي حالياً، تُسجَّل فقط للرجوع إليها.
  density numeric(10,4),
  temperature_c numeric(6,2),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  posted_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_fuel_tanker_receipts_tank ON fuel_tanker_receipts(tank_id);

-- ---------------------------------------------------------------------------------------
-- 7) Per-line nozzle attribution on an actual sale invoice — same pattern as the beauty-salon
-- per-line staff attribution (migration 051/pos_invoice_lines.staff_entity_id): purely
-- additive, nullable, read only when present.
ALTER TABLE pos_invoice_lines ADD COLUMN nozzle_id uuid REFERENCES fuel_nozzles(id);
