// frontend/live-events.js — Authenticated SSE stream with serverless polling fallback & browser notification bridge
(() => {
  const listeners = new Map();
  let source = null;
  let reconnectTimer = null;
  let pollTimer = null;
  let lastSeenVersion = null;
  let closedByApp = false;

  function emit(topic, payload) {
    const callbacks = listeners.get(topic);
    if (callbacks) {
      callbacks.forEach((fn) => {
        try {
          fn(payload);
        } catch (_) {}
      });
    }
    const anyCallbacks = listeners.get('*');
    if (anyCallbacks) {
      anyCallbacks.forEach((fn) => {
        try {
          fn({ topic, ...payload });
        } catch (_) {}
      });
    }
  }

  function showDesktopAlert(notification) {
    if (!notification || typeof window === 'undefined' || !('Notification' in window)) return;
    if (window.Notification.permission !== 'granted') return;
    const title = notification.title || 'CampusSpace Update';
    const body = notification.message || '';
    const icon = '/campusspace-logo.webp';
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then((reg) => {
        if (reg && reg.showNotification) {
          reg.showNotification(title, { body, icon, tag: notification.id || 'campusspace-alert' });
        } else {
          new window.Notification(title, { body, icon });
        }
      }).catch(() => {
        try { new window.Notification(title, { body, icon }); } catch (_) {}
      });
    } else {
      try { new window.Notification(title, { body, icon }); } catch (_) {}
    }
  }

  function stopPollingFallback() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function pollVersionOnce() {
    if (closedByApp || (typeof document !== 'undefined' && document.hidden)) return;
    if (typeof fetch !== 'function') return;
    try {
      const res = await fetch('/api/events/version', { credentials: 'same-origin' });
      if (!res.ok) return;
      const sync = await res.json();
      const nextVer = Number(sync?.version || 0);
      if (lastSeenVersion !== null && nextVer > lastSeenVersion) {
        const topics = Array.isArray(sync.topics) && sync.topics.length ? sync.topics : ['floor-status'];
        topics.forEach((t) => emit(t, { version: nextVer, source: 'poll', timestamp: sync.lastEventAt }));
      }
      lastSeenVersion = nextVer;
    } catch (_) {}
  }

  function startPollingFallback() {
    if (pollTimer || closedByApp || typeof window.setInterval !== 'function') return;
    pollVersionOnce();
    pollTimer = window.setInterval(pollVersionOnce, 12000);
  }

  function connect() {
    if (closedByApp || typeof window.EventSource !== 'function') return;
    if (source && source.readyState !== 2) return;
    try {
      source = new window.EventSource('/api/events', { withCredentials: true });
    } catch (_) {
      startPollingFallback();
      return;
    }

    ['connected', 'notification', 'floor-status', 'issues', 'events-booking', 'blackouts', 'audit'].forEach((topic) => {
      source.addEventListener(topic, (event) => {
        let data = {};
        try { data = JSON.parse(event.data || '{}'); } catch (_) {}
        if (data && data.version !== undefined) {
          lastSeenVersion = Math.max(Number(lastSeenVersion || 0), Number(data.version || 0));
        }
        if (topic === 'connected') {
          stopPollingFallback();
        }
        if (topic === 'notification' && data.notification) {
          showDesktopAlert(data.notification);
        }
        emit(topic, data);
      });
    });

    source.onerror = () => {
      if (source) {
        source.close();
        source = null;
      }
      startPollingFallback();
      if (!closedByApp && !reconnectTimer) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, 8000);
      }
    };
  }

  function disconnect() {
    closedByApp = true;
    stopPollingFallback();
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (source) {
      source.close();
      source = null;
    }
  }

  function subscribe(topic, handler) {
    if (typeof handler !== 'function') return () => {};
    if (!listeners.has(topic)) listeners.set(topic, new Set());
    listeners.get(topic).add(handler);
    closedByApp = false;
    connect();
    return () => {
      const set = listeners.get(topic);
      if (set) set.delete(handler);
    };
  }

  function urlBase64ToUint8Array(base64String) {
    const clean = String(base64String || '').trim();
    const pad = '='.repeat((4 - (clean.length % 4)) % 4);
    const base64 = (clean + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = typeof atob === 'function' ? atob(base64) : '';
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      out[i] = raw.charCodeAt(i);
    }
    return out;
  }

  async function subscribeWebPush() {
    if (
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      !navigator.serviceWorker ||
      !('PushManager' in window) ||
      typeof fetch !== 'function'
    ) {
      return { subscribed: false, reason: 'unsupported' };
    }
    try {
      const cfgRes = await fetch('/api/notifications/push-config', { credentials: 'same-origin' });
      if (!cfgRes.ok) return { subscribed: false, reason: 'unauthenticated' };
      const cfg = await cfgRes.json();
      if (!cfg?.configured || !cfg.publicKey) {
        return { subscribed: false, reason: 'unconfigured' };
      }
      const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.ready);
      if (!reg || !reg.pushManager) return { subscribed: false, reason: 'no_sw' };
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
        });
      }
      const saveRes = await fetch('/api/notifications/push-subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub.toJSON ? sub.toJSON() : sub }),
      });
      return { subscribed: saveRes.ok, status: saveRes.ok ? 'active' : 'failed' };
    } catch (err) {
      return { subscribed: false, reason: err?.message || 'error' };
    }
  }

  async function unsubscribeWebPush() {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker || typeof fetch !== 'function') return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      if (!sub) return;
      await fetch('/api/notifications/push-subscribe', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    } catch (_) {}
  }

  async function enableBrowserNotifications() {
    if (!('Notification' in window)) {
      return { granted: false, status: 'unsupported' };
    }
    let granted = window.Notification.permission === 'granted';
    let status = window.Notification.permission;
    if (!granted) {
      const result = await window.Notification.requestPermission();
      granted = result === 'granted';
      status = result;
    }
    let push = null;
    if (granted) {
      push = await subscribeWebPush();
    }
    return { granted, status, webPush: Boolean(push?.subscribed) };
  }

  window.addEventListener('pagehide', disconnect);

  window.CampusLive = {
    connect,
    disconnect,
    subscribe,
    enableBrowserNotifications,
    subscribeWebPush,
    unsubscribeWebPush,
  };
})();
