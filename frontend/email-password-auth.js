// frontend/email-password-auth.js
(() => {
  const FACULTY_ALLOWED_DOMAINS = ['mitsgwalior.in', 'mitgwalior.in'];
  const STUDENT_ALLOWED_DOMAINS = ['mitsgwl.ac.in'];

  function getEmailDomain(email) {
    const clean = String(email || '').trim().toLowerCase();
    const atIdx = clean.lastIndexOf('@');
    if (atIdx <= 0 || atIdx === clean.length - 1) return '';
    return clean.slice(atIdx + 1);
  }

  function isAllowedFacultyEmail(email) {
    return FACULTY_ALLOWED_DOMAINS.includes(getEmailDomain(email));
  }

  function isAllowedStudentEmail(email) {
    return STUDENT_ALLOWED_DOMAINS.includes(getEmailDomain(email));
  }

  function validatePortalEmail(email, portal) {
    const domain = getEmailDomain(email);
    if (!domain) return 'Enter a valid email address.';
    if (portal === 'student' && !STUDENT_ALLOWED_DOMAINS.includes(domain)) {
      return 'Only @mitsgwl.ac.in email addresses are accepted for students.';
    }
    if (portal === 'admin' && STUDENT_ALLOWED_DOMAINS.includes(domain)) {
      return 'Students must sign in via the Student Portal using an @mitsgwl.ac.in email.';
    }
    return null;
  }

  window.CampusAuthRules = {
    FACULTY_ALLOWED_DOMAINS,
    STUDENT_ALLOWED_DOMAINS,
    getEmailDomain,
    isAllowedFacultyEmail,
    isAllowedStudentEmail,
    validatePortalEmail,
  };

  window.initEmailPasswordAuth = function initEmailPasswordAuth({ portal, onSuccess } = {}) {
    const tabPassword = document.getElementById('tab-password');
    const tabRegister = document.getElementById('tab-register');
    const tabReset = document.getElementById('tab-reset-password');
    const forgotLink = document.getElementById('forgot-password-link');
    const createAccountLink = document.getElementById('create-account-link');

    const passwordForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');
    const resetForm = document.getElementById('password-reset-form');

    const loginEmailInput = document.getElementById('login-email');
    const loginPasswordInput = document.getElementById('login-password');
    const messageEl = document.getElementById('login-message');

    // Registration controls (Student portal)
    const registerNameInput = document.getElementById('register-name');
    const registerEmailInput = document.getElementById('register-email');
    const registerPasswordInput = document.getElementById('register-password');
    const registerConfirmInput = document.getElementById('register-confirm-password');
    const registerSubmitBtn = document.getElementById('register-submit-button');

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

    if (!tabPassword || !passwordForm || !messageEl) {
      return null;
    }

    const hideMessageWhenEmpty = messageEl.hasAttribute('hidden');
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

    function bindPasswordToggles() {
      document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
        if (btn.dataset.bound === 'true') return;
        btn.dataset.bound = 'true';
        btn.addEventListener('click', () => {
          const targetId = btn.getAttribute('data-toggle-password');
          const input = targetId ? document.getElementById(targetId) : null;
          if (!input) return;
          const showing = input.type === 'text';
          input.type = showing ? 'password' : 'text';
          btn.textContent = showing ? 'Show' : 'Hide';
          btn.setAttribute('aria-pressed', String(!showing));
          btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
        });
      });
    }

    function setMethod(method, { preserveMessage = false, focus = true } = {}) {
      const hasRegister = Boolean(tabRegister && registerForm);
      const hasReset = Boolean(tabReset && resetForm);
      const mode =
        method === 'register' && hasRegister
          ? 'register'
          : method === 'reset' && hasReset
            ? 'reset'
            : 'password';
      const isPassword = mode === 'password';
      const isRegister = mode === 'register';
      const isReset = mode === 'reset';

      tabPassword.classList.toggle('is-active', isPassword);
      tabPassword.setAttribute('aria-selected', String(isPassword));
      if (tabRegister) {
        tabRegister.classList.toggle('is-active', isRegister);
        tabRegister.setAttribute('aria-selected', String(isRegister));
      }
      if (tabReset) {
        tabReset.classList.toggle('is-active', isReset);
        tabReset.setAttribute('aria-selected', String(isReset));
      }

      passwordForm.hidden = !isPassword;
      if (registerForm) registerForm.hidden = !isRegister;
      if (resetForm) resetForm.hidden = !isReset;
      if (!preserveMessage) setMessage('');

      const sharedEmail = String(
        loginEmailInput?.value || registerEmailInput?.value || resetEmailInput?.value || ''
      ).trim();
      if (isRegister && registerEmailInput && !registerEmailInput.value && sharedEmail) {
        registerEmailInput.value = sharedEmail;
      }
      if (isReset && resetEmailInput && !resetEmailInput.value && sharedEmail) {
        resetEmailInput.value = sharedEmail;
      }
      if (isPassword && loginEmailInput && !loginEmailInput.value && sharedEmail) {
        loginEmailInput.value = sharedEmail;
      }

      if (!focus) return;
      if (isRegister && registerForm) {
        (registerNameInput?.value ? registerEmailInput : registerNameInput)?.focus();
      } else if (isReset && resetForm) {
        if (resetStepConfirm?.hidden) resetEmailInput?.focus();
        else resetCodeInput?.focus();
      } else {
        (loginEmailInput?.value ? loginPasswordInput : loginEmailInput)?.focus();
      }
    }

    function resetPasswordStepToEmail({ preserveMessage = false, focus = true } = {}) {
      stopCooldown(resetResendBtn);
      if (resetStepConfirm) resetStepConfirm.hidden = true;
      if (resetStepEmail) resetStepEmail.hidden = false;
      if (resetCodeInput) resetCodeInput.value = '';
      if (resetNewPasswordInput) resetNewPasswordInput.value = '';
      if (!preserveMessage) setMessage('');
      if (focus) resetEmailInput?.focus();
    }

    function resetPasswordVisibility() {
      document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
        const targetId = btn.getAttribute('data-toggle-password');
        const input = targetId ? document.getElementById(targetId) : null;
        if (input) input.type = 'password';
        btn.textContent = 'Show';
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', 'Show password');
      });
    }

    function resetAuthViews({ preserveMessage = false } = {}) {
      resetPasswordStepToEmail({ preserveMessage: true, focus: false });
      registerForm?.reset();
      resetPasswordVisibility();
      setMethod('password', { preserveMessage, focus: false });
    }

    async function handleRegisterSubmit(event) {
      event.preventDefault();
      if (!registerForm || portal !== 'student') return;

      const fullName = String(registerNameInput?.value || '').trim();
      const email = String(registerEmailInput?.value || '').trim();
      const password = String(registerPasswordInput?.value || '');
      const confirmPassword = String(registerConfirmInput?.value || '');

      if (!fullName) {
        setMessage('Enter your full name.');
        registerNameInput?.focus();
        return;
      }
      if (!email) {
        setMessage('Enter your @mitsgwl.ac.in email address.');
        registerEmailInput?.focus();
        return;
      }
      if (!isAllowedStudentEmail(email)) {
        setMessage('Only @mitsgwl.ac.in email addresses are accepted for student registration.');
        registerEmailInput?.focus();
        return;
      }
      if (password.length < 8 || password.length > 128) {
        setMessage('Password must be between 8 and 128 characters.');
        registerPasswordInput?.focus();
        return;
      }
      if (password !== confirmPassword) {
        setMessage('Passwords do not match.');
        registerConfirmInput?.focus();
        return;
      }

      if (registerSubmitBtn) registerSubmitBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/register', { fullName, email, password });
        registerForm.reset();
        if (typeof onSuccess === 'function') {
          await onSuccess(result);
        }
      } catch (error) {
        setMessage(error.message || 'Could not create your account. Please try again.');
      } finally {
        if (registerSubmitBtn) registerSubmitBtn.disabled = false;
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
      const domainError = validatePortalEmail(email, portal);
      if (domainError) {
        setMessage(domainError);
        resetEmailInput?.focus();
        return;
      }

      if (resetSendBtn) resetSendBtn.disabled = true;
      if (resetResendBtn) resetResendBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/password-reset/request', { email, portal });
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
      if (newPassword.length < 8 || newPassword.length > 128) {
        setMessage('New password must be between 8 and 128 characters.');
        resetNewPasswordInput?.focus();
        return;
      }

      if (resetConfirmBtn) resetConfirmBtn.disabled = true;
      if (resetResendBtn) resetResendBtn.disabled = true;
      setMessage('');

      try {
        const result = await postJson('/api/auth/password-reset/confirm', { email, code, newPassword, portal });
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
    tabRegister?.addEventListener('click', () => setMethod('register'));
    tabReset?.addEventListener('click', () => setMethod('reset'));
    forgotLink?.addEventListener('click', () => setMethod('reset'));
    createAccountLink?.addEventListener('click', () => setMethod('register'));

    sanitizeDigitsInput(resetCodeInput);
    bindPasswordToggles();

    registerForm?.addEventListener('submit', handleRegisterSubmit);

    resetForm?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (resetStepConfirm?.hidden) sendResetCode();
      else confirmResetCode();
    });
    resetResendBtn?.addEventListener('click', () => sendResetCode(activeResetEmail));
    resetChangeEmailBtn?.addEventListener('click', () => resetPasswordStepToEmail());

    return { setMethod, resetPasswordStepToEmail, resetAuthViews };
  };
})();
