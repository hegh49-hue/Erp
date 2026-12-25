// سجل الصلاحيات الدقيقة (مستقلة عن الدور) — أول استخدام: "عرض مقاسات العملاء وصورهم
// المرجعية" (طلب H، المشغل النسائي). نفس أسلوب CUSTOM_FIELD_ENTITY_TYPES
// (config/customFieldEntities.js): قائمة ثابتة صغيرة يُلحَق بها لاحقاً بدل اختراع عمود/دور
// جديد لكل قطاع — القطاعات القادمة (صالون، صيدلية، مركز طبي، مختبر) ستحتاج نفس نمط "إخفاء
// حقول حساسة إلا لمن يملك صلاحية خاصة"، فتُضيف مفتاحاً هنا فقط دون أي تغيير بنيوي آخر.
const PERMISSION_DEFS = [
  { key: 'view_customer_measurements', label: 'عرض مقاسات العملاء وصورهم/مرفقاتهم المرجعية' },
];

const PERMISSION_KEYS = PERMISSION_DEFS.map((p) => p.key);

module.exports = { PERMISSION_DEFS, PERMISSION_KEYS };
