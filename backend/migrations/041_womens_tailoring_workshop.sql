-- مشغل نسائي (Request H) — a sub-template layered on أقمشة وتفصيل's own تفصيل work order
-- (common-foundations Phase 3's work_orders + fabric/tailoring Phase 2's deposits/attachments/
-- measurement-profile machinery), not a new document type. Four genuinely new, generic pieces:
--
-- 1) appointments — NO scheduling/calendar engine existed anywhere in the app (confirmed by
-- investigation). Built generic (resource_type/resource_id, not "tailor_id") so later sectors
-- already queued (salon, hotel, medical-center bookings) can reuse the same table instead of
-- each inventing its own — see services/appointments.js for the conflict-check logic.
--
-- 2) customer_fabric_bailments — deliberately NOT linked to items/item_batches/stock_balances
-- at all. The request is explicit: fabric a customer brings in themselves must never be entered
-- into inventory or costed — this is pure custody record-keeping (what came in, what went back
-- out at delivery), nothing more.
--
-- 3) work_order_stage_assignments — a per-ORDER (not per stage-definition) worker+piece-rate,
-- because the same "خياطة" stage is sewn by a different tailor on each order. Wage accrual
-- fires through the EXISTING recordLabor() when advanceStage() reaches the assigned stage —
-- see services/workOrders.js's advanceStage extension, not a new wage mechanism.
--
-- 4) user_permissions — the first granular (non-role) permission flag in the app. Today's roles
-- (admin/accountant/cashier) are coarse; "hide measurements/photos unless specially permitted"
-- needs a flag independent of role, since a cashier who normally sees everything POS-related
-- should NOT see customer measurements by default, while a specific cashier might be trusted
-- with them. Deliberately built as a generic (user_id, permission_key) grant table + a small
-- static registry (config/permissions.js) rather than a one-off "can_view_measurements" column,
-- because the coordinator flagged this as the first of several queued "hide sensitive fields
-- unless specially permitted" requirements (salon, pharmacy, medical-center, lab).

-- أمر التفصيل: تاريخ المناسبة، درجة الاستعجال، قماش العميل، نوع فرعي (تعديل ثوب جاهز)، موديل مرجعي.
ALTER TABLE work_orders ADD COLUMN occasion_date date;
ALTER TABLE work_orders ADD COLUMN urgency text NOT NULL DEFAULT 'normal' CHECK (urgency IN ('normal', 'urgent', 'rush'));
ALTER TABLE work_orders ADD COLUMN is_customer_fabric boolean NOT NULL DEFAULT false;
ALTER TABLE work_orders ADD COLUMN order_subtype text; -- NULL = تفصيل عادي؛ 'alteration' = تعديل ثوب جاهز (بلا قماش، رسم ثابت)
ALTER TABLE work_orders ADD COLUMN reference_model text; -- موديل/تصميم مرجعي (وصف حر)

-- كم يوماً قبل تاريخ المناسبة يُحتسب الأمر "مقترب" في عدّاد التنبيهات (نفس اصطلاح
-- default_expiry_alert_days/reservation_default_hold_hours الموجودين أصلاً كأعمدة على companies).
ALTER TABLE companies ADD COLUMN tailoring_occasion_alert_days integer NOT NULL DEFAULT 3;
-- نسبة العربون الافتراضية المقترحة عند إنشاء أمر تفصيل جديد (اقتراح في الواجهة فقط، لا يُفرَض).
ALTER TABLE companies ADD COLUMN tailoring_default_deposit_percent numeric(5,2) NOT NULL DEFAULT 50;

-- قماش العميل (أمانة) — بلا أي صلة بالمخزون أو التكلفة عمداً.
CREATE TABLE customer_fabric_bailments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  description text NOT NULL,
  qty numeric(12,3) NOT NULL,
  unit text,
  received_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  returned_qty numeric(12,3) NOT NULL DEFAULT 0,
  returned_at timestamptz,
  note text,
  created_by uuid REFERENCES users(id)
);
CREATE INDEX idx_fabric_bailments_wo ON customer_fabric_bailments(work_order_id);

-- عامل + أجر بالقطعة لمرحلة مُحدَّدة على أمر مُحدَّد — انظر تعليق أعلى الملف.
CREATE TABLE work_order_stage_assignments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  work_order_id uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  stage_id uuid NOT NULL REFERENCES work_order_stages(id),
  employee_entity_id uuid NOT NULL REFERENCES subledger_entities(id),
  piece_rate numeric(12,2) NOT NULL DEFAULT 0,
  wage_accrued boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (work_order_id, stage_id)
);
CREATE INDEX idx_wo_stage_assignments_wo ON work_order_stage_assignments(work_order_id);

-- مواعيد عامة (قياس/تجربة/تسليم...، وقابلة لإعادة الاستخدام لاحقاً لصالون/فندق/مركز طبي) —
-- resource_type/resource_id عامّان بدل "tailor_id" حتى لا يُعاد بناء نفس الجدول لكل قطاع.
CREATE TABLE appointments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  resource_type text NOT NULL,
  resource_id uuid,
  appointment_type text NOT NULL,
  ref_type text,
  ref_id uuid,
  customer_entity_id uuid REFERENCES subledger_entities(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled', 'no_show')),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_appointments_resource ON appointments(resource_type, resource_id, starts_at);
CREATE INDEX idx_appointments_ref ON appointments(ref_type, ref_id);
CREATE INDEX idx_appointments_starts ON appointments(starts_at);

-- أول صلاحية دقيقة (مستقلة عن الدور) في التطبيق — انظر تعليق أعلى الملف.
CREATE TABLE user_permissions (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_key text NOT NULL,
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, permission_key)
);
