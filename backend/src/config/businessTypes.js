// Shared between routes/setup.js (first-run, mandatory) and routes/settings.js (editable
// later from "بيانات المنشأة") — also drives the POS screen's default starting tab per
// facility (frontend/js/main.js), never a hard restriction on what a role can open.
const BUSINESS_TYPES = ['restaurant', 'retail', 'laundry', 'services', 'factory', 'other'];

module.exports = { BUSINESS_TYPES };
