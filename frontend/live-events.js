// frontend/live-events.js — Authenticated SSE real-time stream & browser notification bridge
(() => {
  const listeners = new Map();
  let source = null;
  let reconnectTimer = null;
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
    const icon = '/campusspace-logo.jpg';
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

  function connect() {
    if (closedByApp || typeof window.EventSource !== 'function') return;
    if (source && source.readyState !== 2) return;
    try {
      source = new window.EventSource('/api/events', { withCredentials: true });
    } catch (_) {
      return;
    }

    ['connected', 'notification', 'floor-status', 'issues', 'events-booking', 'blackouts', 'audit'].forEach((topic) => {
      source.addEventListener(topic, (event) => {
        let data = {};
        try { data = JSON.parse(event.data || '{}'); } catch (_) {}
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

  async function enableBrowserNotifications() {
    if (!('Notification' in window)) {
      return { granted: false, status: 'unsupported' };
    }
    if (window.Notification.permission === 'granted') {
      return { granted: true, status: 'granted' };
    }
    const result = await window.Notification.requestPermission();
    return { granted: result === 'granted', status: result };
  }

  window.addEventListener('pagehide', disconnect);

  window.CampusLive = {
    connect,
    disconnect,
    subscribe,
    enableBrowserNotifications,
  };
})();
