-- إدارة الفنادق والشقق المفروشة (PMS مبسّط) — المرحلة 1. قالب نشاط جديد "فندق وشقق" (hotel).
--
-- ما أُعيد استخدامه بلا جداول موازية (قُرئ الكود فعلياً قبل البناء):
-- - منع تعارض الحجز: جدول appointments ومحرّكه (services/appointments.js) كما هما. "غرفة × مدى
--   ليالٍ" هو نفسه "مورد × [بداية، نهاية)": resource_type='hotel_room'، البداية = منتصف ليل يوم
--   الوصول والنهاية = منتصف ليل يوم المغادرة. المجال نصف المفتوح الموجود أصلاً يجعل وصول ضيف يوم
--   مغادرة آخر غير متعارض. ما لا يحتمله appointments (سعر كل ليلة، النزيل، الحساب) في hotel_stays.
-- - إخراج غرفة من الخدمة لمدة: resource_leaves. والصيانة: work_orders بـref_type='hotel_room'؛
--   حالة التشغيل (متاحة/مشغولة/خارج الخدمة) تُشتق وقت القراءة ولا تُخزَّن، فلا تنحرف عن مصدرها.
-- - العربون: deposits kind='advance' بـref_type='hotel_folio'؛ والضمان kind='lease_security'
--   بـref_type='hotel_stay'. لا أنواع جديدة، فلا إعادة بناء لجدول deposits.
-- - العقد الشهري: recurring_contracts/runs بـref_type='hotel_stay'. قراءات الكهرباء/الماء:
--   كتالوج utility_charge_types نفسه. النزيل والشركة: بطاقة العميل نفسها (1100).
-- - المرفقات: tailoring_attachments. الغرفة والخدمة صنفان خدميان في items، فتعمل قوائم الأسعار
--   وسطور الفاتورة (pos_invoice_lines.item_id إلزامي) دون تعديل.
--
-- companies وحدها يُعاد بناؤها (توسيع قيد CHECK)؛ كل ما عداها إضافة أعمدة أو جداول.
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
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','govt_office','beauty_salon','fuel_station','property_management','property_management_agency','hotel','custom','other')),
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
  loyalty_enabled boolean NOT NULL DEFAULT true,
  lease_invoice_lead_days integer NOT NULL DEFAULT 7,
  -- حد تنبيه تجاوز سقف مصروفات الصيانة بدون موافقة المالك (بند 2) — افتراضي عام يمكن أن يُضبط
  -- لكل عقد إدارة أيضاً (management_contracts.expense_approval_threshold يتغلّب عليه إن وُجد).
  owner_expense_default_threshold numeric(18,2)
);
INSERT INTO companies_new SELECT * FROM companies;
DROP TABLE companies;
ALTER TABLE companies_new RENAME TO companies;

-- ---------------------------------------------------------------------------------------
-- الحسابات. 1130 أصل وسيط: إيراد استحق بالتدقيق الليلي ولم يُفوتَر بعد. بلا حساب تحليلي لأن
-- تفصيله في hotel_folio_charges (invoice_id IS NULL)، ويطابقه تقرير مطابقة الأرصدة.
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('1130', 'إيراد مستحق على نزلاء مقيمين (غير مفوتر)', 'asset', false, NULL, 'operating', NULL),
  ('4300', 'إيراد الإيواء والغرف', 'revenue', false, NULL, 'operating', NULL),
  ('4310', 'إيراد خدمات فندقية إضافية', 'revenue', false, NULL, 'operating', NULL);

-- قوائم الأسعار: مدى تاريخ و/أو أيام أسبوع وأولوية. كلها NULL/0 لكل قائمة قائمة، وresolvePrice
-- (الكاشير/أوامر البيع) لا يقرأها إطلاقاً؛ يقرؤها resolveDatedPrice الجديد وحده.
ALTER TABLE price_lists ADD COLUMN valid_from date;
ALTER TABLE price_lists ADD COLUMN valid_to date;
ALTER TABLE price_lists ADD COLUMN weekdays text;
ALTER TABLE price_lists ADD COLUMN priority integer NOT NULL DEFAULT 0;

-- إعدادات الفندق (صف واحد). كل نسبة/مدة NULL عمداً حتى يضبطها المدير: لا سياسة إلغاء مفترضة.
CREATE TABLE hotel_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  business_date date,
  check_in_time text,
  check_out_time text,
  free_cancel_hours integer,
  late_cancel_forfeit_percent numeric(5,2) CHECK (late_cancel_forfeit_percent BETWEEN 0 AND 100),
  no_show_forfeit_percent numeric(5,2) CHECK (no_show_forfeit_percent BETWEEN 0 AND 100),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO hotel_settings (id) VALUES (1);

-- كتالوج بنود الفندق: خدمات (مغسلة/ميني بار)، إضافات ليلية (فطور/سرير)، ورسوم إيواء/بلدية.
-- المعاملة الضريبية إلزامية بلا قيمة افتراضية. الرسوم معطَّلة حتى يُدخل المستخدم قيمتها وحسابها.
CREATE TABLE hotel_charge_items (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL UNIQUE REFERENCES items(id),
  kind text NOT NULL CHECK (kind IN ('service', 'addon', 'fee')),
  calc_mode text NOT NULL DEFAULT 'amount' CHECK (calc_mode IN ('amount', 'percent_of_room')),
  rate numeric(18,4),
  tax_treatment text NOT NULL CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  account_id uuid REFERENCES accounts(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (calc_mode = 'amount' OR kind = 'fee')
);

CREATE TABLE hotel_room_types (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  item_id uuid NOT NULL UNIQUE REFERENCES items(id),
  name text NOT NULL UNIQUE,
  capacity integer NOT NULL CHECK (capacity > 0),
  description text,
  amenities text,
  monthly_rate numeric(18,2),
  tax_treatment text NOT NULL CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  revenue_account_id uuid REFERENCES accounts(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE hotel_rooms (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  room_no text NOT NULL UNIQUE,
  floor text,
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id),
  hk_status text NOT NULL DEFAULT 'clean' CHECK (hk_status IN ('dirty', 'clean', 'inspected')),
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- بيانات هوية النزيل في جدول منفصل لا في subledger_entities.extra: مسارات العملاء العامة تُعيد
-- extra كاملاً لكل الأدوار، فوضع رقم الهوية هناك تسريب مهما أُخفي في شاشات الفندق.
CREATE TABLE hotel_guests (
  customer_entity_id uuid PRIMARY KEY REFERENCES subledger_entities(id),
  id_type text CHECK (id_type IN ('national_id', 'iqama', 'passport', 'gcc_id', 'other')),
  id_number text,
  nationality text,
  email text,
  birth_date date,
  preferences text,
  is_blacklisted boolean NOT NULL DEFAULT false,
  blacklist_reason text,
  blacklisted_at timestamptz,
  blacklisted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_hotel_guests_id_number ON hotel_guests(id_number);

CREATE TABLE hotel_corporate_accounts (
  customer_entity_id uuid PRIMARY KEY REFERENCES subledger_entities(id),
  rate_price_list_id uuid REFERENCES price_lists(id),
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- source بلا CHECK، وexternal_channel/external_ref فريدان معاً: نقطة ربط Channel Manager لاحقاً
-- (تكرار استيراد نفس الحجز يُرفَض) دون إعادة بناء الجدول.
CREATE TABLE hotel_bookings (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  booking_no text NOT NULL UNIQUE,
  group_name text,
  guest_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  company_entity_id uuid REFERENCES subledger_entities(id),
  company_covers text NOT NULL DEFAULT 'none' CHECK (company_covers IN ('none', 'room', 'all')),
  source text NOT NULL,
  external_channel text,
  external_ref text,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (company_covers = 'none' OR company_entity_id IS NOT NULL)
);
CREATE UNIQUE INDEX idx_hotel_bookings_external ON hotel_bookings(external_channel, external_ref) WHERE external_ref IS NOT NULL;

-- إقامة = غرفة واحدة ضمن حجز (حجز المجموعة = عدة إقامات تحت حجز واحد).
CREATE TABLE hotel_stays (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  booking_id uuid NOT NULL REFERENCES hotel_bookings(id),
  room_id uuid NOT NULL REFERENCES hotel_rooms(id),
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id),
  guest_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  appointment_id uuid REFERENCES appointments(id),
  recurring_contract_id uuid REFERENCES recurring_contracts(id),
  arrival_date date NOT NULL,
  departure_date date NOT NULL,
  guests_count integer NOT NULL DEFAULT 1 CHECK (guests_count > 0),
  companions text,
  rate_mode text NOT NULL DEFAULT 'nightly' CHECK (rate_mode IN ('nightly', 'monthly')),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show')),
  checked_in_at timestamptz,
  checked_out_at timestamptz,
  status_reason text,
  status_date date,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (departure_date >= arrival_date)
);
CREATE INDEX idx_hotel_stays_room ON hotel_stays(room_id, status);
CREATE INDEX idx_hotel_stays_booking ON hotel_stays(booking_id);
CREATE INDEX idx_hotel_stays_dates ON hotel_stays(arrival_date, departure_date);

CREATE TABLE hotel_stay_nights (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  stay_id uuid NOT NULL REFERENCES hotel_stays(id) ON DELETE CASCADE,
  night_date date NOT NULL,
  rate numeric(18,2) NOT NULL CHECK (rate >= 0),
  list_rate numeric(18,2),
  price_list_id uuid REFERENCES price_lists(id),
  override_reason text,
  override_by uuid REFERENCES users(id),
  posted_at timestamptz,
  UNIQUE (stay_id, night_date)
);

CREATE TABLE hotel_stay_addons (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  stay_id uuid NOT NULL REFERENCES hotel_stays(id) ON DELETE CASCADE,
  charge_item_id uuid NOT NULL REFERENCES hotel_charge_items(id),
  qty numeric(18,2) NOT NULL DEFAULT 1 CHECK (qty > 0),
  unit_price numeric(18,2) NOT NULL CHECK (unit_price >= 0)
);

CREATE TABLE hotel_room_moves (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  stay_id uuid NOT NULL REFERENCES hotel_stays(id),
  from_room_id uuid NOT NULL REFERENCES hotel_rooms(id),
  to_room_id uuid NOT NULL REFERENCES hotel_rooms(id),
  move_date date NOT NULL,
  reason text NOT NULL,
  moved_by uuid REFERENCES users(id),
  moved_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- حساب النزيل. حساب لكل إقامة على النزيل، وحساب واحد للشركة على مستوى الحجز كله (stay_id NULL).
CREATE TABLE hotel_folios (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  folio_no text NOT NULL UNIQUE,
  booking_id uuid NOT NULL REFERENCES hotel_bookings(id),
  stay_id uuid REFERENCES hotel_stays(id),
  payer_type text NOT NULL CHECK (payer_type IN ('guest', 'company')),
  payer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'transferred')),
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((payer_type = 'guest') = (stay_id IS NOT NULL))
);
CREATE INDEX idx_hotel_folios_booking ON hotel_folios(booking_id);
CREATE INDEX idx_hotel_folios_payer ON hotel_folios(payer_entity_id, status);

-- كل مبلغ شامل الضريبة (اصطلاح النظام كله) مع تفكيكه وقت الترحيل، فيساوي مجموع الفاتورة مجموع
-- البنود بالهللة. kind='pos' بند مفوتَر أصلاً من الكاشير: يظهر في الحساب ولا يُعاد فوترته.
CREATE TABLE hotel_folio_charges (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  folio_id uuid NOT NULL REFERENCES hotel_folios(id),
  stay_id uuid REFERENCES hotel_stays(id),
  kind text NOT NULL CHECK (kind IN ('room', 'monthly', 'addon', 'service', 'fee', 'utility', 'damage', 'discount', 'pos')),
  charge_date date NOT NULL,
  item_id uuid REFERENCES items(id),
  description text NOT NULL,
  qty numeric(18,4) NOT NULL DEFAULT 1,
  net_amount numeric(18,2) NOT NULL,
  vat_amount numeric(18,2) NOT NULL,
  total_amount numeric(18,2) NOT NULL,
  tax_treatment text NOT NULL,
  account_id uuid REFERENCES accounts(id),
  discount_of_charge_id uuid REFERENCES hotel_folio_charges(id),
  reason text,
  meta text,
  journal_entry_id uuid REFERENCES journal_entries(id),
  invoice_id uuid REFERENCES pos_invoices(id),
  credit_note_id uuid REFERENCES pos_invoices(id),
  voided_at timestamptz,
  voided_by uuid REFERENCES users(id),
  void_reason text,
  void_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_hotel_charges_folio ON hotel_folio_charges(folio_id);
CREATE INDEX idx_hotel_charges_invoice ON hotel_folio_charges(invoice_id);
CREATE INDEX idx_hotel_charges_date ON hotel_folio_charges(charge_date, kind);

CREATE TABLE hotel_night_audits (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  business_date date NOT NULL UNIQUE,
  rooms_total integer NOT NULL,
  rooms_out_of_service integer NOT NULL,
  rooms_occupied integer NOT NULL,
  rooms_sold integer NOT NULL,
  room_revenue_net numeric(18,2) NOT NULL,
  report text NOT NULL,
  closed_by uuid REFERENCES users(id),
  closed_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE hotel_housekeeping_tasks (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  room_id uuid NOT NULL REFERENCES hotel_rooms(id),
  task_date date NOT NULL,
  employee_entity_id uuid REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'inspected')),
  note text,
  done_at timestamptz,
  done_by uuid REFERENCES users(id),
  inspected_at timestamptz,
  inspected_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (room_id, task_date)
);

CREATE TABLE hotel_incidents (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  kind text NOT NULL CHECK (kind IN ('lost', 'found', 'damage')),
  room_id uuid NOT NULL REFERENCES hotel_rooms(id),
  stay_id uuid REFERENCES hotel_stays(id),
  description text NOT NULL,
  estimated_value numeric(18,2),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution text,
  incident_date date NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
