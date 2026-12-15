// frontend/smart-ask.js — Shared Natural-Language Smart Ask UI helper for Student & Faculty Portals

(() => {
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || `Request failed (${response.status})`);
    }
    return result;
  }

  function renderSmartAskPanel(resultsEl, payload, options = {}) {
    if (!resultsEl) return;
    const {
      portal = 'student',
      onSelectTeacher = null,
      onNavigate = null,
      onBooked = null,
      showToast = null,
    } = options;

    const p = payload.parsed || {};
    const chips = [
      p.date ? `Date: ${p.date}` : '',
      p.startTime && p.endTime ? `Window: ${p.startTime}–${p.endTime}` : '',
      p.building ? `Building: ${p.building}` : '',
      p.minCapacity > 1 ? `Seats: ${p.minCapacity}+` : '',
      p.facilities?.length ? `Filter: ${p.facilities.join(', ')}` : '',
    ].filter(Boolean).map((c) => `<span class="smart-ask-chip">${escapeHtml(c)}</span>`).join('');

    const cardsHtml = (payload.recommendations || []).map((rec, index) => {
      let actionHtml = '';
      const mapHref = window.CampusMapHelpers?.buildMapHref
        ? window.CampusMapHelpers.buildMapHref({ from: portal, building: rec.building || p.building || '', floor: rec.floor ?? '', room: rec.title || '', roomId: rec.labId || rec.id || '' })
        : `campus-map.html?building=${encodeURIComponent(rec.building || p.building || '')}&room=${encodeURIComponent(rec.title || '')}&roomId=${encodeURIComponent(rec.labId || rec.id || '')}`;
      const mapBtn = rec.kind !== 'teacher' && (rec.id || rec.labId || rec.building)
        ? `<a class="text-button" href="${escapeHtml(mapHref)}">📍 Show on Map</a>` : '';
      if (rec.kind === 'teacher') {
        actionHtml = `<button type="button" class="button button--primary" data-smart-teacher="${escapeHtml(rec.teacherId)}">View Profile &amp; Slots</button>`;
      } else if (portal === 'student' && rec.canInstantBookClassroom) {
        actionHtml = `<button type="button" class="button button--primary" data-smart-book-room="${index}">Book Now</button>
          <a class="text-button" href="room.html?id=${encodeURIComponent(rec.id)}">Live status</a>${mapBtn}`;
      } else if (portal === 'student' && rec.canInstantBookLpc && rec.labId && rec.computerId) {
        actionHtml = `<button type="button" class="button button--primary" data-smart-book-pc="${index}">Book Now</button>
          <a class="text-button" href="room.html?id=${encodeURIComponent(rec.labId)}">Lab status</a>${mapBtn}`;
      } else if (rec.id) {
        actionHtml = `<a class="button button--quiet" href="room.html?id=${encodeURIComponent(rec.labId || rec.id)}">Inspect Space →</a>${mapBtn}`;
      }

      return `<article class="smart-ask-card">
        <div class="smart-ask-card-top">
          <div>
            <strong>${escapeHtml(rec.title)}</strong>
            <small>${escapeHtml(rec.subtitle || '')}</small>
          </div>
          <span class="status">${escapeHtml(rec.status || 'Ready')}</span>
        </div>
        <p class="smart-ask-detail">${escapeHtml(rec.detail || '')}</p>
        <div class="smart-ask-actions">${actionHtml}</div>
      </article>`;
    }).join('');

    const quick = payload.quickAction;
    const quickBtn = quick
      ? (quick.view && onNavigate
        ? `<button type="button" class="text-button" data-smart-nav="${escapeHtml(quick.view)}">${escapeHtml(quick.label)} →</button>`
        : quick.href
          ? `<a class="text-button" href="${escapeHtml(quick.href)}">${escapeHtml(quick.label)} →</a>`
          : '')
      : '';

    resultsEl.hidden = false;
    resultsEl.innerHTML = `
      <div class="smart-ask-results-head">
        <div>
          <strong>${escapeHtml(payload.summary || 'Smart search results')}</strong>
          ${chips ? `<div class="smart-ask-chips">${chips}</div>` : ''}
        </div>
        <div style="display:flex;gap:10px;align-items:center;">
          ${quickBtn}
          <button type="button" class="text-button" data-smart-dismiss>Close</button>
        </div>
      </div>
      ${cardsHtml ? `<div class="smart-ask-grid">${cardsHtml}</div>` : ''}`;

    if (resultsEl._smartBound) {
      resultsEl.removeEventListener('click', resultsEl._smartBound);
    }
    resultsEl._smartBound = async (event) => {
      if (event.target.closest('[data-smart-dismiss]')) {
        resultsEl.hidden = true;
        resultsEl.innerHTML = '';
        return;
      }
      const navBtn = event.target.closest('[data-smart-nav]');
      if (navBtn && typeof onNavigate === 'function') {
        onNavigate(navBtn.dataset.smartNav);
        return;
      }
      const teacherBtn = event.target.closest('[data-smart-teacher]');
      if (teacherBtn && typeof onSelectTeacher === 'function') {
        onSelectTeacher(teacherBtn.dataset.smartTeacher);
        return;
      }
      const bookRoomBtn = event.target.closest('[data-smart-book-room]');
      if (bookRoomBtn) {
        const rec = payload.recommendations[Number(bookRoomBtn.dataset.smartBookRoom)];
        if (!rec || !window.confirm(`Reserve ${rec.title} on ${rec.date} (${rec.startTime}–${rec.endTime})?`)) return;
        bookRoomBtn.disabled = true;
        try {
          const created = await requestJson('/api/student/classroom-reservations', {
            method: 'POST',
            body: JSON.stringify({
              classroomId: rec.id,
              date: rec.date,
              startTime: rec.startTime,
              endTime: rec.endTime,
              minCapacity: 1,
            }),
          });
          if (showToast) showToast(`Reserved ${rec.title}!`);
          bookRoomBtn.textContent = '✓ Reserved';
          if (typeof onBooked === 'function') onBooked({ kind: 'classroom', record: created });
        } catch (err) {
          if (showToast) showToast(err.message || 'Could not reserve room.');
          bookRoomBtn.disabled = false;
        }
        return;
      }

      const bookPcBtn = event.target.closest('[data-smart-book-pc]');
      if (bookPcBtn) {
        const rec = payload.recommendations[Number(bookPcBtn.dataset.smartBookPc)];
        if (!rec || !window.confirm(`Reserve ${rec.title} on ${rec.date} (${rec.startTime}–${rec.endTime})?`)) return;
        bookPcBtn.disabled = true;
        try {
          const created = await requestJson('/api/student/computer-lab-bookings', {
            method: 'POST',
            body: JSON.stringify({
              labId: rec.labId,
              computerId: rec.computerId,
              date: rec.date,
              startTime: rec.startTime,
              endTime: rec.endTime,
            }),
          });
          if (showToast) showToast(`Booked ${rec.title}!`);
          bookPcBtn.textContent = '✓ Booked';
          if (typeof onBooked === 'function') onBooked({ kind: 'lab', record: created.booking });
        } catch (err) {
          if (showToast) showToast(err.message || 'Could not book workstation.');
          bookPcBtn.disabled = false;
        }
      }
    };
    resultsEl.addEventListener('click', resultsEl._smartBound);
  }

  async function runSmartAsk(query, resultsEl, options = {}) {
    const clean = String(query || '').trim();
    if (!clean) return;
    if (resultsEl) {
      resultsEl.hidden = false;
      resultsEl.innerHTML = '<p class="muted" style="margin:0;">Searching schedules, rooms, labs, and faculty…</p>';
    }
    try {
      const payload = await requestJson('/api/smart-ask', {
        method: 'POST',
        body: JSON.stringify({ query: clean }),
      });
      renderSmartAskPanel(resultsEl, payload, options);
    } catch (err) {
      if (resultsEl) {
        resultsEl.innerHTML = `<p class="message--error" style="margin:0;">${escapeHtml(err.message || 'Smart Ask failed.')}</p>`;
      }
    }
  }

  window.CampusSmartAsk = {
    run: runSmartAsk,
    render: renderSmartAskPanel,
  };
})();
