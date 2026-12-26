-- متجر الخضار والفواكه والبهارات (طلب D) — إرجاع صنف تالف/منتهي الصلاحية لمورّد محدَّد من
-- دفعة بعينها (batch_id)، بدل الإرجاع من الرصيد العام للصنف فقط كما كان سابقاً. إضافة صغيرة
-- على مردودات المشتريات الموجودة أصلاً (routes/purchaseReturns.js) — ليست مستنداً جديداً.
ALTER TABLE purchase_return_lines ADD COLUMN batch_id uuid REFERENCES item_batches(id);
