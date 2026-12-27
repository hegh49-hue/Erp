-- طلب K (إدارة الأملاك والإيجارات) — المرحلة 1: قالب نشاط جديد "إدارة أملاك"، أملاك ووحدات
-- قابلة للتأجير، مستأجرون (امتداد لبطاقة العميل)، عقود إيجار بجدول استحقاقات مولَّد بالزيادة
-- السنوية وفترة السماح، فوترة دورية ضريبية، تحصيل وشيكات، أعمار ديون، تأمين مسترد، رسوم مرافق.
--
-- نتائج التحقيق (قُرئ الكود فعلياً قبل البناء):
-- - جدول الاستحقاقات والفوترة الدورية: migration 049 بنى بالفعل recurring_contracts/
--   recurring_contract_runs بشكل عام صراحةً "حتى تُعاد لاحقاً من إدارة الأملاك دون جدول جديد"
--   (انظر تعليقها هناك) — تُوسَّع هنا بالأعمدة التي تحتاجها الإيجارات فقط (الزيادة السنوية، فترة
--   السماح، توقيت الدفع)، ولا تُبنى آلية فوترة دورية موازية. دالتا generateDueRecurringRuns
--   وapproveRecurringRun في services/govtTransactions.js تبقيان كما هما تماماً لمكتب الخدمات؛
--   عقود الإيجار تُنشئ جدولها الكامل دفعة واحدة عند توقيع العقد (not lazily) عبر دالة جديدة في
--   services/leases.js، وتضبط next_invoice_date = تاريخ بعد نهاية العقد حتى لا يلتقطها
--   generateDueRecurringRuns أبداً — صفر تغيير سلوك لمكتب الخدمات.
-- - مستندات الملك المنتهية (صك/رخصة/دفاع مدني/تأمين بتاريخ انتهاء وتنبيه): نفس شكل
--   customer_documents تماماً (migration 049) — تُوسَّع بعمود property_id اختياري بدل جدول جديد
--   مطابق، مع قيد CHECK يفرض وجود مرجع واحد فقط (نفس أسلوب توسيع جدول deposits لإضافة kind
--   جديد).
-- - المرفقات الحرة لكل من الملك والعقد: tailoring_attachments (migration 040) عام أصلاً
--   (doc_type غير مقيَّد بقيد CHECK) — يُستخدَم كما هو بـdoc_type='property'/'lease'، بلا أي
--   تعديل على الجدول.
-- - سند القبض وتخصيصه على فواتير محددة: routes/customers.js's POST /:id/receipts +
--   customer_receipt_allocations (migration 034) عامّان بالفعل لأي عميل (يشمل المستأجر، فهو
--   مجرّد عميل بنوع "tenant") — يُستخدَمان كما هما تماماً لتسوية استحقاقات الإيجار، فقط
--   `receiptAccountCode` يُوسَّع هنا ليشمل '1000' (نقداً) إضافة إلى '1010' الحالي.
-- - أعمار الديون حسب تاريخ الاستحقاق: routes/reportsCustomers.js's /invoice-aging يقرأ أي
--   pos_invoices بـdoc_type='sale' وcustomer_id محدَّد وdue_date — يعمل فوراً لفواتير الإيجار
--   دون أي تعديل، طالما approveLeaseScheduleRun يملأ due_date (مثل فواتير المبيعات الآجلة).
-- - التأمين المسترد (الضمان): deposits (migration 038/046) لديه kind='security' لكنه مبني على
--   أصول مادية (deposit_assets لكل عنصر مؤمَّن عليه بقيمة مفردة) — غير مناسب لمبلغ نقدي واحد
--   يُخصَم منه مبلغ تحكيمي (متأخرات/أضرار) عند الإخلاء لا قيمة أصل بعينه. أُضيف kind='lease_security'
--   جديد على نفس جدول deposits (بلا جدول جديد)، مربوط بـref_type/ref_id كالعادة، يُسوَّى عبر
--   settleDepositCore الموجودة بلا أي تعديل (تأخذ أي invoiceId/invoiceTotal، لا تهتم بـref_type)
--   ويُرَد المتبقي عبر دالة جديدة تماثل refundTrustDeposit تماماً. يستخدم نفس حساب 2300 الذي
--   يستخدمه kind='security' أصلاً (نفس الفكرة المحاسبية: تأمين مسترد من عميل).
-- - الشركات/الشيكات: لا يوجد أي سجل شيكات في النظام حالياً (تأكَّد بالبحث) — جدول جديد فعلاً،
--   لكن تسوية الشيك على استحقاقات محددة تُسجَّل في customer_receipt_allocations نفسها (الموجودة
--   أصلاً)، لا جدول تخصيص موازٍ.
-- - الإيجار النسبي من المبيعات وغرامة التأخير: كلاهما "مسودة اعتماد" حسب الطلب صراحة — تُمثَّل
--   كصفوف إضافية في recurring_contract_runs نفسها (أعمدة is_late_fee/is_percentage_rent) بدل
--   جداول مسودات منفصلة، فتمرّ عبر نفس خطوة الاعتماد الموجودة أصلاً.
-- آمنة/إضافية بالكامل: كل قيد CHECK مُوسَّع يتبع أسلوب "إعادة بناء الجدول، نسخ، حذف، إعادة
-- تسمية" المعتاد (SQLite لا يُعدِّل قيد CHECK في مكانه)؛ كل ما عداه ALTER TABLE ADD COLUMN أو
-- CREATE TABLE جديد. لا شيء هنا يمسّ الكاشير أو ZATCA أو DEFAULT_ADMIN_ONE.

-- ---------------------------------------------------------------------------------------
-- 0) companies.business_type: توسيع لإضافة 'property_management'.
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
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','govt_office','beauty_salon','fuel_station','property_management','custom','other')),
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
  -- عدد الأيام قبل استحقاق قسط الإيجار التي تظهر فيه مسودة الفاتورة جاهزة للاعتماد (بند 5) —
  -- لا توليد فعلي يحدث عند هذا الحد؛ الجدول الكامل مولَّد مسبقاً أصلاً (انظر أعلاه)، وهذا مجرّد
  -- فلتر عرض فيما هو "جاهز الآن" في شاشة الاعتماد.
  lease_invoice_lead_days integer NOT NULL DEFAULT 7
);
INSERT INTO companies_new SELECT *, 7 FROM companies;
DROP TABLE companies;
ALTER TABLE companies_new RENAME TO companies;

-- ---------------------------------------------------------------------------------------
-- 1) حسابان جديدان: إيراد إيجارات (المنشأة هنا مالك/مؤجِّر، بخلاف 5300 "إيجارات" الحالي الذي هو
-- مصروف إيجار تدفعه المنشأة كمستأجرة لنفسها في قطاعات أخرى)، وأوراق قبض تحت التحصيل (الشيكات
-- المقبوضة ولم تُحصَّل بعد بنكياً).
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('4100', 'إيرادات إيجارات', 'revenue', false, NULL, 'operating', NULL),
  ('1120', 'أوراق قبض تحت التحصيل', 'asset', false, NULL, 'operating', NULL);

-- ---------------------------------------------------------------------------------------
-- 2) مستندات منتهية الصلاحية عامة: توسيع customer_documents بعمود property_id اختياري بدل جدول
-- جديد مطابق — قيد CHECK يفرض مرجعاً واحداً فقط (عميل أو ملك)، فلا يتأثر أي استعلام حالي لمكتب
-- الخدمات (customer_entity_id يبقى كما هو لكل صف موجود، property_id يبقى NULL له).
CREATE TABLE customer_documents_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid REFERENCES subledger_entities(id),
  property_id uuid,
  doc_type text NOT NULL,
  doc_number text,
  issue_date date,
  expiry_date date,
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  is_demo boolean NOT NULL DEFAULT false,
  CHECK ((customer_entity_id IS NOT NULL) <> (property_id IS NOT NULL))
);
INSERT INTO customer_documents_new (id, customer_entity_id, property_id, doc_type, doc_number, issue_date, expiry_date, note, is_active, created_by, created_at, is_demo)
  SELECT id, customer_entity_id, NULL, doc_type, doc_number, issue_date, expiry_date, note, is_active, created_by, created_at, is_demo FROM customer_documents;
DROP TABLE customer_documents;
ALTER TABLE customer_documents_new RENAME TO customer_documents;
CREATE INDEX idx_customer_documents_customer ON customer_documents(customer_entity_id);
CREATE INDEX idx_customer_documents_property ON customer_documents(property_id);
CREATE INDEX idx_customer_documents_expiry ON customer_documents(expiry_date) WHERE is_active;

-- ---------------------------------------------------------------------------------------
-- 3) عقود متكررة (migration 049): توسيع بما تحتاجه الإيجارات فقط — الزيادة السنوية (نسبة أو
-- مبلغ، أحدهما فقط)، فترة السماح بالأيام، توقيت الدفع (مقدماً/مؤخراً)، ودورية نصف سنوية لم تكن
-- موجودة. السلوك الحالي لمكتب الخدمات غير متأثر: كل الأعمدة الجديدة NULL/افتراضية للصفوف الحالية.
CREATE TABLE recurring_contracts_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  ref_type text,
  ref_id uuid,
  description text NOT NULL,
  period_type text NOT NULL CHECK (period_type IN ('monthly', 'quarterly', 'semi_annual', 'annual')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  revenue_account_id uuid REFERENCES accounts(id),
  tax_treatment text NOT NULL DEFAULT 'taxable' CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  start_date date NOT NULL,
  end_date date,
  next_invoice_date date NOT NULL,
  renewal_alert_days integer NOT NULL DEFAULT 30,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'cancelled')),
  -- أعمدة الإيجار فقط (NULL لعقود مكتب الخدمات):
  escalation_percent numeric(6,3),
  escalation_amount numeric(18,2),
  grace_period_days integer NOT NULL DEFAULT 0,
  pay_timing text NOT NULL DEFAULT 'advance' CHECK (pay_timing IN ('advance', 'arrears')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  is_demo boolean NOT NULL DEFAULT false,
  CHECK (escalation_percent IS NULL OR escalation_amount IS NULL)
);
INSERT INTO recurring_contracts_new (id, customer_entity_id, ref_type, ref_id, description, period_type, amount, revenue_account_id, tax_treatment, start_date, end_date, next_invoice_date, renewal_alert_days, status, created_by, created_at, is_demo)
  SELECT id, customer_entity_id, ref_type, ref_id, description, period_type, amount, revenue_account_id, tax_treatment, start_date, end_date, next_invoice_date, renewal_alert_days, status, created_by, created_at, is_demo FROM recurring_contracts;
DROP TABLE recurring_contracts;
ALTER TABLE recurring_contracts_new RENAME TO recurring_contracts;
CREATE INDEX idx_recurring_contracts_customer ON recurring_contracts(customer_entity_id);
CREATE INDEX idx_recurring_contracts_next ON recurring_contracts(next_invoice_date) WHERE status = 'active';

-- دورات الفوترة: تاريخ استحقاق فعلي (لِـdue_date على الفاتورة الناتجة ولأعمار الديون)، وعلامتا
-- "فترة سماح" و"غرامة تأخير/إيجار نسبي" (بدل جدولي مسودات منفصلين — بند 7).
ALTER TABLE recurring_contract_runs ADD COLUMN due_date date;
ALTER TABLE recurring_contract_runs ADD COLUMN is_grace boolean NOT NULL DEFAULT false;
ALTER TABLE recurring_contract_runs ADD COLUMN is_late_fee boolean NOT NULL DEFAULT false;
ALTER TABLE recurring_contract_runs ADD COLUMN is_percentage_rent boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------------------
-- 3ب) deposits: توسيع kind بقيمة خامسة 'lease_security' — تأمين إيجار نقدي بحت (مبلغ إجمالي
-- واحد لكل عقد، يُخصَم منه مبلغ تحكيمي عند الإخلاء عبر settleDepositCore الموجودة بلا أي تعديل،
-- لا عبر deposit_assets المبنية لأصول مادية مفردة القيمة). مربوط بـref_type='lease'/ref_id =
-- lease.id كالعادة. يستخدم حساب 2300 نفسه الذي يستخدمه kind='security' أصلاً.
CREATE TABLE deposits_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  kind text NOT NULL CHECK (kind IN ('advance', 'security', 'voucher', 'trust', 'package', 'lease_security')),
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
INSERT INTO deposits_new (id, kind, ref_type, ref_id, customer_entity_id, status, note, voucher_code, expires_at, total_sessions, consumed_sessions, created_by, created_at, updated_at, is_demo)
  SELECT id, kind, ref_type, ref_id, customer_entity_id, status, note, voucher_code, expires_at, total_sessions, consumed_sessions, created_by, created_at, updated_at, is_demo FROM deposits;
DROP TABLE deposits;
ALTER TABLE deposits_new RENAME TO deposits;
CREATE INDEX idx_deposits_ref ON deposits(ref_type, ref_id);
CREATE INDEX idx_deposits_status ON deposits(status);
CREATE INDEX idx_deposits_customer_kind ON deposits(customer_entity_id, kind, status);
CREATE UNIQUE INDEX idx_deposits_voucher_code ON deposits(voucher_code) WHERE voucher_code IS NOT NULL;

-- ---------------------------------------------------------------------------------------
-- 4) الأملاك والوحدات.
CREATE TABLE properties (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  address text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE property_units (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  code text NOT NULL,
  description text,
  area_sqm numeric(10,2),
  unit_type text,
  status text NOT NULL DEFAULT 'vacant' CHECK (status IN ('vacant', 'leased', 'maintenance')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (property_id, code)
);

-- ---------------------------------------------------------------------------------------
-- 5) العقد نفسه — الشروط التجارية الخاصة بالإيجار (غير دورة الفوترة الموسَّعة أعلاه)، مربوط
-- بصف واحد في recurring_contracts يُنشئه services/leases.js عند التوقيع (ref_type='lease').
CREATE TABLE leases (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  recurring_contract_id uuid NOT NULL UNIQUE REFERENCES recurring_contracts(id),
  lease_no text,
  lease_registered_at date,
  tenant_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  security_deposit_amount numeric(18,2) NOT NULL DEFAULT 0,
  security_deposit_id uuid REFERENCES deposits(id),
  -- غرامة التأخير والإيجار النسبي اختياريان تماماً، ولا قيمة افتراضية مخترَعة لأي منهما.
  late_fee_percent numeric(6,3),
  late_fee_amount numeric(18,2),
  percentage_rent_percent numeric(6,3),
  percentage_rent_min numeric(18,2),
  renewal_terms text,
  revenue_recognition_method text NOT NULL DEFAULT 'accrual' CHECK (revenue_recognition_method IN ('accrual', 'straight_line')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'renewed', 'terminated', 'expired')),
  renewed_from_lease_id uuid REFERENCES leases(id),
  terminated_at date,
  termination_note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_leases_tenant ON leases(tenant_entity_id);

CREATE TABLE lease_units (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  lease_id uuid NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  unit_id uuid NOT NULL REFERENCES property_units(id),
  UNIQUE (lease_id, unit_id)
);

-- سجل تعديلات العقد ومن عدّله — صف واحد لكل حدث تعديل، لا سطر لكل حقل (كافٍ لمتابعة "من/متى/ماذا
-- تغيّر" دون تعقيد جدول إضافي).
CREATE TABLE lease_amendments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  lease_id uuid NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  changes_json text NOT NULL,
  reason text,
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------------------------------
-- 6) رسوم المرافق والخدمات (بند 9) — بنود قابلة للتعريف، تُفوتَر بمبلغ ثابت أو بفرق قراءتي عدّاد
-- (نفس فكرة قراءة عدّاد الطرمبة في محطة الوقود، مرحَّلة كمكوّن فاتورة منفصل أو ضمن فاتورة الإيجار
-- نفسها — لا جدول دورات موازٍ، تُستهلَك مباشرة في دالة الاعتماد).
CREATE TABLE utility_charge_types (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  billing_mode text NOT NULL CHECK (billing_mode IN ('fixed', 'metered')),
  unit_price numeric(18,4),
  revenue_account_id uuid REFERENCES accounts(id),
  tax_treatment text NOT NULL DEFAULT 'taxable' CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE lease_utility_charges (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  lease_id uuid NOT NULL REFERENCES leases(id),
  charge_type_id uuid NOT NULL REFERENCES utility_charge_types(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  previous_reading numeric(18,3),
  current_reading numeric(18,3),
  fixed_amount numeric(18,2),
  computed_amount numeric(18,2) NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'invoiced', 'cancelled')),
  invoice_id uuid REFERENCES pos_invoices(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_lease_utility_charges_lease ON lease_utility_charges(lease_id);

-- ---------------------------------------------------------------------------------------
-- 7) سجل الشيكات (بند 6) — لا يوجد أي شكل مطابق في النظام حالياً. التخصيص على استحقاقات/فواتير
-- محددة عبر customer_receipt_allocations الموجود أصلاً (invoice_id + journal_entry_id)، فلا
-- حاجة لجدول تخصيص جديد.
CREATE TABLE cheques (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  lease_id uuid REFERENCES leases(id),
  cheque_number text NOT NULL,
  bank_name text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'in_hand' CHECK (status IN ('in_hand', 'deposited', 'collected', 'bounced', 'replaced')),
  replaced_by_cheque_id uuid REFERENCES cheques(id),
  receipt_journal_entry_id uuid REFERENCES journal_entries(id),
  collection_journal_entry_id uuid REFERENCES journal_entries(id),
  bounce_journal_entry_id uuid REFERENCES journal_entries(id),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_cheques_customer ON cheques(customer_entity_id);
CREATE INDEX idx_cheques_due ON cheques(due_date) WHERE status IN ('in_hand', 'deposited');

-- ملاحظة: الصلاحية الدقيقة الجديدة (lease_financial_adjustment_approve) تُضاف في
-- backend/src/config/permissions.js فقط — لا يوجد جدول permissions في قاعدة البيانات أصلاً
-- (الصلاحيات قائمة تطبيق ثابتة، تُمنَح للمستخدم عبر user_permissions الموجود، كما تؤكِّد كل
-- الصلاحيات الدقيقة السابقة).
