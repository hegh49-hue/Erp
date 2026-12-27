-- Request I follow-up — one-click appointment→invoice conversion. Appointments only ever
-- carried a free-text appointment_type with no reference to real billable items, so there was
-- no data to build an invoice from; "تحويل لفاتورة" had to stay a manual two-screen action
-- (book, then separately re-enter everything in POS). This closes that gap the same way every
-- other document in this app already lines up against real items (sales_order_lines,
-- sales_quote_lines, purchase_invoice_lines) — additive only, no existing table touched except
-- one new nullable column on appointments to remember which invoice a conversion produced.

CREATE TABLE appointment_services (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(18,4) NOT NULL DEFAULT 0,
  -- الموظفة المنفّذة لهذا البند تحديداً (قد تختلف عن المورد/العاملة المسؤولة عن الموعد نفسه —
  -- مثال: زيارة أساسية لعاملة وخدمة إضافية لأخرى)؛ تُترك فارغة لتتبع resource_id عند الفوترة.
  staff_entity_id uuid REFERENCES subledger_entities(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_appointment_services_appt ON appointment_services(appointment_id);

-- يُسجَّل عند نجاح "تحويل لفاتورة" — يمنع التكرار ويظهر في قائمة المواعيد أنّ هذا الموعد
-- فُوتر بالفعل وبأي فاتورة.
ALTER TABLE appointments ADD COLUMN invoice_id uuid REFERENCES pos_invoices(id);
