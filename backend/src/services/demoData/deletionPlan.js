// خطة حذف البيانات التجريبية — طلب F. مُشتَقّة يدوياً من الرسم البياني الحقيقي لقيود المفاتيح
// الأجنبية عبر كل ملفات الهجرة (112 جدولاً وقت كتابة هذا — تم استخراج كل REFERENCES/ON DELETE
// فعلياً بسكربت، لا تخميناً، قبل كتابة هذه القائمة)، وليس تخميناً أو ترتيباً "منطقياً" فقط.
// القاعدة: لأن `PRAGMA foreign_keys = ON` مفعَّلة دائماً (db/pool.js)، أي صف "مرجعي" (referencer)
// يجب أن يُحذف أو تُفرَّغ إشارته قبل حذف الصف الذي يشير إليه، ما لم يكن القيد CASCADE (وعندها
// يُحذف تلقائياً مع والده) — الاعتماد هنا لا يفترض ثبات CASCADE في كل مكان (غير متّسق فعلياً في
// هذا المخطط)، بل يذكر صراحةً أي جدول تابع غير CASCADE يجب تفريغه يدوياً قبل والده.
//
// كل خطوة إما:
//   - delete(table): DELETE FROM table WHERE is_demo = true — لجدول "جذر" وُسِم مباشرة.
//   - deleteVia(table, column, viaTable): يحذف فقط الصفوف المرتبطة بسجل تجريبي في viaTable (لا
//     يحتاج عمود is_demo خاص به — الجدول نفسه قد يحمل صفوفاً حقيقية غير مرتبطة، كدفعة مقدّمة
//     حقيقية لا علاقة لها بفاتورة تجريبية) — يُستخدَم فقط لاستثناءات غير-CASCADE محدَّدة بدقة.
// الترتيب الكامل موثّق قسماً فقسماً أدناه بالسبب الحقيقي من الرسم البياني، لا افتراضاً.
const DELETION_PLAN = [
  // ---------- 0) تفريغ مسبق: صفوف تابعة لا تُحذف تلقائياً (CASCADE) من فواتير المبيعات/الشراء
  // لكنها تشير إليها RESTRICT — يجب تفريغها قبل حذف تلك الفواتير، رغم أن جداولها الأصل
  // (deposits/reservations) تُحذف لاحقاً هي نفسها في قسم 3. ----------
  { kind: 'deleteVia', table: 'customer_receipt_allocations', column: 'invoice_id', viaTable: 'pos_invoices' },
  { kind: 'deleteVia', table: 'deposit_payments', column: 'invoice_id', viaTable: 'pos_invoices' },
  { kind: 'deleteVia', table: 'deposit_settlements', column: 'invoice_id', viaTable: 'pos_invoices' },
  { kind: 'deleteVia', table: 'reservation_deliveries', column: 'invoice_id', viaTable: 'pos_invoices' },
  { kind: 'deleteVia', table: 'reservation_payments', column: 'invoice_id', viaTable: 'pos_invoices' },
  { kind: 'deleteVia', table: 'supplier_payment_allocations', column: 'invoice_id', viaTable: 'purchase_invoices' },

  // طلب G (مكتب الخدمات): onbehalf_expenses/document_custody يشيران إلى work_orders (قسم 5)
  // وonbehalf_expenses أيضاً إلى pos_invoices (قسم 2) بلا CASCADE على أيٍّ منهما — كلاهما موسوم
  // بعمود is_demo خاص به (مستند مستقل أنشأه القالب مباشرة، لا تابع)، فيُحذف بـ delete عادي هنا
  // قبل كليهما، لا بـ deleteVia.
  { kind: 'delete', table: 'onbehalf_expenses' },
  { kind: 'delete', table: 'document_custody' },

  // ---------- 1) دورة المشتريات: المردود يشير لفاتورة الشراء RESTRICT، والفاتورة لأمر الشراء
  // RESTRICT، والأمر لطلب التسعير أو عرض المورّد RESTRICT، وعرض المورّد لطلب عرض الأسعار
  // RESTRICT. كل *_lines تابعة CASCADE من جذرها فلا تحتاج خطوة خاصة. ----------
  { kind: 'delete', table: 'purchase_returns' },
  { kind: 'delete', table: 'purchase_invoices' },
  { kind: 'delete', table: 'purchase_orders' },
  { kind: 'delete', table: 'supplier_quotes' },
  { kind: 'delete', table: 'purchase_requisitions' },
  { kind: 'delete', table: 'purchase_quote_requests' },

  // ---------- 2) دورة المبيعات وفواتير الكاشير: pos_invoices تشير لنفسها (مردود/تبادل) وإلى
  // reservations/sales_orders/work_orders RESTRICT، فيجب تفريغ الإشارة الذاتية ثم حذفها هنا
  // قبل تلك الثلاثة، التي تُحذف لاحقاً في قسمَي 3/4. sales_orders تشير لـsales_quotes RESTRICT.
  // ----------
  { kind: 'nullSelfRef', table: 'pos_invoices', columns: ['original_invoice_id', 'exchange_new_invoice_id'] },
  { kind: 'delete', table: 'pos_invoices' },
  { kind: 'delete', table: 'sales_orders' },
  { kind: 'delete', table: 'sales_quotes' },

  // ---------- 3) المخزون بين الفروع/الإنتاج: stock_transfers تشير لـbranch_orders RESTRICT،
  // وproduction_order_line_sources (تابع CASCADE لـproduction_orders) يشير لـbranch_order_lines
  // (تابع CASCADE لـbranch_orders) RESTRICT — فيجب حذف stock_transfers وproduction_orders قبل
  // branch_orders. packing_order_lines (تابع CASCADE لـpacking_orders) يشير لـwork_orders/boms
  // RESTRICT، فيجب حذف packing_orders قبلهما (قسم 4). ----------
  { kind: 'delete', table: 'stock_transfers' },
  { kind: 'delete', table: 'production_orders' },
  { kind: 'delete', table: 'branch_orders' },
  { kind: 'delete', table: 'packing_orders' },
  { kind: 'delete', table: 'bulk_orders' },
  { kind: 'delete', table: 'customer_fabric_bailments' },

  // ---------- 4) الدفعات المقدمة/التأمينات والحجوزات: deposit_cancellations/deposit_refunds
  // تشير لـdeposits RESTRICT (لا CASCADE)، وreservation_cancellations/
  // reservation_deposit_refunds تشير لـreservations RESTRICT (لا CASCADE) — يجب تفريغها قبل
  // حذف deposits/reservations نفسها. ----------
  { kind: 'deleteVia', table: 'deposit_cancellations', column: 'deposit_id', viaTable: 'deposits' },
  { kind: 'deleteVia', table: 'deposit_refunds', column: 'deposit_id', viaTable: 'deposits' },
  { kind: 'deleteVia', table: 'reservation_cancellations', column: 'reservation_id', viaTable: 'reservations' },
  { kind: 'deleteVia', table: 'reservation_deposit_refunds', column: 'reservation_id', viaTable: 'reservations' },
  { kind: 'delete', table: 'deposits' },
  { kind: 'delete', table: 'reservations' },

  // ---------- 5) أوامر العمل (تفصيل/تجميع) ووصفات التصنيع: work_orders تشير لـboms RESTRICT.
  // ----------
  { kind: 'delete', table: 'work_orders' },
  { kind: 'delete', table: 'boms' },
  { kind: 'delete', table: 'customer_measurement_profiles' },

  // ---------- 6) مستندات مستقلة بلا تعارض متبادل مع أي مما سبق. ----------
  { kind: 'delete', table: 'appointments' },
  { kind: 'delete', table: 'cash_disbursements' },
  { kind: 'delete', table: 'waste_documents' },
  { kind: 'delete', table: 'stock_counts' },
  { kind: 'delete', table: 'promotions' },
  { kind: 'delete', table: 'commission_rules' },
  // طلب G: recurring_contracts (CASCADE إلى recurring_contract_runs الخاصة بها) وcustomer_
  // documents مستقلان تماماً — لا تعارض مع أي مما سبق. govt_services (الكتالوج) آمن الآن فقط
  // بعد حذف work_orders أعلاه (قسم 5)، التي تشير إليه RESTRICT عبر govt_service_id.
  { kind: 'delete', table: 'recurring_contracts' },
  { kind: 'delete', table: 'customer_documents' },
  { kind: 'delete', table: 'govt_services' },

  // ---------- 7) حركات المخزون/الدفعات/الأرقام التسلسلية: تشير كلها لـitems RESTRICT
  // (وstock_moves أيضاً لـjournal_entries RESTRICT)، فيجب حذفها قبل الحسابين التاليين.
  // item_serials تشير لـitem_batches RESTRICT أيضاً، وstock_moves كذلك. ----------
  { kind: 'delete', table: 'stock_moves' },
  { kind: 'delete', table: 'item_serials' },
  { kind: 'delete', table: 'item_batches' },

  // ---------- 8) أرصدة المخزون (ليست "مستنداً" بل صفاً متراكماً لكل صنف/مستودع، تُحذف صفوفها
  // بالاشتقاق لا بعمود is_demo خاص) وقيم الحقول المخصصة (جدول متعدد الأشكال بلا قيد مفتاح أجنبي
  // لجدول بعينه — يُحذف بالاشتقاق أيضاً، ويصحّ تشغيله في أي موضع قبل items/subledger_entities).
  // ----------
  { kind: 'deleteViaEither', table: 'stock_balances', clauses: [{ column: 'item_id', viaTable: 'items' }, { column: 'warehouse_id', viaTable: 'subledger_entities' }] },
  { kind: 'deleteViaEither', table: 'custom_field_values', clauses: [{ column: 'entity_id', viaTable: 'items' }, { column: 'entity_id', viaTable: 'subledger_entities' }] },

  // ---------- 9) القيود المحاسبية — الآن آمنة: كل ما كان يشير إليها RESTRICT (فواتير الشراء/
  // البيع، أوامر العمل، الدفعات، الحجوزات، الأصناف المحوَّلة، المصروفات، الجرد، حركات المخزون)
  // محذوف فعلاً أعلاه؛ journal_lines تابع CASCADE فيُحذف تلقائياً معها. ----------
  { kind: 'delete', table: 'journal_entries' },

  // ---------- 10) الأصناف — الآن آمنة: كل ما يشير إليها RESTRICT محذوف أعلاه (البنود الفرعية
  // لكل مستند CASCADE من جذرها المحذوف فعلاً، والدفعات/الأرقام التسلسلية/الحركات/الأرصدة فوق).
  // جداول المقاسات تُحذف بعد الأصناف لأن items تشير إليها RESTRICT (لا العكس). ----------
  { kind: 'delete', table: 'items' },
  { kind: 'delete', table: 'size_charts' },

  // ---------- 11) الكيانات الفرعية (عملاء/موردون/موظفون/مستودعات/بائعون...) — تُحذف أخيراً
  // دائماً، لأنها تكاد تكون الجدول الوحيد الذي يشير إليه كل شيء تقريباً RESTRICT. ----------
  { kind: 'delete', table: 'subledger_entities' },
];

module.exports = { DELETION_PLAN };
