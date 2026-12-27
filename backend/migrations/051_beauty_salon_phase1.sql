-- Request I (صالون تجميل) phase 1 — safe additive schema widening only. Nothing here touches
-- cashier/ZATCA flows or DEFAULT_ADMIN_ONE. Every widened CHECK uses the same "rebuild into a
-- _new table, copy, drop, rename" convention already established by migrations 046/049 (SQLite
-- cannot ALTER a CHECK in place) — zero behavioural change for existing rows/callers.

-- ---------------------------------------------------------------------------------------
-- 0) companies.business_type: widen with 'beauty_salon' (config/businessTypes.js's own
-- BUSINESS_TYPES array is a separate, already-generic concern — this is the DB-level CHECK
-- migration 049 itself introduced, which also needs the new value or "بيانات المنشأة" rejects
-- it outright). Same full-table-rebuild convention, copying every column 030-050 added.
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
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','govt_office','beauty_salon','custom','other')),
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
-- 1) appointments.status: widen from 4 values (scheduled/completed/cancelled/no_show) to the
-- 7 the request lists (booked/confirmed/arrived/in-service/complete/cancelled/no-show).
-- 'scheduled' IS 'booked' (no rename — every existing row/caller keeps working); 'confirmed',
-- 'arrived', 'in_service' are new. 'completed'/'cancelled'/'no_show' unchanged.
CREATE TABLE appointments_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  resource_type text NOT NULL,
  resource_id uuid,
  appointment_type text NOT NULL,
  ref_type text,
  ref_id uuid,
  customer_entity_id uuid REFERENCES subledger_entities(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'confirmed', 'arrived', 'in_service', 'completed', 'cancelled', 'no_show')),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  is_demo boolean NOT NULL DEFAULT false
);
INSERT INTO appointments_new SELECT * FROM appointments;
DROP TABLE appointments;
ALTER TABLE appointments_new RENAME TO appointments;
CREATE INDEX idx_appointments_resource ON appointments(resource_type, resource_id, starts_at);
CREATE INDEX idx_appointments_ref ON appointments(ref_type, ref_id);
CREATE INDEX idx_appointments_starts ON appointments(starts_at);
CREATE INDEX idx_appointments_is_demo ON appointments(is_demo) WHERE is_demo;

-- ---------------------------------------------------------------------------------------
-- 2) Generic resource working-hours + leave/unavailability — confirmed gap: no availability
-- concept existed anywhere (services/appointments.js only ever conflict-checked against other
-- appointments, never against a resource's own working hours). Built generic
-- (resource_type/resource_id, same polymorphic convention as appointments itself), not
-- salon-forked, so any future sector's staff/room/device scheduling can reuse it unchanged.
CREATE TABLE resource_schedules (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  weekday integer NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time text NOT NULL,
  end_time text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_resource_schedules_resource ON resource_schedules(resource_type, resource_id, weekday);

CREATE TABLE resource_leaves (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_resource_leaves_resource ON resource_leaves(resource_type, resource_id, starts_at);

-- ---------------------------------------------------------------------------------------
-- 3) commission_rules: widen scope_type with a fourth value 'staff' (coordinator-approved —
-- independent 1D rules with a priority fallback: staff-specific first, then the existing
-- department/transaction_type scope, then global; same table/columns, scope_value holds the
-- employee's subledger_entities.id as text like every other scope_value usage).
CREATE TABLE commission_rules_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  scope_type text NOT NULL CHECK (scope_type IN ('global', 'department', 'transaction_type', 'staff')),
  scope_value text,
  rate_percent numeric(6,2),
  fixed_amount numeric(18,2),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  is_demo boolean NOT NULL DEFAULT false
);
INSERT INTO commission_rules_new SELECT * FROM commission_rules;
DROP TABLE commission_rules;
ALTER TABLE commission_rules_new RENAME TO commission_rules;
CREATE INDEX idx_commission_rules_is_demo ON commission_rules(is_demo) WHERE is_demo;

-- ---------------------------------------------------------------------------------------
-- 4) deposits: widen kind with a fourth value 'package' (coordinator-approved — customer-keyed
-- like 'trust', VAT split at collection like 'advance', since a package IS consideration for an
-- already-identified bundle of services, just not yet consumed). total_sessions/
-- consumed_sessions are only meaningful for kind='package' (NULL/0 otherwise); expires_at
-- (already used by 'voucher') is reused directly for package validity — no new column needed
-- for that.
CREATE TABLE deposits_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  kind text NOT NULL CHECK (kind IN ('advance', 'security', 'voucher', 'trust', 'package')),
  ref_type text,
  ref_id uuid,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled', 'refunded')),
  note text,
  voucher_code text,
  expires_at timestamptz,
  total_sessions integer,
  consumed_sessions integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  is_demo boolean NOT NULL DEFAULT false,
  CHECK (kind IN ('trust', 'package') OR (ref_type IS NOT NULL AND ref_id IS NOT NULL))
);
INSERT INTO deposits_new (id, kind, ref_type, ref_id, customer_entity_id, status, note, voucher_code, expires_at, created_by, created_at, updated_at, is_demo)
  SELECT id, kind, ref_type, ref_id, customer_entity_id, status, note, voucher_code, expires_at, created_by, created_at, updated_at, is_demo FROM deposits;
DROP TABLE deposits;
ALTER TABLE deposits_new RENAME TO deposits;
CREATE INDEX idx_deposits_ref ON deposits(ref_type, ref_id);
CREATE INDEX idx_deposits_status ON deposits(status);
CREATE INDEX idx_deposits_customer_kind ON deposits(customer_entity_id, kind, status);
CREATE UNIQUE INDEX idx_deposits_voucher_code ON deposits(voucher_code) WHERE voucher_code IS NOT NULL;
CREATE INDEX idx_deposits_is_demo ON deposits(is_demo) WHERE is_demo;

-- ---------------------------------------------------------------------------------------
-- 4b) pos_invoice_lines: optional per-line executing-staff attribution (multi-staff-per-
-- invoice — a different stylist per service on the same ticket). Plain ADD COLUMN, no CHECK,
-- no table rebuild needed. NULL for every existing line/caller (apparel's single
-- salesperson_id on the invoice header is untouched and stays the only attribution it uses).
ALTER TABLE pos_invoice_lines ADD COLUMN staff_entity_id uuid REFERENCES subledger_entities(id);

-- ---------------------------------------------------------------------------------------
-- 5) items: default duration in minutes, for any sellable service-nature item (generic — not
-- salon-specific; tailoring/govt-office services could use it too). Plain ADD COLUMN, no CHECK
-- involved, so no table rebuild needed.
ALTER TABLE items ADD COLUMN default_duration_minutes integer;

-- ---------------------------------------------------------------------------------------
-- 6) employee_payouts: a thin log table for the new "تسوية مستحقات موظف" screen (closes the
-- pre-existing gap — nothing anywhere has ever paid down account 2250 before this). The actual
-- accounting is one ordinary journal entry (Dr 2250 / Cr cash-or-bank, no entityId — see
-- staff_payable_accruals below for why), posted exactly like a supplier payment
-- (routes/suppliers.js's /:id/payments) — this table only exists so the screen can list an
-- employee's payout history, and compute their outstanding balance, without parsing
-- journal_lines by hand.
CREATE TABLE employee_payouts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  employee_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  pay_account_id uuid NOT NULL REFERENCES accounts(id),
  cashier_id uuid REFERENCES subledger_entities(id),
  note text,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_employee_payouts_employee ON employee_payouts(employee_entity_id);

-- 7) staff_payable_accruals: per-employee breakdown of what's been accrued to account 2250
-- for commissions/tips (migration 037's own work_order_labor already does this for direct-
-- labor wages — this is the SAME "side table outside the journal's entity system" convention,
-- not a new one — see migration 049's header for why: postJournalEntry rejects an entityId
-- whose control_account_id doesn't match the line's account, and employee entities belong to
-- 1500, not 2250, so 2250's own journal lines can never carry entityId). The employee's
-- outstanding 2250 balance for the payout screen = SUM(work_order_labor.amount) +
-- SUM(staff_payable_accruals.amount) - SUM(employee_payouts.amount), all keyed by
-- employee_entity_id — three plain side tables, no GL entity-scoping involved.
CREATE TABLE staff_payable_accruals (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  employee_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  kind text NOT NULL CHECK (kind IN ('commission', 'tip')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  source_type text NOT NULL,
  source_id uuid,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_staff_payable_accruals_employee ON staff_payable_accruals(employee_entity_id);
CREATE INDEX idx_staff_payable_accruals_source ON staff_payable_accruals(source_type, source_id);
