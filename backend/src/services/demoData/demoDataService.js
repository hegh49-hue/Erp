// خدمة تنفيذ "تحميل/حذف البيانات التجريبية" — طلب F. تُشغَّل هنا الآلية العامة (نسخة احتياطية
// إلزامية أولاً، فحص وجود بيانات حقيقية، تنفيذ خطة الحذف بترتيب آمن ضمن معاملة واحدة، تسجيل في
// سجل التدقيق) المشتركة بين كل القوالب — منطق كل قالب نفسه (ما يُنشَأ فعلياً) في
// services/demoData/templates/*.js، لا هنا.
const { pool, withTransaction } = require('../../db/pool');
const { ApiError } = require('../../middleware/asyncHandler');
const backup = require('../backup');
const recovery = require('../recovery');
const { DELETION_PLAN } = require('./deletionPlan');

// الجداول الفعلية التي نعتبر وجود صف حقيقي (غير تجريبي) فيها "بيانات حقيقية" تمنع التحميل
// التجريبي افتراضياً — نفس الجدولين اللذين يحدّدان عملياً أن المنشأة "تعمل فعلياً" (فاتورة بيع
// أو شراء واحدة حقيقية تكفي)، لا كل الجداول الموسومة (عميل واحد مُضاف يدوياً بلا أي حركة لا
// يستحق منع التحميل التجريبي).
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
  const demoTables = ['items', 'subledger_entities', 'pos_invoices', 'purchase_invoices', 'purchase_returns', 'sales_orders', 'sales_quotes', 'work_orders', 'deposits', 'reservations', 'journal_entries'];
  for (const table of demoTables) {
    const { rows } = await client.query(`SELECT COUNT(*) AS n FROM ${table} WHERE is_demo = true`);
    counts[table] = Number(rows[0].n);
  }
  return counts;
}

/** نسخة احتياطية إلزامية قبل أي تحميل أو حذف للبيانات التجريبية — تُعيد استخدام آلية
 * services/backup.js's runAutoBackup() الموجودة حرفياً (نفس المسار، نفس سجل backup_log، نفس
 * تدوير النسخ القديمة) بدل اختراع آلية نسخ جديدة. تُشغَّل خارج أي معاملة SQL (db.backup()
 * عملية مستوى ملف، لا جزءاً من معاملة الكتابة). ترمي خطأ صريحاً إن فشلت — لا تحميل ولا حذف بلا
 * نسخة احتياطية ناجحة أولاً. */
async function backupFirst() {
  const result = await backup.runAutoBackup();
  if (!result.ok) throw new ApiError(500, `تعذّر إنشاء نسخة احتياطية قبل المتابعة — أُلغيت العملية لحمايتك: ${result.error}`);
  return result;
}

/** يحذف كل البيانات التجريبية فقط (WHERE is_demo = true في الجداول الجذر، أو بالاشتقاق عبرها
 * للاستثناءات غير-CASCADE) ضمن معاملة واحدة، بترتيب مُشتقّ من رسم قيود المفاتيح الأجنبية
 * الحقيقي — انظر deletionPlan.js لتفصيل كل خطوة وسببها. لا يلمس البيانات الحقيقية إطلاقاً (كل
 * خطوة مقيَّدة صراحةً بـis_demo=true أو بالاشتقاق عبر جدول موسوم كذلك)، ولا سجل التدقيق/النسخ
 * الاحتياطية (append-only دائماً بتقليد هذه الجلسة). */
async function deleteDemoData(user) {
  const backupResult = await backupFirst();

  const result = await withTransaction(async (client) => {
    const before = await countDemoRows(client);
    for (const step of DELETION_PLAN) {
      if (step.kind === 'delete') {
        await client.query(`DELETE FROM ${step.table} WHERE is_demo = true`);
      } else if (step.kind === 'deleteVia') {
        await client.query(
          `DELETE FROM ${step.table} WHERE ${step.column} IN (SELECT id FROM ${step.viaTable} WHERE is_demo = true)`
        );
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

module.exports = { hasRealData, countDemoRows, backupFirst, deleteDemoData, REAL_DATA_CHECK_TABLES };
