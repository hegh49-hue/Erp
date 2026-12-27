-- طلب F: أداة تحميل بيانات تجريبية + بوابة اختبار نهاية-لنهاية + قائمة فحص يدوية.
--
-- آلية الوسم: عمود is_demo منطقي على كل جدول "جذر" (مستند/سجل مستقل يُنشئه المولّد التجريبي
-- مباشرة)، لا جدول تتبّع منفصل — نفس نمط كل أعلام هذه الجلسة (loyalty_enabled،
-- return_window_days...)، DEFAULT false يحافظ على كل بيانات أي تنصيب حالي كما هي بلا أي أثر.
-- لماذا عمود لا جدول تتبّع: (1) لا يمكن نسيان وسم صف — نفس جملة الإدراج تكتب is_demo مباشرة؛
-- (2) الحذف يعتمد فقط على هذا العمود + الرسم البياني الحقيقي لقيود المفاتيح الأجنبية (مُستخرَج
-- آلياً من ملفات الهجرة، لا تخميناً) بدل الاعتماد على اتساق ON DELETE CASCADE عبر 112 جدولاً
-- (غير متّسق فعلياً: أغلب جداول البنود CASCADE من أصلها، لكن بعضها — deposit_refunds/
-- deposit_cancellations/reservation_deliveries/reservation_cancellations/
-- reservation_deposit_refunds/customer_receipt_allocations/supplier_payment_allocations —
-- ليست كذلك؛ أداة الحذف (services/demoData/*) تتعامل مع هذه الاستثناءات بحذف مشتق عبر الربط
-- بعمود المرجع إلى الجدول الجذر الموسوم، دون إضافة عمود is_demo جديد لها).
--
-- لا تُوسَم جداول السجلّ الدائم (security_audit_log، backup_log) ولا الجداول المرجعية/الإعداد
-- التي يُعاد استخدامها كما هي (accounts، units، custom_field_defs، waste_reasons،
-- work_order_stages، price_lists) — البيانات التجريبية تُلحَق إليها، لا تُنشئ نسخة موازية منها.
-- stock_balances وcustom_field_values ليستا "مستندات" (لا حدث إنشاء مستقل لهما)، فتُحذف صفوفهما
-- بالاشتقاق من item_id/entity_id ضمن الجداول الموسومة، لا بعمود خاص بهما أيضاً.
ALTER TABLE items ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE subledger_entities ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE size_charts ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_quote_requests ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE supplier_quotes ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_requisitions ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_invoices ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE purchase_returns ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE sales_quotes ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE sales_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE pos_invoices ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE journal_entries ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE stock_transfers ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE stock_counts ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE branch_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE production_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE packing_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE boms ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE deposits ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE reservations ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE work_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE customer_measurement_profiles ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE customer_fabric_bailments ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE bulk_orders ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE appointments ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE cash_disbursements ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE promotions ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE commission_rules ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE waste_documents ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE item_batches ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE item_serials ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE stock_moves ADD COLUMN is_demo boolean NOT NULL DEFAULT false;

-- فهارس جزئية فقط على is_demo=true — البيانات التجريبية أقلية دائماً مقارنة بالبيانات الحقيقية
-- في أي تنصيب فعلي، فالفهرس الجزئي يبقى صغيراً ويخدم كلاً من "حذف التجريبي" و"هل توجد بيانات
-- حقيقية؟" (فحص عكسي: أي صف NOT is_demo) بكفاءة.
CREATE INDEX idx_items_is_demo ON items(is_demo) WHERE is_demo;
CREATE INDEX idx_subledger_entities_is_demo ON subledger_entities(is_demo) WHERE is_demo;
CREATE INDEX idx_size_charts_is_demo ON size_charts(is_demo) WHERE is_demo;
CREATE INDEX idx_purchase_quote_requests_is_demo ON purchase_quote_requests(is_demo) WHERE is_demo;
CREATE INDEX idx_supplier_quotes_is_demo ON supplier_quotes(is_demo) WHERE is_demo;
CREATE INDEX idx_purchase_requisitions_is_demo ON purchase_requisitions(is_demo) WHERE is_demo;
CREATE INDEX idx_purchase_orders_is_demo ON purchase_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_purchase_invoices_is_demo ON purchase_invoices(is_demo) WHERE is_demo;
CREATE INDEX idx_purchase_returns_is_demo ON purchase_returns(is_demo) WHERE is_demo;
CREATE INDEX idx_sales_quotes_is_demo ON sales_quotes(is_demo) WHERE is_demo;
CREATE INDEX idx_sales_orders_is_demo ON sales_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_pos_invoices_is_demo ON pos_invoices(is_demo) WHERE is_demo;
CREATE INDEX idx_journal_entries_is_demo ON journal_entries(is_demo) WHERE is_demo;
CREATE INDEX idx_stock_transfers_is_demo ON stock_transfers(is_demo) WHERE is_demo;
CREATE INDEX idx_stock_counts_is_demo ON stock_counts(is_demo) WHERE is_demo;
CREATE INDEX idx_branch_orders_is_demo ON branch_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_production_orders_is_demo ON production_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_packing_orders_is_demo ON packing_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_boms_is_demo ON boms(is_demo) WHERE is_demo;
CREATE INDEX idx_deposits_is_demo ON deposits(is_demo) WHERE is_demo;
CREATE INDEX idx_reservations_is_demo ON reservations(is_demo) WHERE is_demo;
CREATE INDEX idx_work_orders_is_demo ON work_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_customer_measurement_profiles_is_demo ON customer_measurement_profiles(is_demo) WHERE is_demo;
CREATE INDEX idx_customer_fabric_bailments_is_demo ON customer_fabric_bailments(is_demo) WHERE is_demo;
CREATE INDEX idx_bulk_orders_is_demo ON bulk_orders(is_demo) WHERE is_demo;
CREATE INDEX idx_appointments_is_demo ON appointments(is_demo) WHERE is_demo;
CREATE INDEX idx_cash_disbursements_is_demo ON cash_disbursements(is_demo) WHERE is_demo;
CREATE INDEX idx_promotions_is_demo ON promotions(is_demo) WHERE is_demo;
CREATE INDEX idx_commission_rules_is_demo ON commission_rules(is_demo) WHERE is_demo;
CREATE INDEX idx_waste_documents_is_demo ON waste_documents(is_demo) WHERE is_demo;
CREATE INDEX idx_item_batches_is_demo ON item_batches(is_demo) WHERE is_demo;
CREATE INDEX idx_item_serials_is_demo ON item_serials(is_demo) WHERE is_demo;
CREATE INDEX idx_stock_moves_is_demo ON stock_moves(is_demo) WHERE is_demo;
