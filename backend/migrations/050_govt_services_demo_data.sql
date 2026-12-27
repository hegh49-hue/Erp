-- طلب G (مكتب الخدمات): وسم الجداول "الجذرية" الجديدة من migration 049 بعمود is_demo حتى يدعم
-- قالب العرض التوضيحي الخاص بهذا القطاع أداة طلب F (تحميل/حذف البيانات التجريبية) دون أي آلية
-- جديدة — نفس اصطلاح migration 048 بالضبط. govt_transaction_fees وgovt_invoice_components لا
-- تحتاجان وسماً خاصاً: كلاهما CASCADE من work_orders/pos_invoices على التوالي (تُحذف تلقائياً
-- مع والدها، تماماً مثل أي جدول *_lines موجود أصلاً وليس في DEMO_TABLES).
ALTER TABLE govt_services ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE onbehalf_expenses ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE document_custody ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE customer_documents ADD COLUMN is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE recurring_contracts ADD COLUMN is_demo boolean NOT NULL DEFAULT false;

CREATE INDEX idx_govt_services_is_demo ON govt_services(is_demo) WHERE is_demo;
CREATE INDEX idx_onbehalf_expenses_is_demo ON onbehalf_expenses(is_demo) WHERE is_demo;
CREATE INDEX idx_document_custody_is_demo ON document_custody(is_demo) WHERE is_demo;
CREATE INDEX idx_customer_documents_is_demo ON customer_documents(is_demo) WHERE is_demo;
CREATE INDEX idx_recurring_contracts_is_demo ON recurring_contracts(is_demo) WHERE is_demo;
