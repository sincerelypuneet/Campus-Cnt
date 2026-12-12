(() => {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id') || params.get('classroomId') || params.get('labId') || '';
  const urlQrToken = params.get('qrToken') || '';
  let qrToken = urlQrToken;
  try {
    const key = id ? `campus_qr_${id}` : '';
    if (key && urlQrToken) {
      sessionStorage.setItem(key, urlQrToken);
    } else if (key && !qrToken) {
      qrToken = sessionStorage.getItem(key) || '';
    }
  } catch (_) {}

  const titleEl = document.getElementById('room-title');
  const subtitleEl = document.getElementById('room-subtitle');
  const cardEl = document.getElementById('room-status-card');
  const badgeEl = document.getElementById('room-status-badge');
  const detailEl = document.getElementById('room-status-detail');
  const metaEl = document.getElementById('room-meta-grid');
  const actionsEl = document.getElementById('room-actions');
  const errorEl = document.getElementById('room-error');
  const scheduleSection = document.getElementById('room-schedule-section');
  const scheduleDateEl = document.getElementById('room-schedule-date');
  const scheduleListEl = document.getElementById('room-schedule-list');
  const checkinPanelEl = document.getElementById('room-checkin-panel');
  const issuePanelEl = document.getElementById('room-issue-panel');
  const issueFormEl = document.getElementById('room-issue-form');
  const issueFeedbackEl = document.getElementById('room-issue-feedback');
  let activePayload = null;

  const escapeHtml = (value) => String(value == null ? '' : value)
    .replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);

  function badgeMeta(status) {
    if (status === 'maintenance') return { text: 'Under Maintenance', cls: 'status status--busy' };
    if (status === 'in_class') return { text: 'In Class Now', cls: 'status status--busy' };
    if (status === 'reserved') return { text: 'Reserved Now', cls: 'status status--busy' };
    return { text: 'Free Now', cls: 'status' };
  }

  async function loadRoomStatus() {
    if (!id) {
      titleEl.textContent = 'No room selected';
      subtitleEl.textContent = 'Open a room via QR code, Classroom Finder, or Admin Directory.';
      errorEl.textContent = 'Missing room identifier (?id=...).';
      errorEl.hidden = false;
      return;
    }

    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(id)}/status`, { credentials: 'same-origin' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.message || `Could not load status (${response.status})`);
      }
      activePayload = payload;

      const r = payload.resource || {};
      titleEl.textContent = r.name || r.roomNumber || 'Campus Space';
      subtitleEl.textContent = [r.roomType, r.building, r.floor !== '' && r.floor !== undefined ? `Floor ${r.floor}` : '']
        .filter(Boolean)
        .join(' · ');

      const badge = badgeMeta(payload.currentStatus);
      badgeEl.className = badge.cls;
      badgeEl.textContent = badge.text;
      detailEl.textContent = `${payload.currentDetail || ''} · Checked at ${payload.checkedAt || ''}`;

      const chips = [
        r.roomNumber ? `Room: ${r.roomNumber}` : '',
        r.building ? `Building: ${r.building}` : '',
        r.floor !== '' && r.floor !== undefined ? `Floor: ${r.floor}` : '',
        r.capacity ? `Capacity: ${r.capacity}` : '',
        r.facilities && r.facilities.length ? `Facilities: ${r.facilities.join(', ')}` : '',
      ].filter(Boolean);
      metaEl.innerHTML = chips.map((c) => `<span class="read-only">${escapeHtml(c)}</span>`).join('');

      const mapHref = window.CampusMapHelpers?.buildMapHref
        ? window.CampusMapHelpers.buildMapHref({
            building: r.building,
            floor: r.floor,
            room: r.name || r.roomNumber,
            roomId: r.id,
          })
        : 'campus-map.html';
      const bookHref = payload.kind === 'lab' ? 'computer-labs.html' : 'find-classroom.html';
      const bookLabel = payload.kind === 'lab' ? 'Book Lab / Check PCs' : 'Reserve Classroom';
      actionsEl.innerHTML = `
        <a class="button button--primary" href="${bookHref}">${bookLabel}</a>
        <a class="button button--quiet" href="${escapeHtml(mapHref)}">Locate on Campus Map</a>`;

      cardEl.hidden = false;
      scheduleDateEl.textContent = `${payload.weekday || ''} · ${payload.date || ''}`;

      const slots = payload.todaySlots || [];
      const maint = payload.maintenanceWindows || [];
      const cards = [
        ...maint.map((m) => `<article class="classroom-card"><div class="room-heading"><div><h3>Maintenance</h3><p>${escapeHtml(m.reason)}</p></div><span class="status status--busy">${escapeHtml(m.startTime)}–${escapeHtml(m.endTime)}</span></div></article>`),
        ...slots.map((s) => `<article class="classroom-card"><div class="room-heading"><div><h3>${escapeHtml(s.label)}</h3><p>${s.kind === 'class' ? 'Scheduled Class' : 'Confirmed Reservation'}</p></div><span class="room-capacity">${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)}</span></div></article>`),
      ];
      scheduleListEl.innerHTML = cards.join('') || '<div class="empty-state"><strong>No scheduled classes or bookings today</strong>This space has no classes, reservations, or maintenance windows recorded for today.</div>';
      scheduleSection.hidden = false;

      if (checkinPanelEl) {
        const eligible = Array.isArray(payload.myEligibleBookings) ? payload.myEligibleBookings : [];
        if (eligible.length) {
          checkinPanelEl.hidden = false;
          const qrMissingHint = payload.requirePhysicalQrToken && !qrToken
            ? '<p class="message" style="margin:0 0 8px;">Physical QR verification is enabled: scan the QR poster at the room door to check in.</p>'
            : '';
          checkinPanelEl.innerHTML = qrMissingHint + eligible.map((b) => `
            <div class="room-time" style="justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <span><strong>Your reservation (${escapeHtml(b.startTime)}–${escapeHtml(b.endTime)})</strong>${b.computerName ? ` · ${escapeHtml(b.computerName)}` : ''}</span>
              <button type="button" class="button button--primary" data-checkin-id="${escapeHtml(b.id)}" data-checkin-kind="${escapeHtml(b.kind || payload.kind)}">${qrToken ? 'Verify QR & Check In' : 'QR Check In Now'}</button>
            </div>`).join('');
        } else {
          checkinPanelEl.hidden = true;
          checkinPanelEl.innerHTML = '';
        }
      }

      if (issuePanelEl) issuePanelEl.hidden = false;
    } catch (err) {
      titleEl.textContent = 'Room not found';
      subtitleEl.textContent = 'The requested classroom or laboratory could not be loaded.';
      errorEl.textContent = err.message || 'Unable to load room status.';
      errorEl.hidden = false;
    }
  }

  checkinPanelEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-checkin-id]');
    if (!btn) return;
    btn.disabled = true;
    try {
      const res = await fetch('/api/bookings/check-in', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: btn.dataset.checkinKind, bookingId: btn.dataset.checkinId, qrToken }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'Check-in failed.');
      btn.textContent = '✓ Checked In';
      await loadRoomStatus();
    } catch (err) {
      btn.disabled = false;
      errorEl.textContent = err.message || 'Check-in failed.';
      errorEl.hidden = false;
    }
  });

  issueFormEl?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!activePayload?.resource?.id) return;
    const submitBtn = issueFormEl.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    if (issueFeedbackEl) {
      issueFeedbackEl.textContent = '';
      issueFeedbackEl.className = 'message';
    }
    try {
      const values = Object.fromEntries(new FormData(issueFormEl));
      const res = await fetch('/api/issues', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resourceKind: activePayload.kind === 'lab' ? 'lab' : 'classroom',
          resourceId: activePayload.resource.id,
          category: values.category,
          severity: values.severity,
          title: values.title,
          description: values.description,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || (res.status === 401 ? 'Sign in first to submit an issue ticket.' : 'Could not submit issue.'));
      issueFormEl.reset();
      if (issueFeedbackEl) {
        issueFeedbackEl.textContent = body.message || 'Issue ticket submitted.';
        issueFeedbackEl.className = 'message is-success';
      }
    } catch (err) {
      if (issueFeedbackEl) {
        issueFeedbackEl.textContent = err.message || 'Could not submit issue.';
        issueFeedbackEl.className = 'message message--error';
      }
    } finally {
      submitBtn.disabled = false;
    }
  });

  loadRoomStatus();
  window.addEventListener('campusspace:clock-minute', () => {
    if (!document.hidden) loadRoomStatus();
  });
})();
