// Public half of the vendor's Ed25519 recovery-signing keypair — safe to ship inside the
// app since a public key can only VERIFY a signature, never create one. The matching
// PRIVATE key never exists in this repository; it lives only on the vendor's own offline
// machine (see tools/vendor-recovery-tool/README.md), which is the one thing that makes
// the "لا أملك الرمز" unlock codes impossible for anyone else to forge.
//
// Empty by default: until the vendor runs `node vendor-tool.js generate-keypair` and pastes
// their public key below (or sets VENDOR_RECOVERY_PUBLIC_KEY_PEM in the environment), the
// vendor-unlock flow stays disabled — see recovery.js's vendorRecoveryAvailable().
const VENDOR_RECOVERY_PUBLIC_KEY_PEM = process.env.VENDOR_RECOVERY_PUBLIC_KEY_PEM || '';

module.exports = { VENDOR_RECOVERY_PUBLIC_KEY_PEM };
