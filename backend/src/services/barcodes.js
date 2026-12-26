// مولّد باركود EAN-13 فريد — أول استخدام فعلي لرقم تحقق (check digit) في هذا التطبيق (لا توجد
// آلية مشابهة من قبل: باركود الوزن في متجر الخضار يفكّ الرموز فقط، ولا يُنشئ باركودات جديدة).
// بادئة '20' ضمن نطاق الاستخدام الداخلي/داخل المتجر المعتاد لباركودات EAN-13 (نفس نطاق بادئة
// باركود الوزن '2x' في متجر الخضار، لكن بلا أي علاقة بتلك الآلية). يُستخدم عند توليد متغيّرات
// صنف جديدة بالجملة (services/itemVariants.js) حين لا يُدخِل المستخدم باركوداً يدوياً.
function ean13CheckDigit(digits12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10;
}

/** يولّد باركود EAN-13 فريد (غير موجود أصلاً في items.barcode) ويعيده كنص من 13 رقماً. */
async function generateUniqueBarcode(client) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const randomPart = String(Math.floor(Math.random() * 1e10)).padStart(10, '0');
    const digits12 = '20' + randomPart;
    const candidate = digits12 + ean13CheckDigit(digits12);
    const { rows } = await client.query('SELECT 1 FROM items WHERE barcode = $1', [candidate]);
    if (!rows[0]) return candidate;
  }
  throw new Error('تعذّر توليد باركود فريد بعد عدة محاولات');
}

module.exports = { generateUniqueBarcode, ean13CheckDigit };
