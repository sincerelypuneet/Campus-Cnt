// frontend/admin-ui.js — Accessible non-blocking toasts and confirmation dialogs for Admin portals
(() => {
  let toastStack = null;

  function ensureToastStack() {
    if (toastStack && toastStack.isConnected) return toastStack;
    toastStack = document.createElement('div');
    toastStack.className = 'admin-toast-stack';
    toastStack.setAttribute('aria-live', 'polite');
    toastStack.setAttribute('aria-atomic', 'false');
    document.body.appendChild(toastStack);
    return toastStack;
  }

  function toast(message, { type = 'info', duration = 3800 } = {}) {
    const clean = String(message || '').trim();
    if (!clean) return;
    if (typeof document === 'undefined' || !document.body) return;

    const stack = ensureToastStack();
    const item = document.createElement('div');
    item.className = `admin-toast is-${['success', 'error', 'warning', 'info'].includes(type) ? type : 'info'}`;
    item.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const text = document.createElement('span');
    text.className = 'admin-toast-message';
    text.textContent = clean;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'admin-toast-close';
    close.setAttribute('aria-label', 'Dismiss notification');
    close.textContent = '×';

    const dismiss = () => {
      if (!item.isConnected) return;
      item.classList.add('is-leaving');
      window.setTimeout(() => item.remove(), 180);
    };

    close.addEventListener('click', dismiss);
    item.append(text, close);
    stack.appendChild(item);

    if (duration > 0) {
      window.setTimeout(dismiss, duration);
    }
  }

  function confirmDialog({
    title = 'Confirm Action',
    message = 'Are you sure you want to continue?',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    danger = false,
  } = {}) {
    if (typeof document === 'undefined' || !document.body) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      const previousFocus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'admin-confirm-overlay';

      const card = document.createElement('div');
      card.className = 'admin-confirm-card';
      card.setAttribute('role', 'alertdialog');
      card.setAttribute('aria-modal', 'true');
      const headingId = `confirm-title-${Date.now()}`;
      const bodyId = `confirm-msg-${Date.now()}`;
      card.setAttribute('aria-labelledby', headingId);
      card.setAttribute('aria-describedby', bodyId);

      const heading = document.createElement('h3');
      heading.id = headingId;
      heading.textContent = title;

      const body = document.createElement('p');
      body.id = bodyId;
      body.textContent = message;

      const actions = document.createElement('div');
      actions.className = 'admin-confirm-actions';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'button button--quiet';
      cancelBtn.textContent = cancelLabel;

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = danger ? 'admin-small-button admin-danger-button admin-confirm-btn' : 'action-btn';
      confirmBtn.textContent = confirmLabel;

      let settled = false;
      function finish(result) {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeyDown);
        overlay.remove();
        if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
          previousFocus.focus();
        }
        resolve(result);
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
      }

      cancelBtn.addEventListener('click', () => finish(false));
      confirmBtn.addEventListener('click', () => finish(true));
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) finish(false);
      });
      document.addEventListener('keydown', onKeyDown);

      actions.append(cancelBtn, confirmBtn);
      card.append(heading, body, actions);
      overlay.appendChild(card);
      document.body.appendChild(overlay);
      confirmBtn.focus();
    });
  }

  window.CampusAdminUI = {
    toast,
    confirm: confirmDialog,
  };
})();
