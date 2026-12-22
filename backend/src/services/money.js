// No shared money-rounding helper existed anywhere in this app before (confirmed by
// investigation — the one Math.round hit was a one-off commission calc) — every new document
// in the purchasing/sales cycle uses this so line/document totals round consistently.
function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

module.exports = { round2 };
