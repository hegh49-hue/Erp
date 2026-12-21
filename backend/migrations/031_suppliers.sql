-- Suppliers module. Deliberately does NOT create a new parallel "suppliers" master table —
-- a supplier is a subledger_entities row under the existing '2000' (الذمم الدائنة/موردين)
-- control account, exactly the same pattern customers already use under '1100' (see
-- routes/customers.js): one generic accounting engine (accountBalance, postJournalEntry,
-- the existing DELETE /subledger/entity/:id movement-check) serves both, with zero new
-- plumbing. is_active on that same row IS "نشط/موقوف" — no new status column needed either.
-- Everything supplier-specific that doesn't fit a scalar JSON field gets its own child table:

CREATE TABLE supplier_contacts (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text,
  email text,
  title text,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_supplier_contacts_entity ON supplier_contacts(supplier_entity_id);

-- file_data is base64 text (same convention as companies.logo) — no separate file-storage
-- service exists anywhere in this app yet, so this avoids inventing one just for suppliers.
CREATE TABLE supplier_attachments (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE CASCADE,
  attachment_type text NOT NULL DEFAULT 'other' CHECK (attachment_type IN ('commercial_registration','vat_certificate','contract','other')),
  file_name text NOT NULL,
  file_data text NOT NULL,
  expiry_date date,
  uploaded_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  uploaded_by uuid REFERENCES users(id)
);
CREATE INDEX idx_supplier_attachments_entity ON supplier_attachments(supplier_entity_id);
CREATE INDEX idx_supplier_attachments_expiry ON supplier_attachments(expiry_date);

CREATE TABLE supplier_items (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  supplier_entity_id uuid NOT NULL REFERENCES subledger_entities(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id),
  agreed_price numeric(18,2),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (supplier_entity_id, item_id)
);
CREATE INDEX idx_supplier_items_entity ON supplier_items(supplier_entity_id);
