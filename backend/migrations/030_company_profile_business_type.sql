-- Two additions to the single companies row, both part of making the facility's identity
-- visible everywhere and easy to set up correctly from the very first run:
--
-- commercial_registration: السجل التجاري — shown and editable alongside the existing
-- vat_number/phone/address fields in "بيانات المنشأة" (see routes/settings.js, PUT /company).
--
-- business_type: chosen once, mandatory, at first-run setup (see routes/setup.js, POST
-- /admin) — used only to pick a sensible DEFAULT starting tab in the POS screen per
-- facility (frontend's openApp()); it never hides or restricts anything a role could already
-- see, so an existing install upgrading to this migration (default 'other') behaves exactly
-- as it already did.
ALTER TABLE companies ADD COLUMN commercial_registration text;
ALTER TABLE companies ADD COLUMN business_type text NOT NULL DEFAULT 'other'
  CHECK (business_type IN ('restaurant','retail','laundry','services','factory','other'));
