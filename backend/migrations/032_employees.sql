-- Employees module. Same architecture as suppliers (031): an employee IS a
-- subledger_entities row — here under the already-seeded '1500' (سلف وأمانات موظفين)
-- control account (subledger_type='employee') — not a parallel "employees" master
-- table. code = رقم وظيفي (unique per control account, already enforced by
-- subledger_entities' own UNIQUE(control_account_id, code) and editable, unlike
-- suppliers' immutable code). This gets the existing accounting engine, the
-- is_active archive convention, and the movement-check delete pattern for free,
-- ready for if/when a payroll or advances module ever posts against account 1500 —
-- nothing in this phase does, so the movement check is a no-op safety net for now.
CREATE TABLE employee_documents (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  employee_entity_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE CASCADE,
  document_type text NOT NULL DEFAULT 'other' CHECK (document_type IN ('national_id','iqama','passport','work_permit','certificate','other')),
  document_number text,
  issue_date date,
  expiry_date date,
  file_name text,
  file_data text,
  uploaded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  uploaded_by uuid REFERENCES users(id)
);
CREATE INDEX idx_employee_documents_entity ON employee_documents(employee_entity_id);
CREATE INDEX idx_employee_documents_expiry ON employee_documents(expiry_date);
