// frontend/shared-nav.js — Unified CampusSpace navigation, mobile bottom bar,
// PWA install prompt, and shareable booking-link helper.
(() => {
  const LINKS = [
    { key: 'rooms', label: 'Rooms', icon: '▤', href: 'find-classroom.html', match: ['find-classroom.html', 'room.html'] },
    { key: 'labs', label: 'Labs', icon: '▦', href: 'computer-labs.html', match: ['computer-labs.html'] },
    { key: 'map', label: 'Map', icon: '🗺', href: 'campus-map.html', match: ['campus-map.html'] },
    { key: 'teachers', label: 'Teachers', icon: '♙', href: 'find-teacher.html', match: ['find-teacher.html', 'teachers.html'] },
    { key: 'bookings', label: 'Bookings', icon: '▧', href: 'student.html', match: ['student.html'] },
  ];
  const page = (window.location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const isActive = (link) => link.match.includes(page);

  function renderTopNav() {
    if (document.querySelector('.shared-topnav')) return;
    const bar = document.createElement('div');
    bar.className = 'shared-topnav';
    bar.setAttribute('data-shared-nav', 'top');
    bar.innerHTML = `<a class="shared-brand" href="index.html"><img class="brand-logo-img" src="campusspace-logo.webp" alt="" width="32" height="22" /> CampusSpace</a>
      <nav aria-label="CampusSpace">
        ${LINKS.map((l) => `<a href="${l.href}" class="${isActive(l) ? 'is-active' : ''}">${l.label}</a>`).join('')}
        <a href="kiosk.html">Live Board</a>
        <a href="index.html">Home</a>
      </nav>`;
    document.body.prepend(bar);
    // Hide legacy per-page back-link bars now superseded by the shared nav.
    document.querySelectorAll('.finder-topbar, .lab-header').forEach((el) => { el.style.display = 'none'; });
  }

  function renderBottomBar() {
    if (document.querySelector('.shared-bottombar')) return;
    const bar = document.createElement('nav');
    bar.className = 'shared-bottombar';
    bar.setAttribute('aria-label', 'CampusSpace mobile');
    bar.setAttribute('data-shared-nav', 'bottom');
    bar.innerHTML = LINKS.map((l) =>
      `<a href="${l.href}" class="${isActive(l) ? 'is-active' : ''}" ${isActive(l) ? 'aria-current="page"' : ''}><span class="shared-bb-icon" aria-hidden="true">${l.icon}</span>${l.label}</a>`
    ).join('');
    document.body.append(bar);
    document.body.classList.add('has-shared-bottombar');
  }

  // ---- Shareable booking links ----
  function buildBookingShareUrl({ resourceId = '', date = '', startTime = '', endTime = '', building = '', roomLabel = '', computerName = '' } = {}) {
    const params = new URLSearchParams();
    if (resourceId) params.set('id', resourceId);
    if (date) params.set('date', date);
    if (startTime) params.set('start', startTime);
    if (endTime) params.set('end', endTime);
    if (building) params.set('building', building);
    if (roomLabel) params.set('room', roomLabel);
    if (computerName) params.set('pc', computerName);
    const qs = params.toString();
    return `${window.location.origin}/room.html${qs ? `?${qs}` : ''}`;
  }

  async function shareBooking(details, text) {
    const url = buildBookingShareUrl(details);
    const payloadText = text || `CampusSpace booking: ${details.roomLabel || 'Room'}${details.building ? ` (${details.building})` : ''}${details.date ? ` on ${details.date}` : ''}${details.startTime ? ` ${details.startTime}–${details.endTime || ''}` : ''} — ${url}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payloadText);
        return { copied: true, url, text: payloadText };
      }
      throw new Error('clipboard unavailable');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = payloadText;
      document.body.append(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      ta.remove();
      return { copied: true, url, text: payloadText };
    }
  }

  document.addEventListener('click', async (event) => {
    const btn = event.target.closest?.('[data-share-booking]');
    if (!btn) return;
    const result = await shareBooking({
      resourceId: btn.dataset.shareBooking,
      date: btn.dataset.shareDate || '',
      startTime: btn.dataset.shareStart || '',
      endTime: btn.dataset.shareEnd || '',
      building: btn.dataset.shareBuilding || '',
      roomLabel: btn.dataset.shareRoom || '',
      computerName: btn.dataset.sharePc || '',
    });
    btn.textContent = '✓ Link copied';
    setTimeout(() => { btn.textContent = 'Share Booking'; }, 2500);
    window.__lastSharedBooking = result;
  });

  // ---- PWA install prompt ----
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    maybeShowInstallPrompt();
  });
  function isStandalone() {
    return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function maybeShowInstallPrompt() {
    if (isStandalone() || document.querySelector('.pwa-install-banner')) return;
    try { if (localStorage.getItem('campusspace-install-dismissed') === '1') return; } catch (_) {}
    const banner = document.createElement('div');
    banner.className = 'pwa-install-banner';
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', 'Install CampusSpace app');
    banner.innerHTML = `<span><strong>Install CampusSpace</strong><br />One-tap rooms, labs, map &amp; bookings — works offline.</span>
      <span style="display:flex;gap:6px;align-items:center;"><button type="button" data-install-yes>Install App</button><button type="button" class="pwa-install-dismiss" data-install-no aria-label="Dismiss install prompt">×</button></span>`;
    document.body.append(banner);
    banner.addEventListener('click', async (event) => {
      if (event.target.closest('[data-install-no]')) {
        try { localStorage.setItem('campusspace-install-dismissed', '1'); } catch (_) {}
        banner.remove();
        return;
      }
      if (event.target.closest('[data-install-yes]')) {
        if (deferredInstall) {
          deferredInstall.prompt();
          await deferredInstall.userChoice.catch(() => null);
          deferredInstall = null;
        } else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
          banner.querySelector('span').innerHTML = '<strong>Install:</strong> tap Share → “Add to Home Screen”.';
          return;
        }
        banner.remove();
      }
    });
  }

  function init() {
    const hasOwnShell = Boolean(document.querySelector('.app-shell, .sidebar'));
    if (!hasOwnShell) {
      renderTopNav();
      renderBottomBar();
    }
    if (deferredInstall) maybeShowInstallPrompt();
    else if (!isStandalone() && /iphone|ipad|ipod/i.test(navigator.userAgent)) maybeShowInstallPrompt();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();

  window.CampusShare = { buildBookingShareUrl, shareBooking };
  window.CampusNav = { links: LINKS };
})();
