(() => {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id') || params.get('classroomId') || params.get('labId') || '';
  const urlQrToken = params.get('qrToken') || '';
  const sharedBooking = {
    date: params.get('date') || '',
    start: params.get('start') || '',
    end: params.get('end') || '',
    building: params.get('building') || '',
    room: params.get('room') || '',
    pc: params.get('pc') || '',
  };
  const hasSharedBooking = Boolean(sharedBooking.date || sharedBooking.start || sharedBooking.building || sharedBooking.room);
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
  let countdownTimer = null;

  function formatCountdown(expiresAtIso) {
    if (!expiresAtIso) return '--:--';
    const diffMs = Date.parse(expiresAtIso) - Date.now();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return '00:00';
    const totalSeconds = Math.floor(diffMs / 1000);
    const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
    const ss = String(totalSeconds % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function startCountdownTick() {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      document.querySelectorAll('[data-noshow-expires]').forEach((el) => {
        const label = formatCountdown(el.dataset.noshowExpires);
        el.textContent = `Expires in ${label}`;
        if (label === '00:00') loadRoomStatus();
      });
    }, 1000);
  }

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
        <a class="button button--quiet" href="${escapeHtml(mapHref)}">Locate on Campus Map</a>
        <button type="button" class="button button--quiet" data-share-booking="${escapeHtml(r.id)}" data-share-date="${escapeHtml(payload.date || '')}" data-share-building="${escapeHtml(r.building || '')}" data-share-room="${escapeHtml(r.name || r.roomNumber || 'Room')}">Share Booking</button>
        ${hasSharedBooking ? `<span class="read-only" role="status">Shared booking: ${escapeHtml([sharedBooking.room, sharedBooking.building, sharedBooking.date, sharedBooking.start && sharedBooking.end ? `${sharedBooking.start}–${sharedBooking.end}` : '', sharedBooking.pc].filter(Boolean).join(' · '))}</span>` : ''}`;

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
        const activeMine = Array.isArray(payload.myActiveBookings) ? payload.myActiveBookings : [];
        const eligibleHtml = eligible.map((b) => `
            <div class="room-time" style="justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <span><strong>Your reservation (${escapeHtml(b.startTime)}–${escapeHtml(b.endTime)})</strong>${b.computerName ? ` · ${escapeHtml(b.computerName)}` : ''} ${b.noShowExpiresAt ? `<span class="room-capacity" data-noshow-expires="${escapeHtml(b.noShowExpiresAt)}">Expires in ${escapeHtml(formatCountdown(b.noShowExpiresAt))}</span>` : ''}</span>
              <span style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="button button--primary" data-checkin-id="${escapeHtml(b.id)}" data-checkin-kind="${escapeHtml(b.kind || payload.kind)}">${qrToken ? 'Verify QR &amp; Check In' : '1-Tap Check-In'}</button>
                <button type="button" class="button button--quiet" data-release-id="${escapeHtml(b.id)}" data-release-kind="${escapeHtml(b.kind || payload.kind)}">Release Early</button>
              </span>
            </div>`).join('');
        const activeHtml = activeMine.map((b) => `
            <div class="room-time" style="justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <span><strong>Checked in (${escapeHtml(b.startTime)}–${escapeHtml(b.endTime)})</strong>${b.computerName ? ` · ${escapeHtml(b.computerName)}` : ''}${b.extensionCount ? ` · Extended ×${escapeHtml(b.extensionCount)}` : ''}</span>
              <span style="display:flex;gap:8px;flex-wrap:wrap;">
                ${b.canExtend === false ? '' : `<button type="button" class="button button--quiet" data-extend-id="${escapeHtml(b.id)}" data-extend-kind="${escapeHtml(b.kind || payload.kind)}">Extend +30 min</button>`}
                <button type="button" class="button button--quiet" data-release-id="${escapeHtml(b.id)}" data-release-kind="${escapeHtml(b.kind || payload.kind)}">Release Early</button>
              </span>
            </div>`).join('');
        if (eligible.length || activeMine.length) {
          checkinPanelEl.hidden = false;
          const qrMissingHint = payload.requirePhysicalQrToken && !qrToken
            ? '<p class="message" style="margin:0 0 8px;">Physical QR verification is enabled: scan the QR poster at the room door to check in.</p>'
            : '';
          checkinPanelEl.innerHTML = qrMissingHint + eligibleHtml + activeHtml;
          startCountdownTick();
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
    const releaseBtn = event.target.closest('[data-release-id]');
    if (releaseBtn) {
      if (!window.confirm('Release this room early? It will immediately appear as free in Classroom Finder.')) return;
      releaseBtn.disabled = true;
      try {
        const res = await fetch(`/api/bookings/${encodeURIComponent(releaseBtn.dataset.releaseId)}/release`, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: releaseBtn.dataset.releaseKind }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.message || 'Could not release booking.');
        await loadRoomStatus();
      } catch (err) {
        releaseBtn.disabled = false;
        errorEl.textContent = err.message || 'Release failed.';
        errorEl.hidden = false;
      }
      return;
    }
    const extendBtn = event.target.closest('[data-extend-id]');
    if (extendBtn) {
      extendBtn.disabled = true;
      try {
        const res = await fetch(`/api/bookings/${encodeURIComponent(extendBtn.dataset.extendId)}/extend`, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: extendBtn.dataset.extendKind, minutes: 30 }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.message || 'Could not extend booking.');
        extendBtn.textContent = '✓ Extended';
        await loadRoomStatus();
      } catch (err) {
        extendBtn.disabled = false;
        errorEl.textContent = err.message || 'Extend failed.';
        errorEl.hidden = false;
      }
      return;
    }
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
