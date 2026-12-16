// Password recovery UI: the shared "one-time code reveal" modal (used at first setup and
// whenever a new admin is created or a password is reset) plus the login screen's "نسيت كلمة
// المرور؟" flow — a simple username-only admin-reviewed request for regular users, and the
// existing recovery-code/vendor-unlock/email-OTP options for the admin account itself.

let recoveryCodeContinueCallback = null;

/** Shows `code` once, requires an explicit "لقد حفظته" confirmation before `onContinue`
 * can run — used after setup, new-admin creation, and every successful password reset
 * (the backend always rotates the code, so this is never optional to acknowledge). */
function showRecoveryCodeModal(code, username, onContinue) {
  document.getElementById('recoveryCodeText').textContent = code;
  document.getElementById('recoveryCodeForEmail').textContent = username ? `لحساب: ${username}` : '';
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
function showForgotPasswordStep(stepId) {
  ['fpUserStep', 'fpCodeStep', 'fpVendorStep', 'fpOtpStep'].forEach((id) => {
    document.getElementById(id).style.display = id === stepId ? 'block' : 'none';
  });
}

function openForgotPassword() {
  showForgotPasswordStep('fpUserStep');
  document.getElementById('fpChallengeBox').style.display = 'none';
  document.getElementById('fpOtpBody').style.display = 'none';
  [
    'fpUserUsername', 'fpCodeUsername', 'fpCode', 'fpCodeNewPassword', 'fpCodeNewPasswordConfirm',
    'fpVendorUsername', 'fpUnlockCode', 'fpVendorNewPassword', 'fpVendorNewPasswordConfirm',
    'fpOtpUsername', 'fpOtpCode', 'fpOtpNewPassword', 'fpOtpNewPasswordConfirm',
  ].forEach((id) => { document.getElementById(id).value = ''; });
  ['fpUserMsg', 'fpCodeMsg', 'fpVendorMsg', 'fpOtpMsg'].forEach((id) => { document.getElementById(id).style.display = 'none'; });
  document.getElementById('fpGoOtpLink').style.display = 'none';
  Api.get('/auth/forgot-password/email-otp-available').then(({ available }) => {
    document.getElementById('fpGoOtpLink').style.display = available ? 'inline' : 'none';
  }).catch(() => {});
  document.getElementById('forgotPasswordOverlay').classList.add('open');
}
document.getElementById('forgotPasswordLink').onclick = (e) => { e.preventDefault(); openForgotPassword(); };
document.getElementById('forgotPasswordCloseBtn').onclick = () => document.getElementById('forgotPasswordOverlay').classList.remove('open');

function closeForgotPasswordAndShowNewCode(username, newRecoveryCode) {
  document.getElementById('forgotPasswordOverlay').classList.remove('open');
  showRecoveryCodeModal(newRecoveryCode, username, () => {
    document.getElementById('loginUsername').value = username || '';
    document.getElementById('loginPassword').value = '';
    showLogin();
    applyLoginScreenOptions();
    document.getElementById('loginError').textContent = 'تم تعيين كلمة مرور جديدة — سجّل الدخول بها الآن';
  });
}

// ---- Regular user: just the username, an admin reviews it elsewhere ----
document.getElementById('fpUserSubmitBtn').onclick = async () => {
  const username = document.getElementById('fpUserUsername').value.trim();
  const msg = document.getElementById('fpUserMsg');
  msg.style.display = 'none';
  if (!username) { msg.className = 'msg err'; msg.textContent = 'اسم المستخدم مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { message } = await Api.post('/auth/forgot-password/request', { username });
    msg.className = 'msg ok'; msg.textContent = message; msg.style.display = 'block';
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};
document.getElementById('fpIAmAdminLink').onclick = (e) => { e.preventDefault(); showForgotPasswordStep('fpCodeStep'); document.getElementById('fpCodeUsername').value = document.getElementById('fpUserUsername').value; };
document.getElementById('fpBackToUserLink').onclick = (e) => { e.preventDefault(); showForgotPasswordStep('fpUserStep'); };

// ---- Admin: recovery code ----
document.getElementById('fpCodeSubmitBtn').onclick = async () => {
  const username = document.getElementById('fpCodeUsername').value.trim();
  const code = document.getElementById('fpCode').value.trim();
  const newPassword = document.getElementById('fpCodeNewPassword').value;
  const confirmPassword = document.getElementById('fpCodeNewPasswordConfirm').value;
  const msg = document.getElementById('fpCodeMsg');
  msg.style.display = 'none';
  if (!username || !code) { msg.className = 'msg err'; msg.textContent = 'اسم المستخدم ورمز الاسترداد مطلوبان'; msg.style.display = 'block'; return; }
  try {
    const { newRecoveryCode } = await Api.post('/auth/forgot-password/reset-with-code', { username, code, newPassword, confirmPassword });
    closeForgotPasswordAndShowNewCode(username, newRecoveryCode);
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};

document.getElementById('fpNoCodeLink').onclick = async (e) => {
  e.preventDefault();
  showForgotPasswordStep('fpVendorStep');
  document.getElementById('fpVendorUsername').value = document.getElementById('fpCodeUsername').value;
  try {
    const { available } = await Api.get('/auth/forgot-password/vendor-available');
    document.getElementById('fpVendorUnavailableMsg').style.display = available ? 'none' : 'block';
    document.getElementById('fpVendorBody').style.display = available ? 'block' : 'none';
  } catch {
    document.getElementById('fpVendorUnavailableMsg').style.display = 'block';
    document.getElementById('fpVendorBody').style.display = 'none';
  }
};
document.getElementById('fpBackToCodeLink').onclick = (e) => { e.preventDefault(); showForgotPasswordStep('fpCodeStep'); };
document.getElementById('fpOtpBackToCodeLink').onclick = (e) => { e.preventDefault(); showForgotPasswordStep('fpCodeStep'); };

document.getElementById('fpVendorRequestBtn').onclick = async () => {
  const username = document.getElementById('fpVendorUsername').value.trim();
  const msg = document.getElementById('fpVendorMsg');
  msg.style.display = 'none';
  if (!username) { msg.className = 'msg err'; msg.textContent = 'اسم المستخدم مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { challenge, expiresAt } = await Api.post('/auth/forgot-password/vendor-challenge', { username });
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
  const username = document.getElementById('fpVendorUsername').value.trim();
  const unlockCode = document.getElementById('fpUnlockCode').value.trim();
  const newPassword = document.getElementById('fpVendorNewPassword').value;
  const confirmPassword = document.getElementById('fpVendorNewPasswordConfirm').value;
  const msg = document.getElementById('fpVendorMsg');
  msg.style.display = 'none';
  if (!unlockCode) { msg.className = 'msg err'; msg.textContent = 'رمز الفتح مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { newRecoveryCode } = await Api.post('/auth/forgot-password/vendor-unlock', { unlockCode, newPassword, confirmPassword });
    closeForgotPasswordAndShowNewCode(username, newRecoveryCode);
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};

// ---- Admin: one-time code emailed (third method — only offered when SMTP + the admin's own
// email are both configured; see GET /auth/forgot-password/email-otp-available) ----
document.getElementById('fpGoOtpLink').onclick = (e) => {
  e.preventDefault();
  showForgotPasswordStep('fpOtpStep');
  document.getElementById('fpOtpUsername').value = document.getElementById('fpCodeUsername').value;
  document.getElementById('fpOtpBody').style.display = 'none';
};
document.getElementById('fpOtpRequestBtn').onclick = async () => {
  const username = document.getElementById('fpOtpUsername').value.trim();
  const msg = document.getElementById('fpOtpMsg');
  msg.style.display = 'none';
  if (!username) { msg.className = 'msg err'; msg.textContent = 'اسم المستخدم مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { message } = await Api.post('/auth/forgot-password/email-otp/request', { username });
    msg.className = 'msg ok'; msg.textContent = message; msg.style.display = 'block';
    document.getElementById('fpOtpBody').style.display = 'block';
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};
document.getElementById('fpOtpSubmitBtn').onclick = async () => {
  const username = document.getElementById('fpOtpUsername').value.trim();
  const code = document.getElementById('fpOtpCode').value.trim();
  const newPassword = document.getElementById('fpOtpNewPassword').value;
  const confirmPassword = document.getElementById('fpOtpNewPasswordConfirm').value;
  const msg = document.getElementById('fpOtpMsg');
  msg.style.display = 'none';
  if (!code) { msg.className = 'msg err'; msg.textContent = 'الرمز مطلوب'; msg.style.display = 'block'; return; }
  try {
    const { newRecoveryCode } = await Api.post('/auth/forgot-password/email-otp/reset', { username, code, newPassword, confirmPassword });
    closeForgotPasswordAndShowNewCode(username, newRecoveryCode);
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};
