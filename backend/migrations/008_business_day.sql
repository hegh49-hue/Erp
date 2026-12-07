-- "Business day" lets a restaurant close a late-night shift after midnight without
-- splitting one night's sales across two calendar dates in reports.
ALTER TABLE companies ADD COLUMN business_day_start_hour int NOT NULL DEFAULT 6 CHECK (business_day_start_hour BETWEEN 0 AND 23);

-- Snapshotted at write time (not recomputed later) so changing the cutoff later never
-- retroactively reclassifies already-posted invoices.
-- SQLite port note: the original Postgres migration backfilled business_date for existing
-- rows then tightened the column to NOT NULL in a second step (ALTER COLUMN ... SET NOT NULL,
-- which SQLite has no equivalent for). Every SQLite install starts with an empty pos_invoices
-- table at this point, so there is nothing to backfill — the column is simply added as NOT
-- NULL with a harmless default straight away.
ALTER TABLE pos_invoices ADD COLUMN business_date date NOT NULL DEFAULT (date('now'));
CREATE INDEX idx_pos_invoices_business_date ON pos_invoices(business_date);
