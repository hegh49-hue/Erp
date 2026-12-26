-- متجر الملابس والأحذية والشماغات (طلب E)، المرحلة 2: تبادل/إرجاع بفارق سعر، قسيمة/رصيد
-- عميل، عروض وخصومات، عمولات بائعين، وربط فواتير البيع ببائع. راجع header services/deposits.js
-- وservices/posCheckout.js للتفصيل الكامل لقرارات إعادة الاستخدام (لا تُكرَّر هنا).
--
-- 1) القسيمة/رصيد العميل (Voucher/Store credit) تُبنى فوق جدول deposits الموجود أصلاً (common
-- foundations Phase 4) بإضافة kind='voucher' ثالث (إلى جانب 'advance'/'security' الموجودين)،
-- بدل جدول/حساب محاسبي جديد — القسيمة محاسبياً هي "التزام تجاه العميل" بنفس طبيعة الدفعة
-- المقدّمة تماماً (حساب 2200 نفسه، معاد استخدامه)، والفرق الوحيد هو شكل الاستحقاق: دفعة مقدمة
-- تُسوَّى مقابل مستند واحد محدَّد (ref_type/ref_id)، بينما القسيمة تُستدعى لاحقاً بكودها القصير
-- (voucher_code) مقابل أي فاتورة مستقبلية حتى نفاد رصيدها أو انتهاء صلاحيتها (expires_at) —
-- فحقلا voucher_code/expires_at الجديدان هما كل ما تحتاجه القسيمة فوق الشكل الموجود، وآلية
-- التسوية (Dr الالتزام+الضريبة / Cr حساب العميل المدين 1100) تُعاد كما هي حرفياً (انظر
-- services/deposits.js: settleDepositCore المُستخرَجة من settleAdvanceDeposit نفسها).
-- توسيع قيد CHECK على kind يتطلّب إعادة بناء الجدول في SQLite (لا يوجد ALTER…DROP CONSTRAINT) —
-- نفس أسلوب 025_username_login.sql (CREATE … _new، نسخ البيانات، DROP، RENAME)، فلا فقد بيانات.
CREATE TABLE deposits_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  kind text NOT NULL CHECK (kind IN ('advance', 'security', 'voucher')),
  ref_type text NOT NULL,
  ref_id uuid NOT NULL,
  customer_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled', 'refunded')),
  note text,
  voucher_code text,
  expires_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO deposits_new (id, kind, ref_type, ref_id, customer_entity_id, status, note, created_by, created_at, updated_at)
  SELECT id, kind, ref_type, ref_id, customer_entity_id, status, note, created_by, created_at, updated_at FROM deposits;
DROP TABLE deposits;
ALTER TABLE deposits_new RENAME TO deposits;
CREATE INDEX idx_deposits_ref ON deposits(ref_type, ref_id);
CREATE INDEX idx_deposits_status ON deposits(status);
CREATE UNIQUE INDEX idx_deposits_voucher_code ON deposits(voucher_code) WHERE voucher_code IS NOT NULL;

-- 2) نافذة إرجاع قابلة للضبط (أيام)؛ NULL = بلا حد. اختيارية تماماً، لا تؤثر على أي إرجاع حالي
-- حتى تُضبَط صراحةً من الإعدادات.
ALTER TABLE companies ADD COLUMN return_window_days integer;

-- 3) مفتاح تفعيل/تعطيل الولاء الصريح (طلب المنسّق) — الولاء (migrations 011/012) يعمل أصلاً
-- بلا مفتاح تفعيل؛ هذا العمود فقط يسمح بإيقافه من الإعدادات دون حذف أي بيانات نقاط عميل
-- موجودة. DEFAULT true يحافظ على السلوك الحالي 100% لكل الشركات الموجودة والجديدة ما لم
-- يُعطَّل صراحةً.
ALTER TABLE companies ADD COLUMN loyalty_enabled boolean NOT NULL DEFAULT true;

-- 4) العروض والخصومات. scope_type يحدد نطاق التطبيق: 'item' (item_id محدَّد)، أو 'brand'/
-- 'season'/'department' (مطابقة بقيمة الحقل المخصص النصية scope_value — نفس الحقول المخصصة
-- المُنشأة في طلب الملابس مرحلة 1)، أو 'all' (كل الأصناف القابلة للبيع). kind يحدد شكل الخصم:
-- percent_off/amount_off (على سعر الوحدة)، buy_x_get_discount (عند بلوغ buy_qty أو أكثر من
-- نطاق العرض بالسلة، يُطبَّق الخصم على تلك الوحدات)، fixed_price (يحل محل سعر الوحدة بالكامل).
-- لا معاملة ضريبية جديدة — الخصم يُطبَّق على السعر الذي سيخضع هو نفسه للضريبة كالمعتاد.
CREATE TABLE promotions (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('percent_off', 'amount_off', 'buy_x_get_discount', 'fixed_price')),
  scope_type text NOT NULL CHECK (scope_type IN ('item', 'brand', 'season', 'department', 'all')),
  item_id uuid REFERENCES items(id),
  scope_value text,
  discount_percent numeric(6,2),
  discount_amount numeric(18,2),
  buy_qty integer,
  fixed_price numeric(18,2),
  starts_at date,
  ends_at date,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_promotions_active ON promotions(is_active);

-- 5) حدّ قيمة لصلاحية دقيقة (user_permissions) — إلى الآن كل الصلاحيات الدقيقة منطقية فقط
-- (ممنوحة/غير ممنوحة). "خصم الكاشير اليدوي" أول صلاحية تحتاج حدّاً رقمياً معها (أقصى نسبة
-- خصم مسموحة)؛ عمود اختياري عام وليس خاصاً بهذه الصلاحية وحدها، فأي صلاحية مستقبلية تحتاج
-- حدّاً رقمياً تستخدمه مباشرة دون أي تعديل بنيوي آخر. NULL = بلا حدّ (لصلاحية مُنحت بلا سقف).
ALTER TABLE user_permissions ADD COLUMN cap_value numeric(18,2);

-- 6) بائع الفاتورة وعمولته. الموظفون subledger_entities تحت حساب 1500 (migration 032) — نفس
-- مرجع الكاشير/المستودع/العميل، لا جدول "بائعين" موازٍ. commission_amount إجمالي العمولة
-- المحسوبة وقت البيع (نسبة عامة أو حسب القسم لكل سطر، مجمّعة على مستوى الفاتورة — يكفي
-- لتقرير شهري بالبائع دون تخزين تفصيل كل سطر). DEFAULT 0 يحافظ على كل الفواتير الحالية.
ALTER TABLE pos_invoices ADD COLUMN salesperson_id uuid REFERENCES subledger_entities(id);
ALTER TABLE pos_invoices ADD COLUMN commission_amount numeric(18,2) NOT NULL DEFAULT 0;

-- 7) أثر الخصم على الهامش (لكل سطر فاتورة): list_price = السعر قبل أي خصم (NULL = لم يُطبَّق
-- خصم، أي أن unit_price هو السعر الأصلي كما كان دائماً)، promotion_id يربط بسطر العرض إن كان
-- الخصم تلقائياً، discount_source يميّز عرضاً تلقائياً عن خصم كاشير يدوي. كل الأعمدة اختيارية
-- وتبقى NULL لكل سطر موجود أصلاً أو جديد لا يستخدم أي خصم — unit_price يبقى المرجع الوحيد
-- لكل حساب موجود (COGS، الإيراد، ضريبة القيمة المضافة) تماماً كما كان قبل هذه الهجرة.
ALTER TABLE pos_invoice_lines ADD COLUMN list_price numeric(18,2);
ALTER TABLE pos_invoice_lines ADD COLUMN promotion_id uuid REFERENCES promotions(id);
ALTER TABLE pos_invoice_lines ADD COLUMN discount_source text CHECK (discount_source IN ('promotion', 'manual'));

-- 8) قاعدة عمولة: نسبة أو مبلغ ثابت، عامة (scope_type='global') أو لقسم محدَّد (scope_type=
-- 'department'، scope_value = قيمة الحقل المخصص "department" النصية — نفس حقل التصنيف من
-- مرحلة 1). القسم الأكثر تحديداً (إن وُجدت قاعدة له) يَغلب القاعدة العامة عند حساب عمولة سطر.
CREATE TABLE commission_rules (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  scope_type text NOT NULL CHECK (scope_type IN ('global', 'department')),
  scope_value text,
  rate_percent numeric(6,2),
  fixed_amount numeric(18,2),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
