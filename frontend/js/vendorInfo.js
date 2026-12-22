// Owner/vendor notice — shown next to the running app's version number wherever it appears
// (login screen, the app shell's internal footer, Electron's مساعدة ← عن البرنامج). Centralized
// here as the single place to change it; deliberately NOT read from any settings table or
// exposed through any settings screen, so neither a regular user nor the facility admin can
// edit it. Written as a tiny UMD module (not ES modules) so the exact same file loads both as a
// plain <script> in the browser/renderer (frontend/index.html) and via require() from
// electron/main.js (a separate, plain-Node/CommonJS process) — one file, one place to edit.
(function (root, factory) {
  const vendorInfo = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = vendorInfo;
  } else {
    root.VendorInfo = vendorInfo;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const NOTICE_TEXT = '© هشامكو — جميع الحقوق محفوظة — لشراء النظام أو الاستفسار عن حقوق الاستخدام والترخيص: heshamg49@gmail.com | 0562869863';
  function versionLine(version) {
    return `الإصدار ${version}  |  ${NOTICE_TEXT}`;
  }
  return { NOTICE_TEXT, versionLine };
});
