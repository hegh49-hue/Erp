-- طلب R (شركة إدارة أملاك للغير) — طبقة محاسبية فوق وحدة الأملاك والإيجارات (طلب K، migration
-- 054). الشركة تدير عقارات ملّاك آخرين نيابةً عنهم: تحصّل الإيجار لحسابهم، تأخذ أتعاب إدارة،
-- وتحوّل الباقي. يُفعَّل عبر قالب نشاط جديد "إدارة أملاك للغير" (property_management_agency).
--
-- نتائج التحقيق (قُرئ الكود فعلياً قبل البناء) — القرار المعماري المحوري في هذا الطلب:
-- - "أمانات الملّاك" (الالتزام الجاري لكل مالك) تحتاج رصيداً جارياً يُقيَّد عليه عشرات المرات
--   (كل تحصيل إيجار، كل أتعاب، كل مصروف، كل صرف) طوال مدة عقد الإدارة، لا سجلاً واحداً يُفتح
--   ويُسوَّى مرة (شكل deposits.js الحالي بكل أنواعه الخمسة، بما فيها kind='trust' الأقرب شكلاً).
--   البديل الصحيح: subledger_entities نفسها عامة تماماً بالفعل (بلا عمود "نوع" على الإطلاق —
--   العميل والمورّد والصندوق والموظف كلهم صفوف subledger_entities عادية مربوطة بحساب تحكّم
--   مختلف؛ customers.js يُدرِج فيها مباشرة بلا جدول customers منفصل). فإضافة "مالك" كنوع جديد
--   لا تحتاج أي تعديل على subledger_entities نفسها — فقط توسيع accounts.subledger_type ليشمل
--   'owner'، وحساب تحكّم التزام جديد (2310). وrervices/reportsCommon.js's getSubledgerBalances/
--   getSubledgerAging عامتان تماماً (تُجمِّعان جدول journal_lines بحسب entity_id تحت أي
--   control_account_id) — فمجموع أرصدة الملّاك سيساوي بنيوياً رصيد حساب 2310 في ميزان المراجعة
--   تلقائياً (نفس الضمان الذي يملكه كل حساب عملاء/موردين حالياً)، دون أي كود تسوية إضافي.
-- - "مصروفات نيابة عن الغير": onbehalf_expenses (migration 049) أقرب شكلاً لكنه اتجاه عكسي —
--   هناك المنشأة تدفع فتُنشئ **ذمماً مدينة جديدة** على العميل (أصل، 1160). هنا العكس: المنشأة
--   تدفع من مال **تملكه بالفعل في أمانة المالك** (التزام قائم، 2310) فتُخصَم منه مباشرة —
--   جدول owner_expenses جديد بنفس أسلوب التتبّع (مرجع/مرفق/حالة اعتماد) لكن بقيد معاكس الاتجاه.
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
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','govt_office','beauty_salon','fuel_station','property_management','property_management_agency','custom','other')),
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
INSERT INTO companies_new SELECT *, NULL FROM companies;
DROP TABLE companies;
ALTER TABLE companies_new RENAME TO companies;

-- ---------------------------------------------------------------------------------------
-- 1) توسيع accounts.subledger_type لإضافة 'owner' — بلا أي تعديل على subledger_entities نفسها
-- (عامة أصلاً، انظر الشرح أعلاه). حسابا تحكّم جديدان: التزام أمانات الملّاك، وإيرادا الشركة
-- الحقيقيان الوحيدان في هذا الطلب (أتعاب الإدارة، وعمولة التأجير/التجديد) — بخلاف إيراد الإيجار
-- (4100) الذي لا يخصّ الشركة هنا إطلاقاً (مالك العقار طرف ثالث)، فتجنّباً لتضخيم إيراد الشركة
-- بمبالغ ليست له، يُقيَّد إيجار كل عقد "تحت إدارة" على 4100 عند الفوترة كالمعتاد (صفر تغيير على
-- services/leases.js's approveScheduleRun)، ثم يُعاد تصنيفه بالكامل خارج 4100 وإلى أمانة المالك
-- (2310) عند التحصيل الفعلي فقط — لا عند مجرد الفوترة، لأن رصيد أمانة المالك يجب أن يعكس نقداً
-- حقيقياً استُلم لا إيجاراً مفوتَراً لم يُحصَّل بعد (القيد الموصوف في البند 4 من المواصفة حرفياً:
-- "عند تسجيل سند قبض... ينشئ قيد").
CREATE TABLE accounts_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  has_subledger boolean NOT NULL DEFAULT false,
  subledger_type text CHECK (subledger_type IN ('customer','supplier','warehouse','cashbox','asset','employee','channel','owner')),
  cash_flow_category text NOT NULL DEFAULT 'operating' CHECK (cash_flow_category IN ('operating','investing','financing','excluded')),
  equity_move_type text CHECK (equity_move_type IN ('capital','retainedEarnings','dividends','reserves')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((has_subledger AND subledger_type IS NOT NULL) OR (NOT has_subledger))
);
INSERT INTO accounts_new SELECT * FROM accounts;
DROP TABLE accounts;
ALTER TABLE accounts_new RENAME TO accounts;

INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('2310', 'أمانات الملّاك', 'liability', true, 'owner', 'operating', NULL),
  ('4200', 'إيراد أتعاب إدارة أملاك', 'revenue', false, NULL, 'operating', NULL),
  ('4210', 'إيراد عمولة تأجير وتجديد عقود', 'revenue', false, NULL, 'operating', NULL);

-- ---------------------------------------------------------------------------------------
-- 2) ملكية العقار: جدول وصل بسيط (ملك واحد أو عدة ملّاك بنِسَب) — الملّاك أنفسهم صفوف
-- subledger_entities عادية (control_account_id = حساب 2310) بلا جدول owners منفصل، تماماً
-- كما customers.js لا يملك جدول customers منفصلاً، والحقول الخاصة (الهوية/السجل/الضريبي/الجوال/
-- العنوان/الحساب البنكي والآيبان) تعيش في عمود extra (JSON) نفسه بنفس الاصطلاح — الآيبان خلفه
-- صلاحية view_owner_bank_info الجديدة (لا يُعاد في أي استجابة API بلا هذه الصلاحية).
CREATE TABLE property_owners (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  owner_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  ownership_percent numeric(5,2) NOT NULL CHECK (ownership_percent > 0 AND ownership_percent <= 100),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (property_id, owner_entity_id)
);
CREATE INDEX idx_property_owners_property ON property_owners(property_id);
CREATE INDEX idx_property_owners_owner ON property_owners(owner_entity_id);

-- ---------------------------------------------------------------------------------------
-- 3) عقد الإدارة مع المالك — قواعد الأتعاب والعمولات وشروط الصرف والسقف، على مستوى عقار واحد
-- (أبسط نطاق يغطي المواصفة؛ عقار بعقدي إدارة فعّالين من مالكين مختلفين غير مدعوم عمداً، إذ لا
-- داعي له عملياً ولا ذكر له في المواصفة).
CREATE TABLE management_contracts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  property_id uuid NOT NULL REFERENCES properties(id),
  owner_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  start_date date NOT NULL,
  end_date date,
  -- أساس احتساب الأتعاب: "collected" (نسبة/مبلغ من كل تحصيل فعلي — المدعوم بالكامل هنا) أو
  -- "due" (نسبة/مبلغ من الإيجار المستحق وقت اعتماد الفاتورة، بصرف النظر عن التحصيل الفعلي —
  -- مدعوم أيضاً، لكن معناه أن أتعاب الشركة تُحتسَب قبل استلام النقد فعلياً، وهو افتراض يحتاج
  -- تأكيد المنسّق، انظر ownerTrust.js).
  fee_basis text NOT NULL DEFAULT 'collected' CHECK (fee_basis IN ('collected', 'due')),
  fee_percent numeric(6,3),
  fee_amount numeric(18,2),
  leasing_commission_percent numeric(6,3),
  leasing_commission_amount numeric(18,2),
  renewal_commission_percent numeric(6,3),
  renewal_commission_amount numeric(18,2),
  fee_tax_treatment text NOT NULL DEFAULT 'taxable' CHECK (fee_tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  payout_terms_days integer NOT NULL DEFAULT 0,
  min_retained_balance numeric(18,2) NOT NULL DEFAULT 0,
  expense_approval_threshold numeric(18,2),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'ended')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (fee_percent IS NULL OR fee_amount IS NULL),
  CHECK (leasing_commission_percent IS NULL OR leasing_commission_amount IS NULL),
  CHECK (renewal_commission_percent IS NULL OR renewal_commission_amount IS NULL)
);
CREATE INDEX idx_management_contracts_property ON management_contracts(property_id) WHERE status = 'active';
CREATE INDEX idx_management_contracts_owner ON management_contracts(owner_entity_id);

-- ---------------------------------------------------------------------------------------
-- 4) leases.invoice_issuer: جهة إصدار فاتورة الإيجار على الورق (بند 5 — "اجعلها قابلة للضبط
-- ولا تفترض خياراً"). عمود إضافي بسيط (لا قيد CHECK يحتاج إعادة بناء الجدول لاحقاً إن أُضيفت
-- قيمة ثالثة)، افتراضيّ 'company' فلا يتغيّر أي سلوك لعقود طلب K الحالية (لا مالك طرف ثالث لها).
ALTER TABLE leases ADD COLUMN invoice_issuer text NOT NULL DEFAULT 'company' CHECK (invoice_issuer IN ('company', 'owner'));

-- ---------------------------------------------------------------------------------------
-- 5) مصروفات نيابة عن مالك (بند 6) — عكس اتجاه onbehalf_expenses (migration 049): هناك تُنشئ
-- ذمماً مدينة جديدة على العميل (المنشأة دفعت ولم تُحصِّل بعد)؛ هنا تُخصَم من أمانة تملكها
-- المنشأة بالفعل باسم المالك (2310) مباشرة. سقف الموافقة إن تجاوزه المبلغ يُبقي الصف
-- 'pending_approval' بلا قيد محاسبي حتى الاعتماد.
CREATE TABLE owner_expenses (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  property_id uuid NOT NULL REFERENCES properties(id),
  owner_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  work_order_id uuid REFERENCES work_orders(id),
  purchase_invoice_id uuid REFERENCES purchase_invoices(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  description text NOT NULL,
  reference_no text,
  pay_account_id uuid REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  exceeds_threshold boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('pending_approval', 'approved', 'posted', 'rejected')),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_owner_expenses_owner ON owner_expenses(owner_entity_id);
CREATE INDEX idx_owner_expenses_property ON owner_expenses(property_id);

-- ---------------------------------------------------------------------------------------
-- 6) صرف دوري للمالك (بند 7) — سند صرف يحتاج اعتماداً قبل الترحيل، ويُمنع تجاوز رصيد المالك
-- (يُتحقَّق منه في ownerTrust.js وقت الاعتماد، لا هنا).
CREATE TABLE owner_payouts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  owner_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  payout_date date NOT NULL,
  pay_account_id uuid REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  note text,
  status text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved', 'paid', 'rejected')),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  journal_entry_id uuid REFERENCES journal_entries(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_owner_payouts_owner ON owner_payouts(owner_entity_id);

-- ---------------------------------------------------------------------------------------
-- 7) التسويق والعملاء المحتملون (بند 9 — غير اختياري بنص المواصفة، بخلاف بندي 10 والبرند 12
-- "اختياري" صراحةً، المؤجَّلين لمرحلة لاحقة).
CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL,
  phone text,
  budget_min numeric(18,2),
  budget_max numeric(18,2),
  area_preference text,
  unit_type_preference text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'viewing', 'negotiation', 'contract', 'lost')),
  notes text,
  converted_tenant_id uuid REFERENCES subledger_entities(id),
  converted_lease_id uuid REFERENCES leases(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE lead_viewings (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  unit_id uuid NOT NULL REFERENCES property_units(id),
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'done', 'cancelled')),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_lead_viewings_lead ON lead_viewings(lead_id);

-- ---------------------------------------------------------------------------------------
-- 8) سجل تحصيل/تسوية ملّاك — صف واحد لكل تحصيل فعلي أُعيد تصنيفه من 4100 (أو غيره من حسابات
-- مكوّنات الفاتورة) إلى أمانة المالك + الأتعاب المحتسبة منه، لعرضه في كشف حساب المالك بسهولة
-- دون إعادة اشتقاقه من القيود في كل مرة.
CREATE TABLE owner_collection_settlements (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  owner_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  property_id uuid NOT NULL REFERENCES properties(id),
  lease_id uuid REFERENCES leases(id),
  invoice_id uuid REFERENCES pos_invoices(id),
  collected_amount numeric(18,2) NOT NULL,
  owner_share numeric(18,2) NOT NULL,
  fee_amount numeric(18,2) NOT NULL DEFAULT 0,
  fee_vat numeric(18,2) NOT NULL DEFAULT 0,
  entry_date date NOT NULL,
  -- قيد سند القبض/الشيك الأصلي الذي نتج عنه هذا التحصيل — يُستخدَم فقط لعكس التسوية إن ارتجع
  -- الشيك لاحقاً (routes/leases.js's /cheques/:id/status). لا شيء إن كان التحصيل نقداً/بنكاً
  -- مباشرة (لا ارتجاع ممكن).
  receipt_journal_entry_id uuid REFERENCES journal_entries(id),
  reclass_journal_entry_id uuid REFERENCES journal_entries(id),
  fee_journal_entry_id uuid REFERENCES journal_entries(id),
  reversed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_owner_settlements_owner ON owner_collection_settlements(owner_entity_id);
CREATE INDEX idx_owner_settlements_property ON owner_collection_settlements(property_id);

-- ملاحظة أخيرة: لا جدول "permissions" في هذا الكود (تُضاف الصلاحية الجديدة view_owner_bank_info
-- في config/permissions.js فقط، كما في كل صلاحية سابقة).
