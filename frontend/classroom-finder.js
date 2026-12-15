(() => {
  const form = document.getElementById('classroom-search');
  const results = document.getElementById('classroom-results');
  const message = document.getElementById('finder-message');
  const summary = document.getElementById('results-summary');
  const myReservationsList = document.getElementById('my-classroom-reservations');
  const myReservationsSummary = document.getElementById('my-reservations-summary');
  const refreshReservationsBtn = document.getElementById('refresh-reservations');
  let lastSearch = null;

  const escapeHtml = (value) => String(value == null ? '' : value)
    .replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.message || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function showMessage(text, isError = false, allowSignIn = false) {
    message.classList.toggle('message--error', isError);
    message.innerHTML = `${escapeHtml(text)}${allowSignIn ? ' <a href="login-student.html?next=find-classroom.html">Sign in to continue</a>.' : ''}`;
  }

  function localDateKey(date) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }

  function populateOptions(select, values, placeholder) {
    select.innerHTML = `<option value="">${placeholder}</option>${values.map((value) =>
      `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`
    ).join('')}`;
  }

  async function loadOptions() {
    try {
      const options = await requestJson('/api/student/classrooms/options');
      populateOptions(form.elements.building, options.buildings || [], 'All buildings');
      populateOptions(form.elements.floor, options.floors || [], 'All floors');
    } catch (error) {
      showMessage(error.message || 'Could not load classroom filters.', true, error.status === 401 || error.status === 403);
    }
  }

  async function renderClassrooms(classrooms) {
    summary.textContent = `${classrooms.length} available classroom${classrooms.length === 1 ? '' : 's'} for your selected time.`;
    if (!classrooms.length) {
      let waitlistOptions = '';
      try {
        const allRooms = await requestJson('/api/student/free-classrooms');
        const filtered = (Array.isArray(allRooms) ? allRooms : []).filter((r) =>
          (!lastSearch?.building || r.building === lastSearch.building)
        );
        if (filtered.length) {
          waitlistOptions = `<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;justify-content:center;align-items:center;">
            <select id="waitlist-room-select" class="input" style="max-width:260px;" aria-label="Room for waitlist">
              ${filtered.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name || r.roomNumber)} (${escapeHtml(r.building)})</option>`).join('')}
            </select>
            <button type="button" class="button button--primary" id="join-room-waitlist-btn">Join Waitlist for Slot</button>
          </div>`;
        }
      } catch (_) {}
      results.innerHTML = `<div class="empty-state"><strong>No classrooms available</strong>Try another time, building, floor, or seating capacity.${waitlistOptions}</div>`;
      return;
    }
    results.innerHTML = classrooms.map((room) => {
      const facilities = (room.facilities || []).map(escapeHtml).join(' · ') || 'No facilities listed';
      const floor = room.floor === null || room.floor === undefined ? 'Floor not listed' : `Floor ${escapeHtml(room.floor)}`;
      const mapHref = window.CampusMapHelpers?.buildMapHref
        ? window.CampusMapHelpers.buildMapHref({ from: 'student', building: room.building, floor: room.floor, room: room.roomNumber, roomId: room.id })
        : 'campus-map.html?from=student';
      return `<article class="classroom-card">
        <div class="room-heading">
          <div><h3>${escapeHtml(room.roomNumber)}</h3><p>${escapeHtml(room.building)} · ${floor}</p></div>
          <span class="room-capacity">${escapeHtml(room.seatingCapacity)} seats</span>
        </div>
        <p class="room-meta">${escapeHtml(room.roomType)}</p>
        <div class="room-time"><span aria-hidden="true">◷</span><strong>Available ${escapeHtml(room.availableTimeSlot.startTime)}–${escapeHtml(room.availableTimeSlot.endTime)}</strong></div>
        <p class="room-facilities"><strong>Facilities:</strong> ${facilities}</p>
        <div class="room-actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button class="button button--quiet" type="button" data-reserve="${escapeHtml(room.id)}">Reserve this room</button>
          <a class="text-button" href="room.html?id=${encodeURIComponent(room.id)}">Live status</a>
          <a class="text-button" href="${escapeHtml(mapHref)}">Map</a>
        </div>
      </article>`;
    }).join('');
  }

  async function loadMyReservations() {
    if (!myReservationsList) return;
    try {
      const data = await requestJson('/api/student/classroom-reservations');
      const items = data.reservations || [];
      if (myReservationsSummary) {
        myReservationsSummary.textContent = items.length
          ? `${items.length} reservation${items.length === 1 ? '' : 's'} on your account.`
          : 'You have no classroom reservations yet.';
      }
      myReservationsList.innerHTML = items.map((item) => {
        const status = String(item.status || 'confirmed').toLowerCase();
        const canCancel = status === 'confirmed' && item.active !== false;
        const mapHref = window.CampusMapHelpers?.buildMapHref
          ? window.CampusMapHelpers.buildMapHref({ from: 'student', building: item.building, floor: item.floor, room: item.roomName || item.roomNumber, roomId: item.classroomId })
          : 'campus-map.html?from=student';
        return `<article class="classroom-card">
          <div class="room-heading">
            <div><h3>${escapeHtml(item.roomName || item.roomNumber || 'Classroom')}</h3><p>${escapeHtml([item.building, item.floor !== '' && item.floor !== undefined ? `Floor ${item.floor}` : ''].filter(Boolean).join(' · ') || 'Campus building')}</p></div>
            <span class="room-capacity">${escapeHtml(item.status || 'confirmed')}${item.checkedInAt ? ' · Checked In' : ''}</span>
          </div>
          <div class="room-time"><span aria-hidden="true">◷</span><strong>${escapeHtml(item.date)} · ${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}</strong></div>
          <div class="room-actions" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            ${canCancel && !item.checkedInAt ? `<button class="button button--primary" type="button" data-checkin-room="${escapeHtml(item.id)}">Check In</button>` : ''}
            ${canCancel ? `<button class="text-button" type="button" data-share-booking="${escapeHtml(item.classroomId || '')}" data-share-date="${escapeHtml(item.date || '')}" data-share-start="${escapeHtml(item.startTime || '')}" data-share-end="${escapeHtml(item.endTime || '')}" data-share-building="${escapeHtml(item.building || '')}" data-share-room="${escapeHtml(item.roomName || item.roomNumber || 'Classroom')}">Share Booking</button>` : ''}
            ${canCancel ? `<button class="button button--quiet" type="button" data-cancel-reservation="${escapeHtml(item.id)}">Cancel reservation</button>` : ''}
            ${status !== 'cancelled' && status !== 'released' ? `<button class="text-button" type="button" data-ics-reservation="${escapeHtml(item.id)}" data-ics-title="${escapeHtml(item.roomName || item.roomNumber || 'Classroom')}" data-ics-location="${escapeHtml([item.building, item.roomName || item.roomNumber].filter(Boolean).join(' · '))}" data-ics-date="${escapeHtml(item.date)}" data-ics-start="${escapeHtml(item.startTime)}" data-ics-end="${escapeHtml(item.endTime)}">Export .ics</button>` : ''}
            <a class="text-button" href="${escapeHtml(mapHref)}">Locate on map</a>
          </div>
        </article>`;
      }).join('') || '<div class="empty-state"><strong>No reservations yet</strong>Search above to reserve an available classroom.</div>';
    } catch (error) {
      if (myReservationsSummary && (error.status === 401 || error.status === 403)) {
        myReservationsSummary.textContent = 'Sign in with a student account to view or manage your reservations.';
      }
    }
  }

  async function searchClassrooms(criteria, updateMessage = true) {
    const response = await requestJson('/api/student/classrooms/search', {
      method: 'POST',
      body: JSON.stringify(criteria),
    });
    lastSearch = criteria;
    await renderClassrooms(response.classrooms || []);
    if (updateMessage) showMessage('Availability checked. No room was reserved.');
  }

  form.elements.date.min = localDateKey(new Date());
  form.elements.date.value = localDateKey(new Date());
  loadOptions();
  loadMyReservations();
  if (refreshReservationsBtn) refreshReservationsBtn.addEventListener('click', loadMyReservations);

  if (myReservationsList) {
    myReservationsList.addEventListener('click', async (event) => {
      const icsBtn = event.target.closest('[data-ics-reservation]');
      if (icsBtn) {
        window.CampusCalendar?.downloadEvent({
          uid: `room-${icsBtn.dataset.icsReservation}@campusspace`,
          title: `Classroom Reservation: ${icsBtn.dataset.icsTitle || 'Room'}`,
          location: icsBtn.dataset.icsLocation || '',
          date: icsBtn.dataset.icsDate || '',
          startTime: icsBtn.dataset.icsStart || '',
          endTime: icsBtn.dataset.icsEnd || '',
        }, `classroom-${icsBtn.dataset.icsDate || 'slot'}.ics`);
        return;
      }
      const checkinBtn = event.target.closest('[data-checkin-room]');
      if (checkinBtn) {
        checkinBtn.disabled = true;
        try {
          const res = await requestJson('/api/bookings/check-in', {
            method: 'POST',
            body: JSON.stringify({ kind: 'classroom', bookingId: checkinBtn.dataset.checkinRoom }),
          });
          showMessage(res.message || 'Checked in to your classroom reservation.');
          await loadMyReservations();
        } catch (error) {
          showMessage(error.message || 'Could not check in yet.', true);
          checkinBtn.disabled = false;
        }
        return;
      }
      const cancelBtn = event.target.closest('[data-cancel-reservation]');
      if (!cancelBtn) return;
      if (!window.confirm('Cancel this classroom reservation?')) return;
      cancelBtn.disabled = true;
      try {
        await requestJson(`/api/student/classroom-reservations/${encodeURIComponent(cancelBtn.dataset.cancelReservation)}`, {
          method: 'DELETE',
        });
        showMessage('Classroom reservation cancelled.');
        await loadMyReservations();
        if (lastSearch) await searchClassrooms(lastSearch, false);
      } catch (error) {
        showMessage(error.message || 'Could not cancel reservation.', true);
        cancelBtn.disabled = false;
      }
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const criteria = Object.fromEntries(new FormData(form));
    criteria.minCapacity = Number(criteria.minCapacity);
    button.disabled = true;
    results.innerHTML = '';
    summary.textContent = 'Checking classroom schedules and reservations…';
    showMessage('');
    try {
      await searchClassrooms(criteria);
    } catch (error) {
      summary.textContent = 'Search could not be completed.';
      showMessage(error.message || 'Could not search classrooms.', true, error.status === 401 || error.status === 403);
    } finally {
      button.disabled = false;
    }
  });

  results.addEventListener('click', async (event) => {
    const waitlistBtn = event.target.closest('#join-room-waitlist-btn');
    if (waitlistBtn && lastSearch) {
      const sel = document.getElementById('waitlist-room-select');
      if (!sel?.value) return;
      waitlistBtn.disabled = true;
      try {
        const res = await requestJson('/api/student/waitlist', {
          method: 'POST',
          body: JSON.stringify({
            resourceKind: 'classroom',
            resourceId: sel.value,
            date: lastSearch.date,
            startTime: lastSearch.startTime,
            endTime: lastSearch.endTime,
          }),
        });
        showMessage(res.message || 'Added to classroom waitlist.');
      } catch (error) {
        showMessage(error.message || 'Could not join waitlist.', true);
      } finally {
        waitlistBtn.disabled = false;
      }
      return;
    }
    const button = event.target.closest('[data-reserve]');
    if (!button || !lastSearch) return;
    if (!window.confirm('Reserve this classroom for the selected time?')) return;
    button.disabled = true;
    try {
      await requestJson('/api/student/classroom-reservations', {
        method: 'POST',
        body: JSON.stringify({ ...lastSearch, classroomId: button.dataset.reserve }),
      });
      showMessage('Reservation confirmed. The room has been removed from the available results.');
      await Promise.all([searchClassrooms(lastSearch, false), loadMyReservations()]);
    } catch (error) {
      showMessage(error.message || 'Could not reserve this classroom.', true, error.status === 401 || error.status === 403);
      if (error.status === 409) {
        try {
          await searchClassrooms(lastSearch, false);
        } catch (refreshError) {
          console.error('Could not refresh classroom availability after a reservation conflict:', refreshError);
        }
      }
    }
  });
})();