-- متجر الخضار والفواكه والبهارات (طلب D) — المرحلة 1: بيع بالوزن، تسعير سريع، مشتريات نقدية
-- سريعة من السوق. يبني بالكامل فوق البنية المشتركة الموجودة أصلاً (common-foundations):
-- وحدات kg/g/box/carton/sack/bundle موجودة أصلاً (migration 035)، قوائم الأسعار وسجل تغيّر
-- السعر وتحذير البيع تحت التكلفة (migration 035/priceLists.js) موجودة أصلاً، كشف حساب/تقادم
-- أعمار الديون للعملاء (reportsCustomers.js) موجود أصلاً وعام تماماً — لا جديد هنا لأي منها.
--
-- الجديد في هذه الهجرة محصور في أربع نقاط حقيقية غير موجودة:
-- 1) صورة الصنف + علم "عرض في الشبكة السريعة" — لشبكة أزرار نقطة البيع الموجودة أصلاً
--    (frontend/js/pos.js renderPosItemsGrid) والتي لم تكن تعرض صوراً من قبل لأي قطاع.
-- 2) وزن التعبئة الافتراضي لكل صنف (لخصم وزن العبوة عند الوزن اليدوي) ونسبة الفاقد التقديري
--    عند الشراء (فرز/ذبول) التي تُحسب ضمن تكلفة الوحدة الفعلية عند الاستلام — لا علاقة لهذه
--    بالمرحلة الثانية (الهالك الفعلي بعد الاستلام يبقى عبر مستند الهالك الموجود أصلاً).
-- 3) إعدادات الميزان الإلكتروني (منفذ/سرعة) وتنسيق باركود الوزن/السعر — ميزة جديدة بالكامل،
--    اختيارية تماماً ومعزولة (الكاشير يعمل بشكل طبيعي تماماً بلا أي إعداد هنا).
-- 4) علم تمييز "مشتريات نقدية سريعة من السوق" على فاتورة المشتريات — تصنيف/تقرير فقط، وليس
--    له أي أثر محاسبي بذاته: استبعادها من ضريبة المدخلات القابلة للاسترداد يتحقق تلقائياً
--    لأن بنودها غير خاضعة للضريبة أصلاً (tax_total = 0)، كما في أي فاتورة مشتريات عادية بلا
--    ضريبة — هذا العلم فقط يسهّل تصفيتها/عرضها في تقرير مخصص.

ALTER TABLE items ADD COLUMN image text;
ALTER TABLE items ADD COLUMN show_in_quick_sell boolean NOT NULL DEFAULT false;
-- وزن العبوة/الوعاء الذي يُخصم تلقائياً من الوزن الإجمالي المُدخَل يدوياً أو من الميزان —
-- بنفس وحدة وزن الصنف (stock_unit_id)؛ صفر لأي صنف لا يُعبَّأ (الوزن المقروء = الصافي كما هو).
ALTER TABLE items ADD COLUMN default_tare_weight numeric(10, 3) NOT NULL DEFAULT 0;
-- نسبة الفاقد التقديري عند الشراء (فرز/ذبول) — تُطبَّق في routes/purchaseInvoices.js لحظة
-- الترحيل: الكمية الفعلية الداخلة للمخزون = الكمية المفوترة × (1 - النسبة)، وتكلفة الوحدة
-- تُعاد حسابها على الكمية الأقل (نفس إجمالي المبلغ المدفوع)، بحيث تنعكس تكلفة الفاقد في تكلفة
-- الوحدة المتبقية فوراً بدل تجاهلها. صفر لأي صنف لا ينطبق عليه (كل الأصناف الأخرى في التطبيق).
ALTER TABLE items ADD COLUMN purchase_loss_percent numeric(5, 2) NOT NULL DEFAULT 0
  CHECK (purchase_loss_percent >= 0 AND purchase_loss_percent < 100);

-- إعدادات الميزان الإلكتروني (اختيارية بالكامل) + تنسيق باركود الوزن/السعر المطبوع. كل الأعمدة
-- NULL/افتراضية بحيث لا يتأثر أي تثبيت قائم إطلاقاً ما لم يُفعِّل أحد هذه الميزة من الإعدادات.
ALTER TABLE companies ADD COLUMN scale_port text;
ALTER TABLE companies ADD COLUMN scale_baud_rate integer NOT NULL DEFAULT 9600;
-- نمط قراءة بسيط: يُستخرج أول رقم عشري من السطر الوارد من الميزان. كافٍ لغالبية الموازين
-- التي تبث القراءة كنص متكرر؛ ميزان لا يطابق هذا النمط يحتاج ضبطاً يدوياً لاحقاً (راجع التقرير).
ALTER TABLE companies ADD COLUMN scale_reading_format text NOT NULL DEFAULT 'simple';
-- اصطلاح باركود الوزن/السعر الشائع (بادئة EAN-13 مخصصة، غالباً "20"-"29"):
-- [بادئة][كود الصنف (sku)][قيمة الوزن أو السعر][رقم تحقق] — كل أجزائه قابلة للتهيئة.
ALTER TABLE companies ADD COLUMN weight_barcode_prefix text NOT NULL DEFAULT '20';
ALTER TABLE companies ADD COLUMN weight_barcode_code_digits integer NOT NULL DEFAULT 5;
ALTER TABLE companies ADD COLUMN weight_barcode_value_digits integer NOT NULL DEFAULT 5;
ALTER TABLE companies ADD COLUMN weight_barcode_value_type text NOT NULL DEFAULT 'weight_grams'
  CHECK (weight_barcode_value_type IN ('weight_grams', 'price_cents'));
ALTER TABLE companies ADD COLUMN weight_barcode_enabled boolean NOT NULL DEFAULT false;

-- تصنيف/تقرير فقط لفواتير المشتريات النقدية السريعة من السوق — بلا أثر محاسبي خاص بذاته
-- (راجع الشرح أعلاه). فاتورة عادية تماماً من كل ناحية محاسبية/ترحيلية.
ALTER TABLE purchase_invoices ADD COLUMN is_cash_market_purchase boolean NOT NULL DEFAULT false;
