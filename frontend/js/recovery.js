// Admin password recovery UI: the shared "one-time code reveal" modal (used at first setup
// and whenever a new admin is created or a password is reset) plus the login screen's
// "نسيت كلمة المرور؟" flow (recovery code, or the vendor challenge/unlock fallback).

let recoveryCodeContinueCallback = null;

/** Shows `code` once, requires an explicit "لقد حفظته" confirmation before `onContinue`
 * can run — used after setup, new-admin creation, and every successful password reset
 * (the backend always rotates the code, so this is never optional to acknowledge). */
function showRecoveryCodeModal(code, email, onContinue) {
  document.getElementById('recoveryCodeText').textContent = code;
  document.getElementById('recoveryCodeForEmail').textContent = email ? `لحساب: ${email}` : '';
  const check = document.getElementById('recoveryCodeConfirmCheck');
  const continueBtn = document.getElementById('recoveryCodeContinueBtn');
  check.checked = false;
  continueBtn.disabled = true;
  recoveryCodeContinueCallback = onContinue || null;
  document.getElementById('recoveryCodeOverlay').classList.add('open');
}
document.getElementById('recoveryCodeConfirmCheck').addEventListener('change', (e) => {
  document.getElementById('recoveryCodeContinueBtn').disabled = !e.target.checked;
});
document.getElementById('recoveryCodeContinueBtn').onclick = () => {
  document.getElementById('recoveryCodeOverlay').classList.remove('open');
  if (recoveryCodeContinueCallback) recoveryCodeContinueCallback();
};
document.getElementById('recoveryCodePrintBtn').onclick = () => window.print();

// ---------- Forgot password ----------
function openForgotPassword() {
  document.getElementById('fpCodeStep').style.display = 'block';
  document.getElementById('fpVendorStep').style.display = 'none';
  document.getElementById('fpChallengeBox').style.display = 'none';
  ['fpCodeEmail', 'fpCode', 'fpCodeNewPassword', 'fpCodeNewPasswordConfirm', 'fpVendorEmail', 'fpUnlockCode', 'fpVendorNewPassword', 'fpVendorNewPasswordConfirm'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('fpCodeMsg').style.display = 'none';
  document.getElementById('fpVendorMsg').style.display = 'none';
  document.getElementById('forgotPasswordOverlay').classList.add('open');
}
document.getElementById('forgotPasswordLink').onclick = (e) => { e.preventDefault(); openForgotPassword(); };
document.getElementById('forgotPasswordCloseBtn').onclick = () => document.getElementById('forgotPasswordOverlay').classList.remove('open');

function closeForgotPasswordAndShowNewCode(email, newRecoveryCode) {
  document.getElementById('forgotPasswordOverlay').classList.remove('open');
  showRecoveryCodeModal(newRecoveryCode, email, () => {
    document.getElementById('loginEmail').value = email || '';
    document.getElementById('loginPassword').value = '';
    showLogin();
    document.getElementById('loginError').textContent = 'تم تعيين كلمة مرور جديدة — سجّل الدخول بها الآن';
  });
}

document.getElementById('fpCodeSubmitBtn').onclick = async () => {
  const email = document.getElementById('fpCodeEmail').value.trim();
  const code = document.getElementById('fpCode').value.trim();
  const newPassword = document.getElementById('fpCodeNewPassword').value;
  const confirmPassword = document.getElementById('fpCodeNewPasswordConfirm').value;
  const msg = document.getElementById('fpCodeMsg');
  msg.style.display = 'none';
  if (!email || !code) { msg.className = 'msg err'; msg.textContent = 'البريد ورمز الاسترداد مطلوبان'; msg.style.display = 'block'; return; }
  try {
    const { newRecoveryCode } = await Api.post('/auth/forgot-password/reset-with-code', { email, code, newPassword, confirmPassword });
    closeForgotPasswordAndShowNewCode(email, newRecoveryCode);
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};

document.getElementById('fpNoCodeLink').onclick = async (e) => {
  e.preventDefault();
  document.getElementById('fpCodeStep').style.display = 'none';
  document.getElementById('fpVendorStep').style.display = 'block';
  document.getElementById('fpVendorEmail').value = document.getElementById('fpCodeEmail').value;
  try {
    const { available } = await Api.get('/auth/forgot-password/vendor-available');
    document.getElementById('fpVendorUnavailableMsg').style.display = available ? 'none' : 'block';
    document.getElementById('fpVendorBody').style.display = available ? 'block' : 'none';
  } catch {
    document.getElementById('fpVendorUnavailableMsg').style.display = 'block';
    document.getElementById('fpVendorBody').style.display = 'none';
  }
};
document.getElementById('fpBackToCodeLink').onclick = (e) => {
  e.preventDefault();
  document.getElementById('fpVendorStep').style.display = 'none';
  document.getElementById('fpCodeStep').style.display = 'block';
};

document.getElementById('fpVendorRequestBtn').onclick = async () => {
  const email = document.getElementById('fpVendorEmail').value.trim();
  const msg = document.getElementById('fpVendorMsg');
  msg.style.display = 'none';
  if (!email) { msg.className = 'msg err'; msg.textContent = 'البريد الإلكتروني مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { challenge, expiresAt } = await Api.post('/auth/forgot-password/vendor-challenge', { email });
    document.getElementById('fpChallengeText').value = challenge;
    document.getElementById('fpChallengeExpiry').textContent = new Date(expiresAt).toLocaleString('ar-SA');
    document.getElementById('fpChallengeBox').style.display = 'block';
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};
document.getElementById('fpChallengeCopyBtn').onclick = async () => {
  const text = document.getElementById('fpChallengeText');
  text.select();
  try { await navigator.clipboard.writeText(text.value); } catch { document.execCommand('copy'); }
};

document.getElementById('fpVendorSubmitBtn').onclick = async () => {
  const email = document.getElementById('fpVendorEmail').value.trim();
  const unlockCode = document.getElementById('fpUnlockCode').value.trim();
  const newPassword = document.getElementById('fpVendorNewPassword').value;
  const confirmPassword = document.getElementById('fpVendorNewPasswordConfirm').value;
  const msg = document.getElementById('fpVendorMsg');
  msg.style.display = 'none';
  if (!unlockCode) { msg.className = 'msg err'; msg.textContent = 'رمز الفتح مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { newRecoveryCode } = await Api.post('/auth/forgot-password/vendor-unlock', { unlockCode, newPassword, confirmPassword });
    closeForgotPasswordAndShowNewCode(email, newRecoveryCode);
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};
