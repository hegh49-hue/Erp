-- Three roles: admin (everything), accountant (accounting + reports only),
-- cashier (POS + their own shift only, via cashier_entity_id linking them to
-- the cashbox analytical element they operate).
-- SQLite port note: the role CHECK constraint widening (originally a DROP/ADD CONSTRAINT
-- here) is already the final set in 001_core.sql's CREATE TABLE users — SQLite can't alter
-- a CHECK constraint in place, and a fresh install has no earlier state to widen anyway.
ALTER TABLE users ADD COLUMN cashier_entity_id uuid REFERENCES subledger_entities(id);
