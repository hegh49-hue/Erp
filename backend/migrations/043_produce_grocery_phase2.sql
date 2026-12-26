-- متجر الخضار والفواكه والبهارات (طلب D) — المرحلة 2: إعادة التعبئة/الوزن فقط (تحويل كيس
-- جملة إلى عدة أحجام معبأة) — بقية بنود هذه المرحلة (الهالك، الدُفعات/الصلاحية، المزج،
-- الملصقات، الجرد اليومي، مردودات التالف) إعادة استخدام خالصة بلا أي تعديل في المخطط.
--
-- قرار معماري حاكم (إعادة التعبئة): الهالك/التلف وخصائص الدفعات/الصلاحية وFEFO كلها موجودة
-- أصلاً وعامة تماماً (common-foundations Phase 2) — لا جديد لها هنا إطلاقاً. المزج/الخلطات
-- هو الشكل الاعتيادي تماماً لمحرك الوصفة (BOM)/أمر العمل (مدخلات متعددة -> مخرج واحد) — إعادة
-- استخدام خالصة، بلا أي جدول جديد.
--
-- إعادة التعبئة نفسها هي العكس تماماً (مدخل واحد -> عدة مخرجات مختلفة في حدث واحد)، فحوّلتها
-- لنفس نمط "أمر تجميع" (bulk_orders) من مرحلة الأقمشة: مستند أب رفيع (packing_orders) + عدة
-- بنود (packing_order_lines)، وكل بند يُنشئ أمر عمل حقيقي خاص به (مُعتمَد تلقائياً) بمخرج واحد
-- ووصفة (BOM) خاصة بذلك المخرج تربط كمية المدخل من الصنف الجمعي بكمية وحدة واحدة من المعبّأ —
-- تماماً كما يُفعَّل أي صنف آخر بوصفة. الصرف الفعلي والإنهاء (بما فيه توزيع الهالك/التكلفة على
-- الكمية الجيدة) يستخدمان شاشة/محرك أمر العمل العام الموجود أصلاً بلا أي تعديل — فمستند
-- التعبئة هنا مجرد مظلة تتبّع/تجميع (لا حسابات خاصة به، ولا حالة ترحيل مستقلة)، وليس محرك
-- تكلفة جديداً. كل تحويل فعلي للتكلفة يمر عبر completeWorkOrder الموجود والمُختبَر أصلاً.
CREATE TABLE packing_orders (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  doc_no text UNIQUE NOT NULL,
  source_item_id uuid NOT NULL REFERENCES items(id),
  source_warehouse_id uuid NOT NULL REFERENCES subledger_entities(id),
  order_date date NOT NULL,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE packing_order_lines (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  packing_order_id uuid NOT NULL REFERENCES packing_orders(id) ON DELETE CASCADE,
  output_item_id uuid NOT NULL REFERENCES items(id),
  bom_id uuid NOT NULL REFERENCES boms(id),
  planned_qty numeric(18,4) NOT NULL CHECK (planned_qty > 0),
  work_order_id uuid REFERENCES work_orders(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_packing_order_lines_order ON packing_order_lines(packing_order_id);

-- طابعة ملصقات قابلة للاختيار (اسم جهاز نظام تشغيل، بنفس اصطلاح طابعتي العميل/المطبخ
-- الموجودتين أصلاً من migration 022) — لطباعة ملصق الصنف (الاسم/الوزن/السعر/تاريخ
-- التعبئة والصلاحية) عبر نفس أنبوب الطباعة الصامتة الموجود أصلاً، بلا أي محرك طباعة جديد.
ALTER TABLE companies ADD COLUMN printer_label_name text;
