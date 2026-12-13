// frontend/login-student.js
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('login-form');
  const message = document.getElementById('login-message');
  const googleErrors = {
    not_configured: 'Google sign-in is not configured yet. Please use email and password.',
    cancelled: 'Google sign-in was cancelled.',
    invalid_state: 'Google sign-in session expired. Please try again.',
    provider_error: 'Google sign-in could not be completed. Please try again.',
    unverified_email: 'Google could not verify your email address.',
    account_not_found: 'No CampusSpace student account is linked to this Google email. Create an account first.',
    account_deactivated: 'This CampusSpace account is deactivated.',
    role_mismatch: 'Please use a student account to sign in to this portal.',
  };
  const googleError = new URLSearchParams(window.location.search).get('google_error');
  if (googleError && googleErrors[googleError]) {
    message.textContent = googleErrors[googleError];
    message.hidden = false;
    window.history.replaceState({}, '', window.location.pathname);
  }

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || `Request failed (${response.status})`);
    }
    return result;
  }

  async function completeStudentLogin(result) {
    if (result.role !== 'student') {
      await requestJson('/api/logout', { method: 'POST' });
      throw new Error('Please sign in with a student account.');
    }

    const next = new URLSearchParams(window.location.search).get('next');
    if (['find-classroom.html', 'find-teacher.html', 'computer-labs.html', 'find-resource.html'].includes(next)) {
      window.location.assign(next);
    } else {
      window.location.assign('student.html');
    }
  }

  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const credentials = Object.fromEntries(new FormData(form));

      button.disabled = true;
      message.classList.remove('is-success');
      message.hidden = true;
      message.textContent = '';

      try {
        const result = await requestJson('/api/login', {
          method: 'POST',
          body: JSON.stringify(credentials),
        });

        await completeStudentLogin(result);
      } catch (error) {
        message.textContent = error.message || 'Sign in failed. Check your campus email and password.';
        message.hidden = false;
      } finally {
        button.disabled = false;
      }
    });
  }

  if (typeof window.initEmailPasswordAuth === 'function') {
    window.initEmailPasswordAuth({
      portal: 'student',
      onSuccess: completeStudentLogin,
    });
  }
});
