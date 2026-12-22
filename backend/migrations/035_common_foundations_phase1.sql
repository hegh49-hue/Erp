-- Common-foundations initiative, Phase 1: units of measure + conversion, fractional
-- quantities, multi-price-lists, generic custom fields, item variants, and the
-- activity-template gating these all plug into. Designed to be reused by every business
-- type (restaurant, retail, factory/sweets, distributor, fabric/tailoring, produce, car
-- service, ...) via an "activity template" (companies.business_type) rather than being
-- built once per sector — see services/units.js, services/priceLists.js,
-- services/customFields.js, backend/src/config/businessTypes.js.
--
-- Every change below is additive/nullable or a safe table-rebuild-with-copy (SQLite can't
-- ALTER a CHECK in place — see 025_username_login.sql for the precedent). No existing row,
-- column meaning, or query is changed: a plain `qty` column on any document line keeps
-- meaning exactly what it always meant (a quantity in the item's STOCK unit) — the new
-- `unit_id`/`entered_qty` pair on those tables is a purely-additional, purely-display
-- record of what the user actually typed (e.g. "2 كرتون"), never fed back into inventory or
-- COGS math. This keeps every existing downstream consumer (returns, cancellations,
-- production, reservations, reports, trial-balance tie-out) working unchanged.

-- ---------------------------------------------------------------------------------------
-- 1) Widen business_type with the new activity-template set. 'custom' is special: it means
-- "show everything, no template filtering" (see frontend's bizTypeVisible() helper).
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
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','custom','other'))
);
INSERT INTO companies_new SELECT
  id, name, vat_number, phone, address, logo, created_at, updated_at,
  business_day_start_hour, loyalty_riyal_per_point, loyalty_point_value, currency_denominations,
  branch_order_auto_convert, branch_order_auto_convert_time, branch_order_last_auto_run_date,
  production_source_warehouse_id, production_target_warehouse_id,
  reservation_cancellation_policy, reservation_cancellation_forfeit_percent, reservation_unpaid_alert_hours,
  backup_dir, backup_daily_time, backup_retention_count, backup_last_auto_date,
  printer_customer_name, printer_kitchen_name, printer_customer_copies, printer_paper_width_mm,
  printer_use_arabic_indic_digits, backup_peak_hours, device_id,
  smtp_host, smtp_port, smtp_user, smtp_password_enc, smtp_sender, smtp_secure,
  login_show_fiscal_year, fiscal_year_start_month, commercial_registration, business_type
FROM companies;
DROP TABLE companies;
ALTER TABLE companies_new RENAME TO companies;

-- ---------------------------------------------------------------------------------------
-- 2) Units of measure. decimal_places lets each unit pick its own display/rounding
-- precision (e.g. قطعة=0, متر=3) — see services/units.js roundQty(). applicable_biz_types
-- is a JSON array of business_type codes (NULL = shown for every template) — purely a
-- "don't clutter the picker" convenience, never an access restriction.
CREATE TABLE units (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  name_ar text NOT NULL,
  decimal_places integer NOT NULL DEFAULT 0 CHECK (decimal_places BETWEEN 0 AND 3),
  applicable_biz_types text,
  is_active boolean NOT NULL DEFAULT true
);
INSERT INTO units (code, name_ar, decimal_places) VALUES
  ('piece', 'قطعة', 0),
  ('kg', 'كجم', 3),
  ('g', 'جم', 0),
  ('l', 'لتر', 3),
  ('ml', 'مل', 0),
  ('m', 'متر', 3),
  ('cm', 'سم', 0),
  ('box', 'صندوق', 0),
  ('carton', 'كرتون', 0),
  ('roll', 'رول', 3),
  ('sack', 'شوال', 0),
  ('bundle', 'حزمة', 0),
  ('dozen', 'دزينة', 0);

-- Universal, item-independent conversions (always true regardless of which item uses them —
-- contrast with item_units below, whose factor is specific to one item, e.g. "a carton of
-- nails" vs "a carton of screws" hold different piece counts).
CREATE TABLE unit_conversions (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  from_unit_id uuid NOT NULL REFERENCES units(id),
  to_unit_id uuid NOT NULL REFERENCES units(id),
  factor numeric(18,6) NOT NULL CHECK (factor > 0),
  UNIQUE (from_unit_id, to_unit_id)
);
INSERT INTO unit_conversions (from_unit_id, to_unit_id, factor)
  SELECT (SELECT id FROM units WHERE code='kg'), (SELECT id FROM units WHERE code='g'), 1000
  UNION ALL SELECT (SELECT id FROM units WHERE code='g'), (SELECT id FROM units WHERE code='kg'), 0.001
  UNION ALL SELECT (SELECT id FROM units WHERE code='l'), (SELECT id FROM units WHERE code='ml'), 1000
  UNION ALL SELECT (SELECT id FROM units WHERE code='ml'), (SELECT id FROM units WHERE code='l'), 0.001
  UNION ALL SELECT (SELECT id FROM units WHERE code='m'), (SELECT id FROM units WHERE code='cm'), 100
  UNION ALL SELECT (SELECT id FROM units WHERE code='cm'), (SELECT id FROM units WHERE code='m'), 0.01
  UNION ALL SELECT (SELECT id FROM units WHERE code='dozen'), (SELECT id FROM units WHERE code='piece'), 12
  UNION ALL SELECT (SELECT id FROM units WHERE code='piece'), (SELECT id FROM units WHERE code='dozen'), 0.083333;

-- ---------------------------------------------------------------------------------------
-- 3) Item-level unit roles + per-item alternate-unit factors. All nullable: when every one
-- of these stays null (every pre-existing item), behavior is 100% unchanged — the legacy
-- `items.unit` free-text column keeps meaning exactly what it always meant.
ALTER TABLE items ADD COLUMN stock_unit_id uuid REFERENCES units(id);
ALTER TABLE items ADD COLUMN purchase_unit_id uuid REFERENCES units(id);
ALTER TABLE items ADD COLUMN sell_unit_id uuid REFERENCES units(id);
ALTER TABLE items ADD COLUMN barcode text;
CREATE UNIQUE INDEX idx_items_barcode ON items(barcode) WHERE barcode IS NOT NULL;
-- Generic variant link (color×width, color×size, ... — whatever an activity template's
-- custom fields distinguish variants by; see custom_field_defs/custom_field_values below).
-- No fabric/size-matrix assumption baked in here at all.
ALTER TABLE items ADD COLUMN parent_item_id uuid REFERENCES items(id);
-- Opts an item into the generic batch/roll/lot mechanism (item_batches below) — any item
-- type can use it: a fabric roll, a paint drum, a cable spool, a sack of grain.
ALTER TABLE items ADD COLUMN uses_batches boolean NOT NULL DEFAULT false;

-- 1 `unit_id` of THIS item = `factor_to_stock` stock-units of THIS item. Lets two different
-- items both have a "كرتون" unit with different piece counts. Falls back to the universal
-- unit_conversions table (above) only when no item-specific row exists — see
-- services/units.js toStockQty()/fromStockQty().
CREATE TABLE item_units (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  unit_id uuid NOT NULL REFERENCES units(id),
  factor_to_stock numeric(18,6) NOT NULL CHECK (factor_to_stock > 0),
  UNIQUE (item_id, unit_id)
);

-- ---------------------------------------------------------------------------------------
-- 4) Generic batch/roll/lot tracking. One row per physical unit of stock that has its own
-- "how much of the original is left" (a fabric roll, a drum, a spool, a sack) — the
-- authoritative source for that, the same way stock_balances is the authoritative aggregate
-- (this is the per-batch detail ledger underneath it). lot_number/expiry_date are optional,
-- so the same table also covers plain lot/expiry tracking for items that don't care about
-- "remaining length" at all (just received 50 units of lot X expiring on date Y).
CREATE TABLE item_batches (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE RESTRICT,
  batch_no text NOT NULL,
  lot_number text,
  expiry_date date,
  original_qty numeric(18,4) NOT NULL CHECK (original_qty > 0),
  remaining_qty numeric(18,4) NOT NULL CHECK (remaining_qty >= 0),
  unit_id uuid REFERENCES units(id),
  status text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','depleted')),
  received_at date NOT NULL,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (item_id, batch_no),
  CHECK (remaining_qty <= original_qty)
);
CREATE INDEX idx_item_batches_item_wh ON item_batches(item_id, warehouse_id, status);
CREATE INDEX idx_item_batches_expiry ON item_batches(expiry_date);

-- Traces which batch a stock move actually drew from (null for everything else — fully
-- additive, every existing move/query is unaffected).
ALTER TABLE stock_moves ADD COLUMN batch_id uuid REFERENCES item_batches(id);

-- ---------------------------------------------------------------------------------------
-- 5) Multiple price lists: retail/wholesale/a specific customer's contract price are all
-- just price_lists of different `kind` — a "contract price" is a kind='customer_specific'
-- list assigned to exactly one customer (see subledger_entities.extra.defaultPriceListId,
-- the existing customer-field convention — 018_full_tax_invoice.sql). Several
-- price_list_items rows for the same item+unit with different min_qty implement quantity
-- breaks; resolution picks the highest min_qty that the requested qty still clears (see
-- services/priceLists.js resolvePrice()).
CREATE TABLE price_lists (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'other' CHECK (kind IN ('retail','wholesale','customer_specific','other')),
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO price_lists (name, kind, is_default) VALUES ('السعر الأساسي (تجزئة)', 'retail', true);
INSERT INTO price_lists (name, kind, is_default) VALUES ('سعر الجملة', 'wholesale', false);

CREATE TABLE price_list_items (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  price_list_id uuid NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  unit_id uuid REFERENCES units(id),
  min_qty numeric(18,4) NOT NULL DEFAULT 0,
  price numeric(18,2) NOT NULL,
  UNIQUE (price_list_id, item_id, unit_id, min_qty)
);
CREATE INDEX idx_price_list_items_item ON price_list_items(item_id);

-- Every price change (on items.price directly, or on any price_list_items row) gets logged
-- here — admin-visible history, never used to drive any calculation itself.
CREATE TABLE price_change_log (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  price_list_id uuid REFERENCES price_lists(id),
  unit_id uuid REFERENCES units(id),
  old_price numeric(18,2),
  new_price numeric(18,2) NOT NULL,
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note text
);
CREATE INDEX idx_price_change_log_item ON price_change_log(item_id, changed_at);

-- ---------------------------------------------------------------------------------------
-- 6) Generic custom fields: a field-definitions table + a typed EAV value table (chosen over
-- a single JSON blob so a 'number'/'date' field stays indexable/searchable/exportable
-- without parsing JSON per row — the one real requirement a plain JSON column can't satisfy
-- cheaply). entity_type is intentionally NOT a DB CHECK (SQLite can't widen one later
-- without a table rebuild — see 005_item_nature.sql) — it's validated at the app layer
-- against an extensible registry (backend/src/config/customFieldEntities.js) so a brand-new
-- document type can get custom fields later with zero migration. applicable_biz_types
-- mirrors units.applicable_biz_types (NULL = shown for every template).
CREATE TABLE custom_field_defs (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  entity_type text NOT NULL,
  field_key text NOT NULL,
  label text NOT NULL,
  field_type text NOT NULL CHECK (field_type IN ('text','number','date','select','attachment')),
  select_options text,
  is_required boolean NOT NULL DEFAULT false,
  is_searchable boolean NOT NULL DEFAULT false,
  display_order integer NOT NULL DEFAULT 0,
  applicable_biz_types text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (entity_type, field_key)
);

CREATE TABLE custom_field_values (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  field_def_id uuid NOT NULL REFERENCES custom_field_defs(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL,
  value_text text,
  value_number numeric(18,4),
  value_date date,
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (field_def_id, entity_id)
);
CREATE INDEX idx_custom_field_values_text ON custom_field_values(field_def_id, value_text);
CREATE INDEX idx_custom_field_values_number ON custom_field_values(field_def_id, value_number);
CREATE INDEX idx_custom_field_values_date ON custom_field_values(field_def_id, value_date);

-- Starter custom fields proving the mechanism end-to-end for the "أقمشة وتفصيل" template —
-- every other template starts with none, admin-configurable from the new settings screen.
INSERT INTO custom_field_defs (entity_type, field_key, label, field_type, is_searchable, display_order, applicable_biz_types) VALUES
  ('item', 'fabric_color', 'اللون', 'text', true, 1, '["fabric_tailoring"]'),
  ('item', 'fabric_width_cm', 'العرض (سم)', 'number', true, 2, '["fabric_tailoring"]'),
  ('item', 'fabric_composition', 'التركيب', 'text', false, 3, '["fabric_tailoring"]'),
  ('item', 'fabric_origin', 'المنشأ', 'text', false, 4, '["fabric_tailoring"]');

-- ---------------------------------------------------------------------------------------
-- 7) Additive unit_id/entered_qty on every document-line table where a human types a
-- quantity — purely a display/record of what they typed (see the file header note). `qty`
-- itself is untouched and keeps being the stock-unit quantity everywhere, so every existing
-- reader of `qty` (returns, cancellations, COGS, reports, trial-balance tie-out) needs zero
-- changes.
ALTER TABLE purchase_order_lines ADD COLUMN unit_id uuid REFERENCES units(id);
ALTER TABLE purchase_order_lines ADD COLUMN entered_qty numeric(18,4);
ALTER TABLE purchase_invoice_lines ADD COLUMN unit_id uuid REFERENCES units(id);
ALTER TABLE purchase_invoice_lines ADD COLUMN entered_qty numeric(18,4);
ALTER TABLE sales_quote_lines ADD COLUMN unit_id uuid REFERENCES units(id);
ALTER TABLE sales_quote_lines ADD COLUMN entered_qty numeric(18,4);
ALTER TABLE sales_order_lines ADD COLUMN unit_id uuid REFERENCES units(id);
ALTER TABLE sales_order_lines ADD COLUMN entered_qty numeric(18,4);
ALTER TABLE pos_invoice_lines ADD COLUMN unit_id uuid REFERENCES units(id);
ALTER TABLE pos_invoice_lines ADD COLUMN entered_qty numeric(18,4);
ALTER TABLE pos_invoice_lines ADD COLUMN batch_id uuid REFERENCES item_batches(id);
ALTER TABLE stock_count_lines ADD COLUMN unit_id uuid REFERENCES units(id);
ALTER TABLE stock_count_lines ADD COLUMN entered_qty numeric(18,4);
