-- متجر الملابس والأحذية والشماغات (طلب E)، المرحلة 1. لا نوع نشاط جديد: الحقل business_type
-- يملك أصلاً 'retail' ("تجزئة / ملابس" — انظر config/businessTypes.js) وهو بالضبط ما يطلبه هذا
-- القطاع، فلا حاجة لتوسيع قيد CHECK من جديد. "الفرع" في هذا التطبيق هو المستودع نفسه (انظر
-- routes/inventory.js's /warehouses — صف تحت حساب المخزون الضابط 1200) — لا مفهوم منفصل، فكل
-- ما يُطلب "متعدد الفروع" يُبنى فوق المستودعات الموجودة مباشرة بلا أي تغيير.
--
-- نتائج التحقيق (الاستثمار في القراءة قبل البناء، كالعادة):
-- - آلية "متغيّرات الصنف" (variants) موجودة أصلاً في migration 035 كرابط عام (parent_item_id)
--   + حقول مخصصة تُميّز كل متغيّر (نفس التعليق الأصلي: "whatever an activity template's custom
--   fields distinguish variants by") — لكنها لم تُستخدم فعلياً من قبل: متجر الأقمشة استخدم
--   حقولاً مخصصة (لون/عرض...) على أصناف مستقلة تماماً بلا علاقة parent_item_id إطلاقاً. هذه
--   أول استخدام حقيقي للرابط. المُولِّد الجديد (services/itemVariants.js) يُنشئ صنفاً فرعياً
--   حقيقياً لكل توليفة لون×مقاس، ويُسجِّل اللون والمقاس كحقلين مخصصين عاديين (نفس الآلية
--   تماماً) بدل عمودين جديدين على items — صفر تغيير بنيوي إضافي.
-- - التصنيفات (ماركة/موسم/قسم/مصدر) هي بالضبط حقول مخصصة (custom_field_defs) — لا مفهوم
--   تصنيف مخصص آخر في التطبيق غير عمود items.category النصي الواحد. تُزرع أدناه بنفس أسلوب
--   حقول القماش (fabric_color...) في migration 035، بوسم applicable_biz_types=['retail'].
-- - الباركود: عمود items.barcode موجود أصلاً وفريد (migration 035)، والكاشير يبحث عنه مباشرة
--   (frontend/js/pos.js: cachedItems.find(i => i.barcode === code)) بلا أي علاقة بآلية باركود
--   الوزن الخاصة بالخضار — فمسح باركود أي متغيّر يعمل تلقائياً بمجرد أن يملك المتغيّر باركوده
--   الخاص، بلا أي كود جديد في نقطة البيع لهذا الجزء تحديداً.
-- - التحويل بين المستودعات (=الفروع) موجود أصلاً (migration 003: stock_transfers/
--   stock_transfer_lines)، لكنه فوري بالكامل (صرف من المصدر + استلام في الوجهة في نفس الطلب،
--   بلا مرحلة "شحن" ثم "تأكيد استلام"، وبلا أي معالجة لفارق الكمية المستلمة فعلياً). الأعمدة
--   أدناه تضيف مساراً اختيارياً (status) فوق نفس الجدولين دون أي تغيير في السلوك الافتراضي:
--   تحويل عادي (status يُترك 'completed' كما هو الحال اليوم تماماً) يبقى فورياً بالضبط كالسابق؛
--   فقط تحويل يطلب صراحة "يتطلب تأكيد استلام" يدخل حالة 'in_transit' عبر حساب "بضاعة بالطريق"
--   الجديد (1205) حتى يُؤكَّد الاستلام، وأي نقص بين المشحون والمستلم فعلياً يُحمَّل على حساب
--   الهالك الموجود أصلاً (5950 "هالك وتلف المخزون" — يصلح دلالياً لبضاعة ضاعت/تلفت أثناء
--   النقل، فلا داعٍ لحساب جديد).
CREATE TABLE size_charts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL,
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE size_chart_values (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  size_chart_id uuid NOT NULL REFERENCES size_charts(id) ON DELETE CASCADE,
  value text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
);
CREATE INDEX idx_size_chart_values_chart ON size_chart_values(size_chart_id);
ALTER TABLE items ADD COLUMN size_chart_id uuid REFERENCES size_charts(id);

INSERT INTO custom_field_defs (entity_type, field_key, label, field_type, select_options, is_searchable, display_order, applicable_biz_types) VALUES
  ('item', 'variant_color', 'اللون', 'text', NULL, true, 1, '["retail"]'),
  ('item', 'variant_size', 'المقاس', 'text', NULL, true, 2, '["retail"]'),
  ('item', 'brand', 'الماركة', 'text', NULL, true, 3, '["retail"]'),
  ('item', 'season', 'الموسم/التشكيلة', 'text', NULL, true, 4, '["retail"]'),
  ('item', 'department', 'القسم', 'select', '["رجالي","نسائي","أطفال","أحذية","شماغات","إكسسوارات"]', true, 5, '["retail"]'),
  ('item', 'source_supplier', 'المصدر/المورّد', 'text', NULL, false, 6, '["retail"]');

-- مسار اختياري فوق التحويل الفوري الموجود أصلاً (انظر الشرح أعلاه) — القيمة الافتراضية
-- 'completed' تُبقي كل تحويل لم يطلب صراحة التأكيد يعمل بالضبط كما كان قبل هذا الترحيل.
ALTER TABLE stock_transfers ADD COLUMN status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','in_transit','cancelled'));
ALTER TABLE stock_transfers ADD COLUMN confirmed_by uuid REFERENCES users(id);
ALTER TABLE stock_transfers ADD COLUMN confirmed_at timestamptz;
ALTER TABLE stock_transfers ADD COLUMN receiving_journal_entry_id uuid REFERENCES journal_entries(id);
-- الكمية المستلمة فعلياً عند التأكيد؛ تُساوي الكمية المشحونة تلقائياً لأي تحويل فوري (القديم
-- منه والجديد على حد سواء) إذ لا فرق يُحتمَل هناك أصلاً.
ALTER TABLE stock_transfer_lines ADD COLUMN received_qty numeric(18,4);
UPDATE stock_transfer_lines SET received_qty = qty WHERE received_qty IS NULL;

INSERT INTO accounts (code, name, type, has_subledger, subledger_type, cash_flow_category, equity_move_type) VALUES
  ('1205', 'بضاعة بالطريق (تحويل بين الفروع)', 'asset', false, NULL, 'operating', NULL);
