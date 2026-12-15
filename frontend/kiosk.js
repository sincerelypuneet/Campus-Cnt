(() => {
  const params = new URLSearchParams(window.location.search);
  let selectedBuilding = params.get('building') || '';
  let selectedFloor = params.get('floor') || '';
  let autoCycle = params.get('cycle') === '1';
  let latestBuildings = [];
  let rotateTimer = null;

  const buildingPillsEl = document.getElementById('kiosk-building-pills');
  const floorPillsEl = document.getElementById('kiosk-floor-pills');
  const roomGridEl = document.getElementById('kiosk-room-grid');
  const blackoutBannerEl = document.getElementById('kiosk-blackout-banner');
  const campusNameEl = document.getElementById('kiosk-campus-name');
  const announcementsEl = document.getElementById('kiosk-announcements');
  const updatedAtEl = document.getElementById('kiosk-updated-at');
  const rotateBtn = document.getElementById('kiosk-rotate-btn');
  const fullscreenBtn = document.getElementById('kiosk-fullscreen-btn');
  const clockTimeEl = document.getElementById('kiosk-clock-time');
  const clockDateEl = document.getElementById('kiosk-clock-date');

  const escapeHtml = (value) => String(value == null ? '' : value)
    .replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

  function updateClock() {
    const now = window.CampusLiveClock?.now?.() || new Date();
    if (clockTimeEl) {
      clockTimeEl.textContent = now.toLocaleTimeString([], {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    if (clockDateEl) {
      clockDateEl.textContent = now.toLocaleDateString([], {
        timeZone: 'Asia/Kolkata',
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    }
  }

  function statusBadge(status) {
    if (status === 'free') return { cls: 'is-free', label: 'Free Now' };
    if (status === 'in_class') return { cls: 'is-in-class', label: 'In Class' };
    if (status === 'reserved') return { cls: 'is-reserved', label: 'Reserved' };
    return { cls: 'is-maint', label: 'Maintenance' };
  }

  function renderBuildingAndFloorPills(buildings = []) {
    latestBuildings = buildings;
    if (!selectedBuilding && buildings.length && autoCycle) {
      selectedBuilding = buildings[0].building;
    }

    if (buildingPillsEl) {
      buildingPillsEl.innerHTML = [
        `<button type="button" class="kiosk-pill ${selectedBuilding === '' ? 'is-active' : ''}" data-kiosk-building="">All Buildings</button>`,
        ...buildings.map((b) =>
          `<button type="button" class="kiosk-pill ${selectedBuilding === b.building ? 'is-active' : ''}" data-kiosk-building="${escapeHtml(b.building)}">${escapeHtml(b.building)} (${b.free}/${b.total})</button>`
        ),
      ].join('');
    }

    const activeBld = buildings.find((b) => b.building === selectedBuilding);
    if (floorPillsEl) {
      if (activeBld && activeBld.floors?.length) {
        floorPillsEl.innerHTML = [
          `<button type="button" class="kiosk-pill ${selectedFloor === '' ? 'is-active' : ''}" data-kiosk-floor="">All Floors</button>`,
          ...activeBld.floors.map((f) =>
            `<button type="button" class="kiosk-pill ${selectedFloor === f.floor ? 'is-active' : ''}" data-kiosk-floor="${escapeHtml(f.floor)}">${escapeHtml(f.label)}</button>`
          ),
        ].join('');
      } else {
        floorPillsEl.innerHTML = '';
      }
    }
  }

  function renderKioskSnapshot(data) {
    if (campusNameEl && data.campusName) {
      campusNameEl.textContent = `${data.campusName} · Live Display`;
    }

    if (blackoutBannerEl) {
      const modes = Array.isArray(data.buildingModes) ? data.buildingModes : [];
      const modeText = modes.map((m) => `${m.mode === 'fest' ? '🎉 Fest Mode' : '📝 Exam Mode'} — ${m.building}: ${m.title}`).join(' · ');
      if (modeText || data.blackout) {
        blackoutBannerEl.hidden = false;
        blackoutBannerEl.textContent = [modeText, data.blackout ? `Active Campus Notice: ${data.blackout.title} (${data.blackout.kind || 'blackout'})` : ''].filter(Boolean).join('  |  ');
      } else {
        blackoutBannerEl.hidden = true;
      }
    }

    renderBuildingAndFloorPills(data.buildings || []);

    const s = data.summary || {};
    document.getElementById('kpi-free').textContent = String(s.free || 0);
    document.getElementById('kpi-in-class').textContent = String(s.inClass || 0);
    document.getElementById('kpi-reserved').textContent = String(s.reserved || 0);
    document.getElementById('kpi-maint').textContent = String(s.maintenance || 0);
    document.getElementById('kpi-total').textContent = String(s.total || 0);

    const rooms = data.rooms || [];
    if (roomGridEl) {
      roomGridEl.innerHTML = rooms.length
        ? rooms.map((room) => {
            const badge = statusBadge(room.status);
            const facs = (room.facilities || []).slice(0, 3).join(' · ');
            return `
              <a class="kiosk-room-tile ${badge.cls}" href="room.html?id=${encodeURIComponent(room.id)}">
                <div class="kiosk-tile-head">
                  <div>
                    <strong>${escapeHtml(room.roomNumber || room.name)}</strong>
                    <small>${escapeHtml(room.building)} · ${escapeHtml(room.floorLabel || '')}</small>
                  </div>
                  <span class="kiosk-status-pill ${badge.cls}">${escapeHtml(badge.label)}</span>
                </div>
                <p class="kiosk-tile-title">${escapeHtml(room.name)}${room.capacity ? ` · ${escapeHtml(room.capacity)} seats` : ''}</p>
                <p class="kiosk-tile-detail">${escapeHtml(room.detail || '')}</p>
                ${room.nextScheduled ? `<p class="kiosk-tile-next">Next: ${escapeHtml(room.nextScheduled)}</p>` : ''}
                ${facs ? `<p class="kiosk-tile-facs">${escapeHtml(facs)}</p>` : ''}
              </a>`;
          }).join('')
        : '<div class="kiosk-empty">No spaces match the selected building/floor right now.</div>';
    }

    if (announcementsEl) {
      const notices = data.announcements || [];
      announcementsEl.innerHTML = notices.length
        ? notices.map((n) => `<span><strong>${escapeHtml(n.title)}:</strong> ${escapeHtml(n.message)}</span>`).join(' <span class="kiosk-dot">•</span> ')
        : 'All campus buildings open during scheduled operating hours.';
    }

    if (updatedAtEl) {
      const now = window.CampusLiveClock?.now?.() || new Date();
      updatedAtEl.textContent = `Updated ${now.toLocaleTimeString([], { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}`;
    }
  }

  async function refreshKiosk() {
    const query = new URLSearchParams();
    if (selectedBuilding) query.set('building', selectedBuilding);
    if (selectedFloor !== '') query.set('floor', selectedFloor);
    try {
      const response = await fetch(`/api/public/kiosk?${query.toString()}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Unable to load kiosk feed');
      renderKioskSnapshot(data);
    } catch (err) {
      if (roomGridEl) {
        roomGridEl.innerHTML = `<div class="kiosk-empty">${escapeHtml(err.message || 'Could not reach CampusSpace server.')}</div>`;
      }
    }
  }

  function syncRotateState() {
    if (rotateTimer) {
      clearInterval(rotateTimer);
      rotateTimer = null;
    }
    if (rotateBtn) {
      rotateBtn.textContent = `↻ Auto-Cycle: ${autoCycle ? 'On' : 'Off'}`;
      rotateBtn.setAttribute('aria-pressed', String(autoCycle));
      rotateBtn.classList.toggle('is-active', autoCycle);
    }
    if (autoCycle) {
      rotateTimer = setInterval(() => {
        if (!latestBuildings.length) return;
        const idx = latestBuildings.findIndex((b) => b.building === selectedBuilding);
        const next = latestBuildings[(idx + 1) % latestBuildings.length];
        selectedBuilding = next.building;
        selectedFloor = '';
        refreshKiosk();
      }, 12000);
    }
  }

  buildingPillsEl?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-kiosk-building]');
    if (!btn) return;
    selectedBuilding = btn.dataset.kioskBuilding || '';
    selectedFloor = '';
    refreshKiosk();
  });

  floorPillsEl?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-kiosk-floor]');
    if (!btn) return;
    selectedFloor = btn.dataset.kioskFloor || '';
    refreshKiosk();
  });

  rotateBtn?.addEventListener('click', () => {
    autoCycle = !autoCycle;
    syncRotateState();
  });

  fullscreenBtn?.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  updateClock();
  setInterval(updateClock, 1000);
  syncRotateState();
  refreshKiosk();
  setInterval(() => {
    if (!document.hidden) refreshKiosk();
  }, 30000);
})();
