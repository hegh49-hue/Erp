-- Core: auth, company, chart of accounts, analytical (subledger) elements, double-entry
-- journal — the same accounting engine the desktop app uses, in its own, separate database
-- for the distribution/reps side of the business (see src/services/accounting.js).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'rep' CHECK (role IN ('admin','rep')),
  -- Set only for role='rep': their van's own warehouse (analytical element under 1200) and
  -- their own cash-on-hand (analytical element under 1000) — see routes/reps.js, which
  -- creates all three (user + warehouse + cashbox) together.
  warehouse_entity_id uuid,
  cashbox_entity_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT 'منشأتي',
  vat_number text,
  phone text,
  address text,
  logo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  has_subledger boolean NOT NULL DEFAULT false,
  subledger_type text CHECK (subledger_type IN ('customer','warehouse','cashbox')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((has_subledger AND subledger_type IS NOT NULL) OR (NOT has_subledger))
);

CREATE TABLE subledger_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  control_account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  -- Customer entities only: which rep "owns" this بقالة (so a rep's customer list/picker is
  -- scoped to just theirs), and their credit limit for the point-3 credit-sale check.
  rep_user_id uuid REFERENCES users(id),
  credit_limit numeric(18,2) NOT NULL DEFAULT 0,
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (control_account_id, code)
);
CREATE INDEX idx_subledger_entities_rep ON subledger_entities(rep_user_id);

ALTER TABLE users ADD CONSTRAINT fk_users_warehouse FOREIGN KEY (warehouse_entity_id) REFERENCES subledger_entities(id);
ALTER TABLE users ADD CONSTRAINT fk_users_cashbox FOREIGN KEY (cashbox_entity_id) REFERENCES subledger_entities(id);

CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date date NOT NULL,
  description text NOT NULL,
  reference text,
  source_type text NOT NULL DEFAULT 'manual',
  source_id uuid,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_journal_entries_date ON journal_entries(entry_date);
CREATE INDEX idx_journal_entries_source ON journal_entries(source_type, source_id);

CREATE TABLE journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  line_no int NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  entity_id uuid REFERENCES subledger_entities(id) ON DELETE RESTRICT,
  debit numeric(18,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(18,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK (NOT (debit > 0 AND credit > 0))
);
CREATE INDEX idx_journal_lines_account ON journal_lines(account_id);
CREATE INDEX idx_journal_lines_entity ON journal_lines(entity_id);
CREATE INDEX idx_journal_lines_entry ON journal_lines(entry_id);

-- Gapless invoice/receipt numbering (same convention as the desktop app's pos_invoice_seq) —
-- simpler and more portable across engines than a real SEQUENCE, and proven in production.
CREATE TABLE seq_counters (
  name text PRIMARY KEY,
  value integer NOT NULL DEFAULT 0
);
INSERT INTO seq_counters (name, value) VALUES ('rep_invoice_seq', 0), ('rep_receipt_seq', 0);
