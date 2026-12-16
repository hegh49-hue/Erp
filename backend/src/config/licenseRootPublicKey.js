// Public half of the vendor's ROOT Ed25519 licensing keypair — safe to ship inside the app
// since a public key can only VERIFY a signature, never create one. The matching PRIVATE
// key never exists in this repository; it lives only on the vendor's own offline machine
// (see tools/vendor-license-tool/README.md). This one key verifies that a license FILE was
// genuinely issued by the vendor; it does NOT verify support access codes directly — each
// license file carries its OWN customer-specific public key (generated fresh per license,
// see services/licensing.js) which is what actually verifies access codes for that
// install, so leaking one customer's key can never expose another customer's install.
//
// Empty by default: until the vendor runs the license tool's key-generation command and
// pastes their public key below (or sets LICENSE_ROOT_PUBLIC_KEY_PEM in the environment),
// no license can ever be activated — see services/licensing.js's licensingAvailable().
const LICENSE_ROOT_PUBLIC_KEY_PEM = process.env.LICENSE_ROOT_PUBLIC_KEY_PEM || '';

module.exports = { LICENSE_ROOT_PUBLIC_KEY_PEM };
