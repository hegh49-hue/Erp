-- Thermal receipt printer configuration: which installed printer handles the customer
-- invoice vs the kitchen ticket (may be the same device), how many customer-copy prints to
-- send, the effective paper width (drives both the print page size and QR/font layout), and
-- whether receipts show Eastern Arabic-Indic digits instead of the default Latin 0-9.
ALTER TABLE companies ADD COLUMN printer_customer_name text;
ALTER TABLE companies ADD COLUMN printer_kitchen_name text;
ALTER TABLE companies ADD COLUMN printer_customer_copies integer NOT NULL DEFAULT 1;
ALTER TABLE companies ADD COLUMN printer_paper_width_mm text NOT NULL DEFAULT '80' CHECK (printer_paper_width_mm IN ('58','80'));
ALTER TABLE companies ADD COLUMN printer_use_arabic_indic_digits boolean NOT NULL DEFAULT false;
