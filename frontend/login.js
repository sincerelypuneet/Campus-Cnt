const form = document.getElementById('login-form');
const message = document.getElementById('login-message');

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.message || `Request failed (${response.status})`);
  }

  return result;
}

async function completeAdminLogin(result) {
  if (result.role === 'admin') {
    window.location.assign('admin.html');
    return;
  }
  if (result.role === 'teacher') {
    window.location.assign('teacher.html');
    return;
  }
  await requestJson('/api/logout', { method: 'POST' });
  throw new Error('Please sign in with an administrator or teacher account.');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const credentials = Object.fromEntries(new FormData(form));

  button.disabled = true;
  message.classList.remove('is-success');
  message.hidden = true;
  message.textContent = '';

  try {
    const domainError = window.CampusAuthRules?.validatePortalEmail?.(credentials.email, 'admin');
    if (domainError) {
      throw new Error(domainError);
    }

    const result = await requestJson('/api/login', {
      method: 'POST',
      body: JSON.stringify({ ...credentials, portal: 'admin' })
    });

    await completeAdminLogin(result);
  } catch (error) {
    message.textContent = error.message || 'Sign in failed. Please try again.';
    message.hidden = false;
  } finally {
    button.disabled = false;
  }
});

if (typeof window.initEmailPasswordAuth === 'function') {
  window.initEmailPasswordAuth({
    portal: 'admin',
    onSuccess: completeAdminLogin,
  });
}
