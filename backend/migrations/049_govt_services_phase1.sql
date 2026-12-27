-- مكتب خدمات وتعقيب معاملات (طلب G)، المرحلة 1: قالب نشاط جديد "مكتب خدمات"، كتالوج خدمات
-- بمكوّنين (رسم مكتب + رسم جهة حكومية)، أموال أمانة/عهدة العملاء (trust) قابلة لتمويل عدة
-- معاملات، عهدة المستندات الأصلية، مصروفات نيابة عن العميل، تتبّع انتهاء مستندات العملاء، عقود
-- متكررة، وربط عمولات المعقّبين بمحرك العمولات الموجود.
--
-- نتائج التحقيق (قُرئ الكود فعلياً قبل البناء، كالعادة):
-- - ملف المعاملة = أمر العمل العام الموجود (migration 037) دون أي تعديل على شكله: بلا بند ناتج
--   (work_order_lines فارغة، مدعومة أصلاً — createWorkOrder يسمح بمصفوفة lines فارغة إن لم يوجد
--   output_item_id)، بلا BOM، بلا مستودع — مجرّد مستند تتبّع بمراحل قابلة للتخصيص. أُضيف فقط
--   عمودان جديدان (govt_service_id، agent_entity_id) لا يغيّران سلوك أي قطاع آخر يستخدم الجدول.
-- - المراحل (work_order_stages) عامة غير مُخصَّصة بنوع نشاط اليوم — أُضيف عمود
--   applicable_biz_types اختياري بنفس اصطلاح custom_field_defs/units (NULL = عام لكل الأنشطة)
--   بدل تضييق الجدول على قطاع واحد، فتبقى المراحل الأربع الحالية عامة كما هي تماماً ولا يتأثر
--   أي قطاع آخر يستخدمها.
-- - أموال الأمانة: deposits (migration 038/046) تربط كل إيداع بمستند واحد فقط (ref_type/ref_id)
--   عبر getOpenAdvanceDeposit — غير مناسب لعهدة تموّل عدة معاملات. لكن pos_invoices.
--   source_work_order_id (migration 040) موجود أصلاً على كل فاتورة، فـ"كشف تسوية لكل معاملة" هو
--   مجرّد JOIN بين deposit_settlements والفاتورة المرتبطة بأمر العمل — لا حاجة لجدول تخصيص
--   many-to-many جديد. أُضيف kind='trust' (بنفس أسلوب إعادة بناء الجدول المستخدم لإضافة
--   'voucher' في migration 046) مع جعل ref_type/ref_id قابلين للـNULL وقيد CHECK يفرض وجودهما
--   فقط لغير "trust". لا ضريبة عند تحصيل الأمانة (أموال عميل محفوظة، وليست مقابلاً لمعاملة محددة
--   بعد) — تُحتسَب الضريبة عادة عند صدور فاتورة المعاملة نفسها؛ settleDepositCore لا يحتاج أي
--   تعديل (postJournalEntry أصلاً يتجاهل أي سطر صفري).
-- - العمولات: commission_rules (migration 046) يدعم scope_type IN ('global','department') فقط.
--   أُضيف 'transaction_type' بنفس أسلوب إعادة بناء الجدول (قيمة scope_value تطابق كود الخدمة من
--   الكتالوج الجديد)، مع إبقاء الحقول والدالتين الأصليتين (rate_percent/fixed_amount) كما هما —
--   المحرّك نفسه لا يُعاد بناؤه، فقط نقطة دخول ثانية.
-- - فاتورة المعاملة لا يمكن أن تمرّ عبر performCheckout دون تعديل: ذلك المسار يُرحِّل كل إيراد
--   سطر لحساب 4000 الثابت فقط (تحقّق بالقراءة)، بينما رسم الجهة الحكومية ليس إيراداً أصلاً بل
--   تحصيل مديونية "مصروفات نيابة عن العملاء" (حساب جديد، تأكَّد أولاً أنه غير موجود) من حساب
--   مختلف تماماً عن الإيراد. فاتورة المعاملة تُبنى بدالة ترحيل مخصّصة (تشبه تماماً أسلوب
--   recordAdvanceDeposit/settleDepositCore اليدوي) بدل القسر عبر performCheckout.
-- - "جهة رسم خارج النطاق" (out_of_scope): لا يوجد شكل مطابق في هذا التطبيق لاستلام ضريبة بأربع
--   حالات على مستوى فاتورة ضريبية فعلية (pos_invoices يفرّق فقط taxable/غير taxable، 0%/15%) —
--   كل أنواع عدم الخضوع الثلاثة (صفري/معفى/خارج النطاق) تُحصَّل بصفر ضريبة فعلياً، فالنتيجة
--   الحسابية على الفاتورة الضريبية صحيحة تماماً في الحالتين؛ التصنيف الأدق (الثلاثة تصنيفات
--   منفصلة) محفوظ في كتالوج الخدمة وسجل المعاملة نفسيهما لأغراض تصنيف المنشأة الداخلي، وليس في
--   فاتورة ZATCA ذاتها — لا يوجد تقرير إقرار ضريبي تفصيلي في هذا التطبيق أصلاً، وبناء واحد الآن
--   خارج نطاق هذه المرحلة.

-- ---------------------------------------------------------------------------------------
-- 1) قالب نشاط جديد "مكتب خدمات" (companies.business_type) — إعادة بناء الجدول لتوسيع القيد،
-- بنفس أسلوب migration 035، مع نسخ كل الأعمدة الحالية حرفياً دون أي تغيير آخر.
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
    CHECK (business_type IN ('restaurant','retail','laundry','services','factory','distributor','fabric_tailoring','produce','car_service','govt_office','custom','other')),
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
-- 2) حساب جديد: ذمم مدينة لمصروفات دُفعت نيابة عن العملاء (لا يوجد ما يشبهه — تأكَّد بالقراءة
-- أعلاه، 1100 للعملاء عموماً و1150 للقنوات/الوسطاء، لا شيء لمصروفات بالنيابة). بلا عنصر تحليلي
-- خاص به (has_subledger=false): عنصر subledger_entities ينتمي لحساب إجمالي واحد فقط (نفس سبب
-- عدم إعطاء 2250 "مستحقات العاملين" عنصراً تحليلياً خاصاً في migration 037 — الموظف ينتمي أصلاً
-- لـ1500)، وعملاء هذا التطبيق ينتمون لـ1100 بالفعل. رصيد كل عميل غير المفوتَر بعد يُستعلَم
-- مباشرة من onbehalf_expenses (WHERE is_invoiced=false GROUP BY customer_entity_id)، خارج نظام
-- العناصر التحليلية تماماً — بنفس أسلوب waste_qty/work_order_labor الموجود أصلاً.
INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('1160', 'ذمم مدينة - مصروفات نيابة عن العملاء', 'asset', false, NULL, 'operating', NULL);

-- ---------------------------------------------------------------------------------------
-- 3) توسيع أموال الأمانة (deposits) بنوع ثالث 'trust' — نفس أسلوب إعادة البناء المستخدم
-- لإضافة 'voucher' (migration 046)، مع جعل ref_type/ref_id اختياريين لهذا النوع تحديداً (أموال
-- أمانة العميل مرتبطة بالعميل نفسه لا بمستند واحد) وقيد يفرض وجودهما معاً لأي نوع آخر (لا تغيير
-- سلوكي على advance/security/voucher الحاليين).
CREATE TABLE deposits_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  kind text NOT NULL CHECK (kind IN ('advance', 'security', 'voucher', 'trust')),
  ref_type text,
  ref_id uuid,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled', 'refunded')),
  note text,
  voucher_code text,
  expires_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  is_demo boolean NOT NULL DEFAULT false,
  CHECK (kind = 'trust' OR (ref_type IS NOT NULL AND ref_id IS NOT NULL))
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
-- 4) توسيع العمولات (commission_rules) بنطاق ثالث 'transaction_type' — إعادة بناء لتوسيع
-- القيد فقط، بقية الأعمدة/المنطق كما هو (rate_percent أو fixed_amount، نفس الدالتين الحاليتين).
CREATE TABLE commission_rules_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  scope_type text NOT NULL CHECK (scope_type IN ('global', 'department', 'transaction_type')),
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
-- 5) كتالوج خدمات المكتب — كل خدمة برسمين مستقلين (مكتب/جهة حكومية)، كل منهما بحسابه الخاص
-- (قابل للاختيار، لا افتراض ثابت) ومعاملته الضريبية. tax_treatment هنا بأربع حالات (وليس
-- الثلاث المستخدمة في سطور المشتريات/المبيعات) لأن هذا جدول جديد تماماً فأُعطي القيد الصحيح
-- المطلوب مباشرة، دون توسيع أي قيد قائم على جدول آخر لا علاقة له بهذا الطلب. القيمتان الافتراضيتان
-- (office_fee_amount/govt_fee_amount) تقديريتان فقط — تُعدَّل لكل معاملة فعلياً (رسوم الجهات
-- الحكومية تتفاوت بحسب تفاصيل الحالة ولا يصح افتراض سعر ثابت).
CREATE TABLE govt_services (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  office_fee_account_id uuid REFERENCES accounts(id),
  office_fee_tax_treatment text NOT NULL DEFAULT 'taxable' CHECK (office_fee_tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  office_fee_default_amount numeric(18,2),
  govt_fee_account_id uuid REFERENCES accounts(id),
  govt_fee_tax_treatment text NOT NULL DEFAULT 'out_of_scope' CHECK (govt_fee_tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  govt_fee_default_amount numeric(18,2),
  has_govt_fee boolean NOT NULL DEFAULT true,
  default_expected_days integer,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------------------------------
-- 6) ملف المعاملة = أمر عمل عام (work_orders) بعمودين إضافيين فقط. agent_entity_id هو
-- "المعقّب" المسؤول (موظف/subledger_entities بنوع employee الموجود أصلاً — لا كيان جديد).
ALTER TABLE work_orders ADD COLUMN govt_service_id uuid REFERENCES govt_services(id);
ALTER TABLE work_orders ADD COLUMN agent_entity_id uuid REFERENCES subledger_entities(id);
CREATE INDEX idx_work_orders_agent ON work_orders(agent_entity_id);

-- مراحل قابلة للتخصيص بحسب نوع النشاط — عمود اختياري (NULL = عام لكل الأنشطة، كالمراحل الأربع
-- الحالية دون أي تغيير) بنفس اصطلاح applicable_biz_types الموجود أصلاً (custom_field_defs/units).
ALTER TABLE work_order_stages ADD COLUMN applicable_biz_types text;
INSERT INTO work_order_stages (code, label, sort_order, applicable_biz_types) VALUES
  ('awaiting_authority', 'بانتظار الجهة الحكومية', 25, '["govt_office"]');

-- ---------------------------------------------------------------------------------------
-- 7) عهدة المستندات الأصلية المستلمة من العميل (نوع، رقم، تاريخ استلام) وتسليمها/إعادتها —
-- لا يوجد شيء مشابه (تأكَّد بالبحث: employee_documents/supplier_attachments مرفقات ملفات لا
-- عهدة أصول ورقية بحالة استلام/تسليم).
CREATE TABLE document_custody (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  work_order_id uuid REFERENCES work_orders(id),
  doc_type text NOT NULL,
  doc_number text,
  received_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  received_by uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'returned')),
  returned_at timestamptz,
  returned_to text,
  returned_by uuid REFERENCES users(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_document_custody_customer ON document_custody(customer_entity_id);
CREATE INDEX idx_document_custody_wo ON document_custody(work_order_id);
CREATE INDEX idx_document_custody_status ON document_custody(status);

-- ---------------------------------------------------------------------------------------
-- 8) مصروفات مدفوعة نيابة عن العميل (رسوم جهات حكومية سُدِّدت فعلياً قبل الفوترة) — ذمم على
-- حساب 1160 الجديد حتى تُفوتَر للعميل. غير مرتبطة إلزامياً بأمر عمل (قد تُدفَع قبل إنشاء الملف).
CREATE TABLE onbehalf_expenses (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid REFERENCES work_orders(id),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  authority text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  reference_no text,
  pay_method_label text NOT NULL,
  pay_account_id uuid NOT NULL REFERENCES accounts(id),
  pay_entity_id uuid REFERENCES subledger_entities(id),
  journal_entry_id uuid REFERENCES journal_entries(id),
  is_invoiced boolean NOT NULL DEFAULT false,
  invoice_id uuid REFERENCES pos_invoices(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_onbehalf_expenses_wo ON onbehalf_expenses(work_order_id);
CREATE INDEX idx_onbehalf_expenses_customer ON onbehalf_expenses(customer_entity_id);
CREATE INDEX idx_onbehalf_expenses_invoiced ON onbehalf_expenses(is_invoiced);

-- ---------------------------------------------------------------------------------------
-- 8ب) الرسوم المتَّفَق عليها فعلياً لهذه المعاملة بالذات (رسوم الجهات الحكومية تتفاوت بحسب
-- تفاصيل الحالة، فلا يصح الاكتفاء بالقيمة الافتراضية من الكتالوج) — سطر واحد لكل مكوّن، يُنسَخ
-- لاحقاً إلى govt_invoice_components عند الفوترة الفعلية مع احتساب صافي/ضريبة.
CREATE TABLE govt_transaction_fees (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  component text NOT NULL CHECK (component IN ('office_fee', 'govt_fee')),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  tax_treatment text NOT NULL CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  account_id uuid REFERENCES accounts(id),
  is_invoiced boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (work_order_id, component)
);

-- ---------------------------------------------------------------------------------------
-- 9) فواتير المعاملة نفسها — لا تمرّ عبر performCheckout (انظر الملاحظة أعلى الملف)، فاتورة
-- جديدة تُبنى يدوياً على pos_invoices (نفس الترقيم/QR/ZATCA) ببندين مستقلين مسجَّلين هنا
-- للعرض/الطباعة (بديل خفيف عن pos_invoice_lines المرتبط إلزامياً بصنف من الكتالوج).
CREATE TABLE govt_invoice_components (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  invoice_id uuid NOT NULL REFERENCES pos_invoices(id) ON DELETE CASCADE,
  work_order_id uuid NOT NULL REFERENCES work_orders(id),
  component text NOT NULL CHECK (component IN ('office_fee', 'govt_fee')),
  label text NOT NULL,
  net_amount numeric(18,2) NOT NULL,
  vat_amount numeric(18,2) NOT NULL DEFAULT 0,
  tax_treatment text NOT NULL CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  account_id uuid REFERENCES accounts(id)
);
CREATE INDEX idx_govt_invoice_components_wo ON govt_invoice_components(work_order_id);

-- ---------------------------------------------------------------------------------------
-- 10) تتبّع انتهاء مستندات العملاء (إقامة، سجل تجاري، رخصة، شهادة، استمارة مركبة، تأمين...) —
-- لا يوجد شيء مشابه لمستندات العميل نفسه (employee_documents للموظفين فقط).
CREATE TABLE customer_documents (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  doc_type text NOT NULL,
  doc_number text,
  issue_date date,
  expiry_date date,
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_customer_documents_customer ON customer_documents(customer_entity_id);
CREATE INDEX idx_customer_documents_expiry ON customer_documents(expiry_date) WHERE is_active;

-- ---------------------------------------------------------------------------------------
-- 11) عقود متكررة — مبنية بشكل عام (ref_type/ref_id بنفس اصطلاح work_orders، لا مرجع ثابت
-- لخدمة المكتب فقط) حتى تُعاد لاحقاً من إدارة الأملاك (طلب K/R، لا يزال غير مبني) دون جدول
-- جديد، كما طلب المنسّق صراحة.
CREATE TABLE recurring_contracts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  ref_type text,
  ref_id uuid,
  description text NOT NULL,
  period_type text NOT NULL CHECK (period_type IN ('monthly', 'quarterly', 'annual')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  revenue_account_id uuid REFERENCES accounts(id),
  tax_treatment text NOT NULL DEFAULT 'taxable' CHECK (tax_treatment IN ('taxable', 'zero_rated', 'exempt', 'out_of_scope')),
  start_date date NOT NULL,
  end_date date,
  next_invoice_date date NOT NULL,
  renewal_alert_days integer NOT NULL DEFAULT 30,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'cancelled')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_recurring_contracts_customer ON recurring_contracts(customer_entity_id);
CREATE INDEX idx_recurring_contracts_next ON recurring_contracts(next_invoice_date) WHERE status = 'active';

-- كل دورة فوترة مُولَّدة (مسودة تحتاج اعتماد قبل أن تصبح فاتورة فعلية).
CREATE TABLE recurring_contract_runs (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  contract_id uuid NOT NULL REFERENCES recurring_contracts(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  amount numeric(18,2) NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'cancelled')),
  invoice_id uuid REFERENCES pos_invoices(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz
);
CREATE INDEX idx_recurring_contract_runs_contract ON recurring_contract_runs(contract_id);
