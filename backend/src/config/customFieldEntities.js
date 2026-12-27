// Registry of entity types that can carry custom fields (custom_field_defs.entity_type /
// custom_field_values.entity_id — see migration 035). Deliberately an app-level array, not a
// DB CHECK constraint: SQLite can't widen a CHECK in place (005_item_nature.sql), so a brand
// new document type can be added here later with zero migration.
const CUSTOM_FIELD_ENTITY_TYPES = [
  'item', 'customer', 'supplier', 'employee',
  'purchase_order', 'purchase_invoice', 'sales_order', 'sales_invoice',
  'measurement_profile', 'work_order',
  'property', 'property_unit', 'lease',
  'owner', 'management_contract', 'lead',
  'hotel_guest', 'hotel_room', 'hotel_booking',
];

module.exports = { CUSTOM_FIELD_ENTITY_TYPES };
