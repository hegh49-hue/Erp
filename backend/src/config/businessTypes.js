// Shared between routes/setup.js (first-run, mandatory) and routes/settings.js (editable
// later from "بيانات المنشأة") — drives the POS screen's default starting tab per facility
// (frontend/js/main.js) AND, since the common-foundations initiative, which settings/report
// tree leaves show up at all (frontend/js/settingsTree.js, reportsTree.js — leaves/categories
// tagged with `bizTypes` are filtered against this value). 'custom' is special: it bypasses
// that filtering entirely (shows every leaf, for a facility that doesn't fit any template or
// wants everything visible) — see leafAllowed()/categoryVisibleChildren() in those files.
const BUSINESS_TYPES = [
  'restaurant', 'retail', 'laundry', 'services', 'factory',
  'distributor', 'fabric_tailoring', 'produce', 'car_service', 'govt_office', 'beauty_salon', 'fuel_station', 'property_management', 'property_management_agency', 'hotel', 'custom', 'other',
];

const BUSINESS_TYPE_LABELS = {
  restaurant: 'مطعم',
  retail: 'تجزئة / ملابس',
  laundry: 'مغسلة',
  services: 'خدمات',
  factory: 'مصنع / معمل حلويات',
  distributor: 'موزع',
  fabric_tailoring: 'خياطة وأقمشة',
  produce: 'خضار وفواكه',
  car_service: 'مركز خدمة سيارات',
  govt_office: 'مكتب خدمات وتعقيب معاملات',
  beauty_salon: 'صالون تجميل',
  fuel_station: 'محطة وقود',
  property_management: 'إدارة أملاك',
  property_management_agency: 'إدارة أملاك للغير',
  hotel: 'فندق وشقق',
  custom: 'مخصّص (عرض كل الشاشات)',
  other: 'أخرى',
};

module.exports = { BUSINESS_TYPES, BUSINESS_TYPE_LABELS };
