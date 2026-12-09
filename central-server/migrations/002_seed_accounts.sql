-- Minimal chart of accounts for the distribution ledger — just what reps' transactions
-- touch. Codes deliberately mirror the desktop app's chart (1000/1100/1200/2100/4000/5000)
-- so anyone familiar with that system reads this one the same way.
INSERT INTO accounts (code, name, type, has_subledger, subledger_type) VALUES
  ('1000', 'النقدية - عهد المناديب', 'asset', true, 'cashbox'),
  ('1010', 'البنك', 'asset', false, null),
  ('1100', 'الذمم المدينة - عملاء (بقالات)', 'asset', true, 'customer'),
  ('1200', 'المخزون', 'asset', true, 'warehouse'),
  ('2100', 'ضريبة القيمة المضافة - دائنة', 'liability', false, null),
  ('4000', 'إيرادات المبيعات', 'revenue', false, null),
  ('5000', 'تكلفة البضاعة المباعة', 'expense', false, null);
