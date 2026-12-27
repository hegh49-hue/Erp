// خدمة تنفيذ "تحميل/حذف البيانات التجريبية" — طلب F. الآلية العامة هنا (نسخة احتياطية إلزامية،
// فحص بيانات حقيقية، تنفيذ القالب عبر نفس نداءات الـAPI التي يستخدمها أي مستخدم فعلي (لا تكرار
// لمنطق الأعمال)، ثم وسم كل صف جديد ظهر أثناء ذلك is_demo=true عبر مقارنة "قبل/بعد" على كل جدول
// موسوم — لا عبر تمرير is_demo يدوياً خلال عشرات الـroutes الحالية (قد يُنسى في أحدها، ويطال
// تعديل كل تلك الملفات). منطق كل قالب (ما يُنشَأ فعلياً) في services/demoData/templates/*.js.
const { pool, withTransaction } = require('../../db/pool');
const { ApiError } = require('../../middleware/asyncHandler');
const backup = require('../backup');
const recovery = require('../recovery');
const { DELETION_PLAN } = require('./deletionPlan');

// كل جدول تحمل is_demo (migration 048) — نفس القائمة بالضبط، لازمة هنا للقطة "قبل/بعد" الشاملة
// ولعدّ/تقرير ما تم تحميله أو حذفه.
const DEMO_TABLES = [
  'items', 'subledger_entities', 'size_charts', 'purchase_quote_requests', 'supplier_quotes',
  'purchase_requisitions', 'purchase_orders', 'purchase_invoices', 'purchase_returns', 'sales_quotes',
  'sales_orders', 'pos_invoices', 'journal_entries', 'stock_transfers', 'stock_counts', 'branch_orders',
  'production_orders', 'packing_orders', 'boms', 'deposits', 'reservations', 'work_orders',
  'customer_measurement_profiles', 'customer_fabric_bailments', 'bulk_orders', 'appointments',
  'cash_disbursements', 'promotions', 'commission_rules', 'waste_documents', 'item_batches',
  'item_serials', 'stock_moves',
  // طلب G (مكتب الخدمات) — migration 050.
  'govt_services', 'onbehalf_expenses', 'document_custody', 'customer_documents', 'recurring_contracts',
];

// الجداول التي يكفي وجود صف حقيقي واحد فيها لاعتبار المنشأة "تعمل فعلياً" — فاتورة بيع أو شراء
// واحدة حقيقية، لا كل الجداول الموسومة (عميل واحد مُضاف يدوياً بلا أي حركة لا يستحق المنع).
const REAL_DATA_CHECK_TABLES = ['pos_invoices', 'purchase_invoices'];

async function hasRealData(client) {
  for (const table of REAL_DATA_CHECK_TABLES) {
    const { rows } = await client.query(`SELECT 1 FROM ${table} WHERE is_demo = false LIMIT 1`);
    if (rows[0]) return true;
  }
  return false;
}

async function countDemoRows(client) {
  const counts = {};
  for (const table of DEMO_TABLES) {
    const { rows } = await client.query(`SELECT COUNT(*) AS n FROM ${table} WHERE is_demo = true`);
    counts[table] = Number(rows[0].n);
  }
  return counts;
}

async function snapshotAllIds(client) {
  const snapshot = {};
  for (const table of DEMO_TABLES) {
    const { rows } = await client.query(`SELECT id FROM ${table}`);
    snapshot[table] = new Set(rows.map((r) => r.id));
  }
  return snapshot;
}

/** يُعلِّم is_demo=true كل صف ظهر في أي من الجداول الموسومة منذ لقطة `before` — انظر رأس
 * الملف لسبب هذا الأسلوب بدل تمرير is_demo عبر كل route. */
async function markNewRowsAsDemo(client, before) {
  const tagged = {};
  for (const table of DEMO_TABLES) {
    const { rows } = await client.query(`SELECT id FROM ${table}`);
    const newIds = rows.map((r) => r.id).filter((id) => !before[table].has(id));
    if (newIds.length > 0) await client.query(`UPDATE ${table} SET is_demo = true WHERE id = ANY($1::uuid[])`, [newIds]);
    tagged[table] = newIds.length;
  }
  return tagged;
}

/** نسخة احتياطية إلزامية قبل أي تحميل أو حذف — تُعيد استخدام runAutoBackup() الموجودة حرفياً
 * (نفس المسار، نفس سجل backup_log، نفس تدوير النسخ القديمة) بدل اختراع آلية نسخ جديدة. */
async function backupFirst() {
  const result = await backup.runAutoBackup();
  if (!result.ok) throw new ApiError(500, `تعذّر إنشاء نسخة احتياطية قبل المتابعة — أُلغيت العملية لحمايتك: ${result.error}`);
  return result;
}

/** يحذف كل البيانات التجريبية فقط ضمن معاملة واحدة، بترتيب مُشتقّ من رسم قيود المفاتيح الأجنبية
 * الحقيقي — انظر deletionPlan.js. لا يلمس البيانات الحقيقية (كل خطوة مقيَّدة بـis_demo=true أو
 * بالاشتقاق عبر جدول موسوم)، ولا سجل التدقيق/النسخ الاحتياطية (append-only دائماً). */
async function deleteDemoData(user) {
  const backupResult = await backupFirst();
  const result = await withTransaction(async (client) => {
    const before = await countDemoRows(client);
    for (const step of DELETION_PLAN) {
      if (step.kind === 'delete') {
        await client.query(`DELETE FROM ${step.table} WHERE is_demo = true`);
      } else if (step.kind === 'deleteVia') {
        await client.query(`DELETE FROM ${step.table} WHERE ${step.column} IN (SELECT id FROM ${step.viaTable} WHERE is_demo = true)`);
      } else if (step.kind === 'deleteViaEither') {
        const whereClauses = step.clauses.map((c) => `${c.column} IN (SELECT id FROM ${c.viaTable} WHERE is_demo = true)`);
        await client.query(`DELETE FROM ${step.table} WHERE ${whereClauses.join(' OR ')}`);
      } else if (step.kind === 'nullSelfRef') {
        const sets = step.columns.map((c) => `${c} = NULL`).join(', ');
        await client.query(`UPDATE ${step.table} SET ${sets} WHERE is_demo = true`);
      } else {
        throw new Error(`خطوة حذف غير معروفة: ${step.kind}`);
      }
    }
    await recovery.logSecurityEvent(client, {
      eventType: 'demo_data_deleted', userId: user.id, email: user.username || user.email,
      detail: `حذف البيانات التجريبية (قبل الحذف: ${JSON.stringify(before)})`,
    });
    return { before };
  });
  return { backup: backupResult, ...result };
}

/** يُشغّل قوالب التحميل المطلوبة (مفاتيح services/demoData/templates/*.js) بترتيب متتابع عبر
 * نداءات HTTP حقيقية إلى الخادم نفسه (نفس أسلوب كل سكربتات اختبار هذه الجلسة) — بنفس رمز
 * المستخدم الذي استدعى التحميل أصلاً (يُمرَّر من الـroute، لا يُولَّد توكن داخلي جديد)، فيمر كل
 * شيء عبر نفس مسارات التحقق/الصلاحيات التي يمر بها أي استخدام حقيقي. يرفض التحميل إن وُجدت
 * بيانات حقيقية ما لم يُؤكَّد صراحة (force)، وينسخ احتياطياً أولاً دائماً. */
async function loadDemoData({ user, token, templateKeys, force }) {
  if (!Array.isArray(templateKeys) || templateKeys.length === 0) throw new ApiError(400, 'اختر قالباً واحداً على الأقل');
  const real = await hasRealData(pool);
  if (real && !force) {
    throw new ApiError(409, 'توجد بيانات حقيقية (فواتير بيع أو شراء فعلية) في النظام بالفعل. أكّد صراحةً (force) للمتابعة رغم ذلك.');
  }
  const backupResult = await backupFirst();

  // server.js مُحمَّل بالفعل (هذا السياق نفسه يعمل داخل عملية الخادم الحيّة) — require يُعيد
  // نفس الوحدة المخزَّنة مسبقاً بلا أي أثر جانبي جديد؛ port/ready يُقرآن هنا فقط (ليس أعلى
  // الملف) لتفادي مشكلة التبعية الدائرية وقت تحميل server.js نفسه لهذه الخدمة لاحقاً عبر route.
  const { ready } = require('../../server');
  const { port } = await ready;
  const base = `http://127.0.0.1:${port}/api`;
  const json = (method, pathname, body) => fetch(`${base}${pathname}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (r) => { const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; } return { status: r.status, data: d }; });

  const before = await snapshotAllIds(pool);
  const summaries = {};
  for (const key of templateKeys) {
    const template = require(`./templates/${key}`);
    summaries[key] = await template.seed({ json });
  }
  const tagged = await markNewRowsAsDemo(pool, before);

  await withTransaction((client) => recovery.logSecurityEvent(client, {
    eventType: 'demo_data_loaded', userId: user.id, email: user.username || user.email,
    detail: `تحميل بيانات تجريبية (${templateKeys.join(', ')}) — ${JSON.stringify(tagged)}`,
  }));

  return { backup: backupResult, templates: templateKeys, summaries, tagged };
}

module.exports = {
  hasRealData, countDemoRows, backupFirst, deleteDemoData, loadDemoData, DEMO_TABLES, REAL_DATA_CHECK_TABLES,
};
