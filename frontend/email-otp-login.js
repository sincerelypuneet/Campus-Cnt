// frontend/email-otp-login.js
(() => {
  window.initEmailOtpLogin = function initEmailOtpLogin({ portal, onSuccess }) {
    const tabPassword = document.getElementById('tab-password');
    const tabEmailOtp = document.getElementById('tab-email-otp');
    const tabReset = document.getElementById('tab-reset-password');
    const forgotLink = document.getElementById('forgot-password-link');

    const passwordForm = document.getElementById('login-form');
    const otpForm = document.getElementById('email-otp-form');
    const resetForm = document.getElementById('password-reset-form');

    const loginEmailInput = document.getElementById('login-email');
    const loginPasswordInput = document.getElementById('login-password');
    const messageEl = document.getElementById('login-message');

    // OTP controls
    const stepEmail = document.getElementById('otp-step-email');
    const stepCode = document.getElementById('otp-step-code');
    const otpEmailInput = document.getElementById('otp-email');
    const otpSentTarget = document.getElementById('otp-sent-target');
    const otpCodeInput = document.getElementById('otp-code');
    const sendBtn = document.getElementById('otp-send-button');
    const verifyBtn = document.getElementById('otp-verify-button');
    const resendBtn = document.getElementById('otp-resend-button');
    const changeEmailBtn = document.getElementById('otp-change-email');

    // Password reset controls
    const resetStepEmail = document.getElementById('reset-step-email');
    const resetStepConfirm = document.getElementById('reset-step-confirm');
    const resetEmailInput = document.getElementById('reset-email');
    const resetSentTarget = document.getElementById('reset-sent-target');
    const resetCodeInput = document.getElementById('reset-code');
    const resetNewPasswordInput = document.getElementById('reset-new-password');
    const resetSendBtn = document.getElementById('reset-send-button');
    const resetConfirmBtn = document.getElementById('reset-confirm-button');
    const resetResendBtn = document.getElementById('reset-resend-button');
    const resetChangeEmailBtn = document.getElementById('reset-change-email');

    if (!tabPassword || !tabEmailOtp || !passwordForm || !otpForm || !messageEl) {
      return null;
    }

    const hideMessageWhenEmpty = messageEl.hasAttribute('hidden');
    let activeOtpEmail = '';
    let activeResetEmail = '';
    const cooldownTimers = new Map();

    function setMessage(text, isSuccess = false) {
      messageEl.textContent = text;
      messageEl.classList.toggle('is-success', Boolean(isSuccess));
      if (text) {
        messageEl.hidden = false;
      } else if (hideMessageWhenEmpty) {
        messageEl.hidden = true;
      }
    }

    function stopCooldown(button) {
      const id = cooldownTimers.get(button);
      if (id) {
        window.clearInterval(id);
        cooldownTimers.delete(button);
      }
      if (button) {
        button.disabled = false;
        button.textContent = 'Resend code';
      }
    }

    function startCooldown(button, seconds = 30) {
      stopCooldown(button);
      if (!button) return;
      let remaining = seconds;
      button.disabled = true;
      button.textContent = `Resend code (${remaining}s)`;
      const id = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          stopCooldown(button);
        } else {
          button.textContent = `Resend code (${remaining}s)`;
        }
      }, 1000);
      cooldownTimers.set(button, id);
    }

    async function postJson(url, payload) {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.message || `Request failed (${response.status})`);
      }
      return result;
    }

    function sanitizeDigitsInput(inputEl) {
      if (!inputEl) return;
      inputEl.addEventListener('input', () => {
        inputEl.value = inputEl.value.replace(/\D+/g, '').slice(0, 6);
      });
    }

    function setMethod(method, { preserveMessage = false } = {}) {
      const mode = method === 'otp' || method === 'reset' ? method : 'password';
      const isPassword = mode === 'password';
      const isOtp = mode === 'otp';
      const isReset = mode === 'reset';

      tabPassword.classList.toggle('is-active', isPassword);
      tabPassword.setAttribute('aria-selected', String(isPassword));
      tabEmailOtp.classList.toggle('is-active', isOtp);
      tabEmailOtp.setAttribute('aria-selected', String(isOtp));
      if (tabReset) {
        tabReset.classList.toggle('is-active', isReset);
        tabReset.setAttribute('aria-selected', String(isReset));
      }

      passwordForm.hidden = !isPassword;
      otpForm.hidden = !isOtp;
      if (resetForm) resetForm.hidden = !isReset;
      if (!preserveMessage) setMessage('');

      const sharedEmail = String(loginEmailInput?.value || otpEmailInput?.value || resetEmailInput?.value || '').trim();
      if (isOtp && otpEmailInput && !otpEmailInput.value && sharedEmail) otpEmailInput.value = sharedEmail;
      if (isReset && resetEmailInput && !resetEmailInput.value && sharedEmail) resetEmailInput.value = sharedEmail;
      if (isPassword && loginEmailInput && !loginEmailInput.value && sharedEmail) loginEmailInput.value = sharedEmail;

      if (isOtp) {
        if (stepCode?.hidden) otpEmailInput?.focus();
        else otpCodeInput?.focus();
      } else if (isReset && resetForm) {
        if (resetStepConfirm?.hidden) resetEmailInput?.focus();
        else resetCodeInput?.focus();
      } else {
        (loginEmailInput?.value ? loginPasswordInput : loginEmailInput)?.focus();
      }
    }

    function resetToEmailStep() {
      stopCooldown(resendBtn);
      stepCode.hidden = true;
      stepEmail.hidden = false;
      if (otpCodeInput) otpCodeInput.value = '';
      setMessage('');
      otpEmailInput?.focus();
    }

    function resetPasswordStepToEmail() {
      stopCooldown(resetResendBtn);
      if (resetStepConfirm) resetStepConfirm.hidden = true;
      if (resetStepEmail) resetStepEmail.hidden = false;
      if (resetCodeInput) resetCodeInput.value = '';
      if (resetNewPasswordInput) resetNewPasswordInput.value = '';
      setMessage('');
      resetEmailInput?.focus();
    }

    async function sendOtpCode(emailOverride) {
      const email = String(emailOverride ?? otpEmailInput?.value ?? '').trim();
      if (!email) {
        setMessage('Enter your campus email address.');
        otpEmailInput?.focus();
        return;
      }

      sendBtn.disabled = true;
      if (resendBtn) resendBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/email-otp/request', { email, portal });
        activeOtpEmail = email;
        if (otpSentTarget) otpSentTarget.textContent = email;
        stepEmail.hidden = true;
        stepCode.hidden = false;
        if (otpCodeInput) {
          otpCodeInput.value = '';
          otpCodeInput.focus();
        }
        startCooldown(resendBtn, 30);
        setMessage(result.message || 'A 6-digit verification code has been sent to your email.', true);
      } catch (error) {
        setMessage(error.message || 'Could not send verification code. Please try again.');
        if (resendBtn && !stepCode.hidden) resendBtn.disabled = false;
      } finally {
        sendBtn.disabled = false;
      }
    }

    async function verifyOtpCode() {
      const email = activeOtpEmail || String(otpEmailInput?.value || '').trim();
      const code = String(otpCodeInput?.value || '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(code)) {
        setMessage('Enter the 6-digit verification code sent to your email.');
        otpCodeInput?.focus();
        return;
      }

      verifyBtn.disabled = true;
      if (resendBtn) resendBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/email-otp/verify', { email, code, portal });
        await onSuccess(result);
      } catch (error) {
        setMessage(error.message || 'Verification failed. Check your code and try again.');
        if (resendBtn) resendBtn.disabled = cooldownTimers.has(resendBtn);
      } finally {
        verifyBtn.disabled = false;
      }
    }

    async function sendResetCode(emailOverride) {
      if (!resetForm) return;
      const email = String(emailOverride ?? resetEmailInput?.value ?? '').trim();
      if (!email) {
        setMessage('Enter your registered email address.');
        resetEmailInput?.focus();
        return;
      }

      if (resetSendBtn) resetSendBtn.disabled = true;
      if (resetResendBtn) resetResendBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/password-reset/request', { email });
        activeResetEmail = email;
        if (resetSentTarget) resetSentTarget.textContent = email;
        if (resetStepEmail) resetStepEmail.hidden = true;
        if (resetStepConfirm) resetStepConfirm.hidden = false;
        if (resetCodeInput) {
          resetCodeInput.value = '';
          resetCodeInput.focus();
        }
        startCooldown(resetResendBtn, 30);
        setMessage(result.message || 'Reset code sent if an active account exists.', true);
      } catch (error) {
        setMessage(error.message || 'Could not send password reset code.');
        if (resetResendBtn && resetStepConfirm && !resetStepConfirm.hidden) resetResendBtn.disabled = false;
      } finally {
        if (resetSendBtn) resetSendBtn.disabled = false;
      }
    }

    async function confirmResetCode() {
      if (!resetForm) return;
      const email = activeResetEmail || String(resetEmailInput?.value || '').trim();
      const code = String(resetCodeInput?.value || '').replace(/\s+/g, '');
      const newPassword = String(resetNewPasswordInput?.value || '');
      if (!/^\d{6}$/.test(code)) {
        setMessage('Enter the 6-digit reset code sent to your email.');
        resetCodeInput?.focus();
        return;
      }
      if (newPassword.length < 8) {
        setMessage('New password must be at least 8 characters.');
        resetNewPasswordInput?.focus();
        return;
      }

      if (resetConfirmBtn) resetConfirmBtn.disabled = true;
      if (resetResendBtn) resetResendBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/password-reset/confirm', { email, code, newPassword });
        stopCooldown(resetResendBtn);
        if (resetStepConfirm) resetStepConfirm.hidden = true;
        if (resetStepEmail) resetStepEmail.hidden = false;
        if (loginEmailInput) loginEmailInput.value = email;
        if (loginPasswordInput) loginPasswordInput.value = '';
        setMethod('password', { preserveMessage: true });
        setMessage(result.message || 'Password updated successfully. Sign in with your new password.', true);
      } catch (error) {
        setMessage(error.message || 'Could not reset password. Check your code and try again.');
        if (resetResendBtn) resetResendBtn.disabled = cooldownTimers.has(resetResendBtn);
      } finally {
        if (resetConfirmBtn) resetConfirmBtn.disabled = false;
      }
    }

    tabPassword.addEventListener('click', () => setMethod('password'));
    tabEmailOtp.addEventListener('click', () => setMethod('otp'));
    tabReset?.addEventListener('click', () => setMethod('reset'));
    forgotLink?.addEventListener('click', () => setMethod('reset'));

    sanitizeDigitsInput(otpCodeInput);
    sanitizeDigitsInput(resetCodeInput);

    otpForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (stepCode.hidden) sendOtpCode();
      else verifyOtpCode();
    });
    verifyBtn?.addEventListener('click', verifyOtpCode);
    resendBtn?.addEventListener('click', () => sendOtpCode(activeOtpEmail));
    changeEmailBtn?.addEventListener('click', resetToEmailStep);

    resetForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (resetStepConfirm?.hidden) sendResetCode();
      else confirmResetCode();
    });
    resetResendBtn?.addEventListener('click', () => sendResetCode(activeResetEmail));
    resetChangeEmailBtn?.addEventListener('click', resetPasswordStepToEmail);

    return { setMethod, resetToEmailStep, resetPasswordStepToEmail };
  };
})();
