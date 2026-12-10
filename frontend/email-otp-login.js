// frontend/email-otp-login.js
(() => {
  window.initEmailOtpLogin = function initEmailOtpLogin({ portal, onSuccess }) {
    const tabPassword = document.getElementById('tab-password');
    const tabEmailOtp = document.getElementById('tab-email-otp');
    const passwordForm = document.getElementById('login-form');
    const otpForm = document.getElementById('email-otp-form');
    const stepEmail = document.getElementById('otp-step-email');
    const stepCode = document.getElementById('otp-step-code');
    const otpEmailInput = document.getElementById('otp-email');
    const loginEmailInput = document.getElementById('login-email');
    const otpSentTarget = document.getElementById('otp-sent-target');
    const otpCodeInput = document.getElementById('otp-code');
    const sendBtn = document.getElementById('otp-send-button');
    const verifyBtn = document.getElementById('otp-verify-button');
    const resendBtn = document.getElementById('otp-resend-button');
    const changeEmailBtn = document.getElementById('otp-change-email');
    const messageEl = document.getElementById('login-message');

    if (!tabPassword || !tabEmailOtp || !passwordForm || !otpForm || !messageEl) {
      return null;
    }

    const hideMessageWhenEmpty = messageEl.hasAttribute('hidden');
    let activeEmail = '';
    let cooldownTimer = null;

    function setMessage(text, isSuccess = false) {
      messageEl.textContent = text;
      messageEl.classList.toggle('is-success', Boolean(isSuccess));
      if (text) {
        messageEl.hidden = false;
      } else if (hideMessageWhenEmpty) {
        messageEl.hidden = true;
      }
    }

    function stopCooldown() {
      if (cooldownTimer) {
        window.clearInterval(cooldownTimer);
        cooldownTimer = null;
      }
      if (resendBtn) {
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend code';
      }
    }

    function startCooldown(seconds = 30) {
      stopCooldown();
      if (!resendBtn) return;
      let remaining = seconds;
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend code (${remaining}s)`;
      cooldownTimer = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          stopCooldown();
        } else {
          resendBtn.textContent = `Resend code (${remaining}s)`;
        }
      }, 1000);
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

    function setMethod(method) {
      const useOtp = method === 'otp';
      tabPassword.classList.toggle('is-active', !useOtp);
      tabPassword.setAttribute('aria-selected', String(!useOtp));
      tabEmailOtp.classList.toggle('is-active', useOtp);
      tabEmailOtp.setAttribute('aria-selected', String(useOtp));
      passwordForm.hidden = useOtp;
      otpForm.hidden = !useOtp;
      setMessage('');

      if (useOtp && otpEmailInput && loginEmailInput && !otpEmailInput.value && loginEmailInput.value) {
        otpEmailInput.value = loginEmailInput.value.trim();
      } else if (!useOtp && loginEmailInput && otpEmailInput && !loginEmailInput.value && otpEmailInput.value) {
        loginEmailInput.value = otpEmailInput.value.trim();
      }

      if (useOtp) {
        if (stepCode.hidden) otpEmailInput?.focus();
        else otpCodeInput?.focus();
      } else {
        loginEmailInput?.focus();
      }
    }

    function resetToEmailStep() {
      stopCooldown();
      stepCode.hidden = true;
      stepEmail.hidden = false;
      if (otpCodeInput) otpCodeInput.value = '';
      setMessage('');
      otpEmailInput?.focus();
    }

    async function sendCode(emailOverride) {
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
        activeEmail = email;
        if (otpSentTarget) otpSentTarget.textContent = email;
        stepEmail.hidden = true;
        stepCode.hidden = false;
        if (otpCodeInput) {
          otpCodeInput.value = '';
          otpCodeInput.focus();
        }
        startCooldown(30);
        setMessage(result.message || 'A 6-digit verification code has been sent to your email.', true);
      } catch (error) {
        setMessage(error.message || 'Could not send verification code. Please try again.');
        if (resendBtn && !stepCode.hidden) resendBtn.disabled = false;
      } finally {
        sendBtn.disabled = false;
      }
    }

    async function verifyCode() {
      const email = activeEmail || String(otpEmailInput?.value || '').trim();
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
        if (resendBtn) resendBtn.disabled = Boolean(cooldownTimer);
      } finally {
        verifyBtn.disabled = false;
      }
    }

    tabPassword.addEventListener('click', () => setMethod('password'));
    tabEmailOtp.addEventListener('click', () => setMethod('otp'));

    if (otpCodeInput) {
      otpCodeInput.addEventListener('input', () => {
        otpCodeInput.value = otpCodeInput.value.replace(/\D+/g, '').slice(0, 6);
      });
    }

    otpForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (stepCode.hidden) {
        sendCode();
      } else {
        verifyCode();
      }
    });

    verifyBtn?.addEventListener('click', () => {
      verifyCode();
    });

    resendBtn?.addEventListener('click', () => {
      sendCode(activeEmail);
    });

    changeEmailBtn?.addEventListener('click', () => {
      resetToEmailStep();
    });

    return { setMethod, resetToEmailStep };
  };
})();
