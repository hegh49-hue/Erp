-- Fiscal years & periods — a reporting/closing/locking overlay, not a reclassification of
-- anything that already exists. Every transaction's OWN date (entry_date / invoice date)
-- still determines which year/period it falls under automatically; nothing here renumbers
-- invoices (pos_invoice_seq in seq_counters is untouched and stays strictly sequential
-- forever, see migrations/004_pos.sql) or retroactively changes a posted invoice. The
-- fiscal year chosen at login is only a default reporting context (see companies.
-- login_show_fiscal_year from 025_username_login.sql) — never something that moves a
-- transaction between years.
CREATE TABLE fiscal_years (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  name text NOT NULL,                          -- e.g. "2026" — display only, not parsed
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  -- Set once the year-end closing journal entry (see services/fiscalPeriods.js) has been
  -- posted; re-closing (after an explicit re-open) replaces this with a fresh entry rather
  -- than leaving the old one orphaned.
  closing_entry_id uuid REFERENCES journal_entries(id),
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (start_date, end_date)
);
CREATE INDEX idx_fiscal_years_dates ON fiscal_years(start_date, end_date);

-- 12 months + 4 quarters are generated together for every fiscal year (see
-- generateFiscalYear() in services/fiscalPeriods.js) — both granularities always exist side
-- by side so the admin can lock either one independently; a date is considered locked if
-- EITHER the month or the quarter containing it is closed.
CREATE TABLE fiscal_periods (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  fiscal_year_id uuid NOT NULL REFERENCES fiscal_years(id) ON DELETE CASCADE,
  period_type text NOT NULL CHECK (period_type IN ('month','quarter')),
  seq integer NOT NULL,                        -- 1-12 for month, 1-4 for quarter
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id),
  UNIQUE (fiscal_year_id, period_type, seq)
);
CREATE INDEX idx_fiscal_periods_dates ON fiscal_periods(period_type, start_date, end_date);
CREATE INDEX idx_fiscal_periods_year ON fiscal_periods(fiscal_year_id);

-- Which calendar month a fiscal year starts on (1=January, default) — used only when
-- GENERATING a new fiscal year's dates/periods; existing years already have explicit dates
-- and are never affected by changing this afterward.
ALTER TABLE companies ADD COLUMN fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12);
