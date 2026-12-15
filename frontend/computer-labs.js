document.addEventListener('DOMContentLoaded', () => {
  const message = document.getElementById('page-message');
  const labList = document.getElementById('lab-list');
  const requestList = document.getElementById('request-list');
  const availabilityForm = document.getElementById('availability-form');
  const hpcForm = document.getElementById('hpc-request-form');
  const hpcPanel = document.getElementById('hpc-request-panel');
  const hpcLabSelect = document.getElementById('hpc-lab-select');
  const today = new Date();
  const localDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  let labs = [];
  let selectedCategory = 'LPC';
  let hasAvailability = false;
  let myWaitlist = [];

  availabilityForm.elements.date.min = localDate;
  availabilityForm.elements.date.value = localDate;
  hpcForm.elements.date.min = localDate;
  hpcForm.elements.date.value = localDate;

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

  function showMessage(text, success = false) {
    message.textContent = text;
    message.classList.toggle('is-success', success);
  }

  function slotValues() {
    return {
      date: availabilityForm.elements.date.value,
      startTime: availabilityForm.elements.startTime.value,
      endTime: availabilityForm.elements.endTime.value,
    };
  }

  function renderLabs() {
    const visibleLabs = labs.filter((lab) => lab.category === selectedCategory);
    labList.innerHTML = visibleLabs.map((lab) => {
      const computers = lab.computers || [];
      const computerMarkup = selectedCategory === 'LPC'
        ? `<div class="seat-map" role="group" aria-label="LPC workstation seat map">${computers.length ? computers.map((computer) => {
          const broken = computer.availability === 'broken' || Boolean(computer.blockedByIssue);
          const availability = broken ? 'broken' : hasAvailability ? computer.availability : 'unknown';
          const available = availability === 'available';
          const inMaintenance = availability === 'maintenance';
          const stateLabel = broken ? 'Broken' : inMaintenance ? 'Maintenance' : availability === 'occupied' ? 'Occupied' : available ? 'Available' : 'Check a time';
          const seatClass = broken ? 'is-broken' : inMaintenance ? 'is-maintenance' : availability === 'occupied' ? 'is-occupied' : available ? 'is-available' : 'is-unknown';
          const onWaitlist = myWaitlist.find((w) => w.resourceId === lab.id && w.status === 'waiting' && (!hasAvailability || (w.date === slotValues().date && w.startTime === slotValues().startTime)));
          const title = broken && computer.blockedByIssue ? ` title="${escapeHtml(computer.blockedByIssue.title)}"` : '';
          return `<div class="seat ${seatClass}"${title}>
            <strong>${escapeHtml(computer.name || 'PC')}</strong>
            <small>${escapeHtml(stateLabel)}${computer.blockedByIssue ? ` · ${escapeHtml(computer.blockedByIssue.title || 'issue')}` : ''}</small>
            ${available ? `<button class="button button--primary" type="button" data-book-lab="${escapeHtml(lab.id)}" data-computer="${escapeHtml(computer.id)}">Reserve</button>` : ''}
            ${hasAvailability && availability === 'occupied' && !onWaitlist ? `<button class="button button--quiet" type="button" data-waitlist-lab="${escapeHtml(lab.id)}">Join Waitlist</button>` : ''}
            ${onWaitlist ? `<button class="button button--quiet" type="button" data-waitlist-leave="${escapeHtml(onWaitlist.id)}">✓ On Waitlist — Leave</button>` : ''}
            ${!broken ? `<button class="seat-report" type="button" data-report-pc="${escapeHtml(computer.id)}" data-report-lab="${escapeHtml(lab.id)}" data-report-name="${escapeHtml(computer.name || 'PC')}">Report broken</button>` : ''}
          </div>`;
        }).join('') : '<p class="empty-state">No active PCs are listed. Contact the Lab Head/Admin.</p>'}</div>
        <div class="seat-legend"><span>🟩 Available</span><span>🟥 Occupied</span><span>⬜ Maintenance</span><span>🚫 Broken (auto-blocked)</span></div>`
        : `<p class="muted">Submit a booking request with your student details and purpose. No PC is held until the request is approved.</p>`;
      return `<article class="lab-card">
        <div class="section-title-row"><h3>${escapeHtml(lab.name || 'Computer laboratory')}</h3><span class="lab-badge">${escapeHtml(lab.category)}</span></div>
        <p class="lab-meta">${escapeHtml([lab.building, lab.floor !== '' && lab.floor !== undefined ? `Floor ${lab.floor}` : '', lab.room].filter(Boolean).join(' · ') || 'Location not listed')}</p>
        ${lab.description ? `<p class="muted">${escapeHtml(lab.description)}</p>` : ''}
        <p style="margin:6px 0 10px;display:flex;gap:10px;flex-wrap:wrap;">
          <a class="text-button" href="room.html?id=${encodeURIComponent(lab.id)}">Live status</a>
          <a class="text-button" href="campus-map.html?from=student&building=${encodeURIComponent(lab.building || '')}&floor=${encodeURIComponent(lab.floor ?? '')}&room=${encodeURIComponent(lab.name || '')}&roomId=${encodeURIComponent(lab.id)}">Locate on map</a>
        </p>
        ${computerMarkup}
        ${selectedCategory === 'HPC' ? `<button class="button button--quiet" type="button" data-request-lab="${escapeHtml(lab.id)}">Request this HPC lab</button>` : ''}
      </article>`;
    }).join('') || '<div class="empty-state">No active laboratories in this category.</div>';
    hpcPanel.hidden = selectedCategory !== 'HPC' || !labs.some((lab) => lab.category === 'HPC');
    hpcLabSelect.innerHTML = labs.filter((lab) => lab.category === 'HPC')
      .map((lab) => `<option value="${escapeHtml(lab.id)}">${escapeHtml(lab.name || 'Computer laboratory')}</option>`).join('');
  }

  async function loadLabs(query = '') {
    const result = await requestJson(`/api/student/computer-labs${query}`);
    labs = result.labs || [];
    if (result.profile) {
      const studentId = hpcForm.elements.studentId;
      const name = hpcForm.elements.name;
      studentId.value = result.profile.studentId || '';
      name.value = result.profile.name || '';
      studentId.readOnly = Boolean(studentId.value);
      name.readOnly = Boolean(name.value);
    }
    renderLabs();
  }

  async function loadWaitlist() {
    const waitlistList = document.getElementById('waitlist-list');
    try {
      const result = await requestJson('/api/student/waitlist');
      myWaitlist = result.waitlist || [];
    } catch (_) {
      myWaitlist = [];
    }
    if (waitlistList) {
      waitlistList.innerHTML = myWaitlist.length ? myWaitlist.map((w) => {
        const notified = w.status === 'notified';
        return `<article class="request-row"><div class="request-copy">
          <strong>${escapeHtml(w.resourceName || 'Lab')} · ${escapeHtml(w.date)} ${escapeHtml(w.startTime)}–${escapeHtml(w.endTime)}</strong>
          <small>${notified ? `Priority hold — claim before ${escapeHtml(w.holdExpiresAt || '')}` : 'Waiting for a slot to free up'}</small>
        </div><div style="display:flex;gap:8px;">
          ${notified ? `<button type="button" class="button button--primary" data-waitlist-claim="${escapeHtml(w.id)}">Claim slot now</button>` : ''}
          <button type="button" class="button button--quiet" data-waitlist-leave="${escapeHtml(w.id)}">Leave waitlist</button>
        </div></article>`;
      }).join('') : '<div class="empty-state">You are not on any waitlist. Join one from a seat above when a lab is full.</div>';
    }
    renderLabs();
  }

  async function loadRequests() {
    const result = await requestJson('/api/student/computer-lab-requests');
    const requests = result.requests || [];
    requestList.innerHTML = requests.map((item) => {
      const status = String(item.status || 'pending').toLowerCase();
      const label = status.charAt(0).toUpperCase() + status.slice(1);
      const statusClass = status === 'rejected' || status === 'cancelled' ? 'state--rejected' : status === 'pending' ? 'state--pending' : '';
      const canCancel = ['pending', 'confirmed', 'approved'].includes(status) && item.active !== false;
      return `<article class="request-row"><div class="request-copy">
        <strong>${escapeHtml(item.labName || 'Computer laboratory')} · ${escapeHtml(item.category || 'Lab')}</strong>
        <small>${escapeHtml(item.date)} · ${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}${item.computerName ? ` · ${escapeHtml(item.computerName)}` : ''}</small>
        ${item.purpose ? `<p>${escapeHtml(item.purpose)}</p>` : ''}
      </div><div style="display:flex;gap:8px;align-items:center;"><span class="state ${statusClass}">${escapeHtml(label)}</span>${status !== 'cancelled' && status !== 'rejected' ? `<button type="button" class="text-button" data-share-booking="${escapeHtml(item.labId || '')}" data-share-date="${escapeHtml(item.date || '')}" data-share-start="${escapeHtml(item.startTime || '')}" data-share-end="${escapeHtml(item.endTime || '')}" data-share-room="${escapeHtml(item.labName || 'Computer Lab')}" data-share-pc="${escapeHtml(item.computerName || '')}">Share Booking</button><button type="button" class="text-button" data-ics-lab-booking="${escapeHtml(item.id)}" data-ics-title="${escapeHtml(item.labName || 'Computer Lab')}" data-ics-location="${escapeHtml([item.labName, item.computerName].filter(Boolean).join(' · '))}" data-ics-date="${escapeHtml(item.date)}" data-ics-start="${escapeHtml(item.startTime)}" data-ics-end="${escapeHtml(item.endTime)}">.ics</button>` : ''}${canCancel ? `<button type="button" class="button button--quiet" data-cancel-booking="${escapeHtml(item.id)}">Cancel</button>` : ''}</div></article>`;
    }).join('') || '<div class="empty-state">You have no bookings or requests yet.</div>';
  }

  document.querySelectorAll('[data-category]').forEach((button) => {
    button.addEventListener('click', () => {
      selectedCategory = button.dataset.category;
      document.querySelectorAll('[data-category]').forEach((item) => item.classList.toggle('is-active', item === button));
      renderLabs();
    });
  });

  availabilityForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!availabilityForm.reportValidity()) return;
    const query = new URLSearchParams(slotValues()).toString();
    try {
      await loadLabs(`?${query}`);
      hasAvailability = true;
      showMessage('Availability updated for the selected time.', true);
      renderLabs();
    } catch (error) {
      showMessage(error.message || 'Could not check availability.');
    }
  });

  availabilityForm.addEventListener('input', () => {
    if (!hasAvailability) return;
    hasAvailability = false;
    renderLabs();
    showMessage('Check availability again after changing the selected time.');
  });

  labList.addEventListener('click', async (event) => {
    const reserveButton = event.target.closest('[data-book-lab]');
    const waitlistBtn = event.target.closest('[data-waitlist-lab]');
    if (waitlistBtn) {
      const slot = slotValues();
      if (!slot.date || !slot.startTime || !slot.endTime) {
        showMessage('Choose date and time above first.');
        return;
      }
      waitlistBtn.disabled = true;
      try {
        const res = await requestJson('/api/student/waitlist', {
          method: 'POST',
          body: JSON.stringify({
            resourceKind: 'lab',
            resourceId: waitlistBtn.dataset.waitlistLab,
            ...slot,
          }),
        });
        showMessage(res.message || 'Added to lab waitlist.', true);
        await loadWaitlist();
      } catch (err) {
        showMessage(err.message || 'Could not join waitlist.');
        waitlistBtn.disabled = false;
      }
      return;
    }
    const leaveBtn = event.target.closest('[data-waitlist-leave]');
    if (leaveBtn) {
      leaveBtn.disabled = true;
      try {
        await requestJson(`/api/student/waitlist/${encodeURIComponent(leaveBtn.dataset.waitlistLeave)}`, { method: 'DELETE' });
        showMessage('Left the waitlist.', true);
        await loadWaitlist();
      } catch (err) {
        showMessage(err.message || 'Could not leave waitlist.');
        leaveBtn.disabled = false;
      }
      return;
    }
    const reportBtn = event.target.closest('[data-report-pc]');
    if (reportBtn) {
      const title = window.prompt(`Report a problem with ${reportBtn.dataset.reportName || 'this PC'} — briefly describe the fault:`);
      if (!title || !title.trim()) return;
      reportBtn.disabled = true;
      try {
        await requestJson('/api/issues', {
          method: 'POST',
          body: JSON.stringify({
            resourceKind: 'computer',
            resourceId: reportBtn.dataset.reportLab,
            computerId: reportBtn.dataset.reportPc,
            category: 'equipment',
            severity: 'medium',
            title: title.trim().slice(0, 140),
            description: `${reportBtn.dataset.reportName || 'Workstation'} reported faulty by a student from the LPC seat map.`,
          }),
        });
        showMessage('Issue reported — this PC is now auto-blocked for other students.', true);
        await loadLabs();
      } catch (err) {
        showMessage(err.message || 'Could not report this PC.');
        reportBtn.disabled = false;
      }
      return;
    }
    const requestButton = event.target.closest('[data-request-lab]');
    if (reserveButton) {
      if (!availabilityForm.reportValidity()) return;
      reserveButton.disabled = true;
      try {
        await requestJson('/api/student/computer-lab-bookings', {
          method: 'POST',
          body: JSON.stringify({ ...slotValues(), labId: reserveButton.dataset.bookLab, computerId: reserveButton.dataset.computer }),
        });
      } catch (error) {
        showMessage(error.message || 'Could not reserve this computer.');
        reserveButton.disabled = false;
        return;
      }
      showMessage('Your LPC computer is reserved.', true);
      try {
        const query = new URLSearchParams(slotValues()).toString();
        await Promise.all([loadLabs(`?${query}`), loadRequests()]);
        hasAvailability = true;
        renderLabs();
      } catch (error) {
        showMessage(`Your computer is reserved, but the latest availability could not be loaded: ${error.message}`);
      }
    }
    if (requestButton) {
      hpcLabSelect.value = requestButton.dataset.requestLab;
      hpcPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      hpcForm.elements.date.value = availabilityForm.elements.date.value || localDate;
      hpcForm.elements.startTime.value = availabilityForm.elements.startTime.value;
      hpcForm.elements.endTime.value = availabilityForm.elements.endTime.value;
    }
  });

  hpcForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!hpcForm.reportValidity()) return;
    const submit = hpcForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    const values = Object.fromEntries(new FormData(hpcForm));
    try {
      await requestJson('/api/student/computer-lab-requests', { method: 'POST', body: JSON.stringify(values) });
    } catch (error) {
      showMessage(error.message || 'Could not submit the HPC request.');
      submit.disabled = false;
      return;
    }
    showMessage('Your HPC request was sent to the Lab Head/Admin.', true);
    hpcForm.elements.purpose.value = '';
    try {
      await loadRequests();
    } catch (error) {
      showMessage(`Your request was sent, but the request list could not be refreshed: ${error.message}`);
    }
    submit.disabled = false;
  });

  requestList.addEventListener('click', async (event) => {
    const icsBtn = event.target.closest('[data-ics-lab-booking]');
    if (icsBtn) {
      window.CampusCalendar?.downloadEvent({
        uid: `lab-${icsBtn.dataset.icsLabBooking}@campusspace`,
        title: `Lab Slot: ${icsBtn.dataset.icsTitle || 'Computer Lab'}`,
        location: icsBtn.dataset.icsLocation || '',
        date: icsBtn.dataset.icsDate || '',
        startTime: icsBtn.dataset.icsStart || '',
        endTime: icsBtn.dataset.icsEnd || '',
      }, `lab-${icsBtn.dataset.icsDate || 'slot'}.ics`);
      return;
    }
    const cancelBtn = event.target.closest('[data-cancel-booking]');
    if (!cancelBtn) return;
    if (!window.confirm('Cancel this computer lab booking/request?')) return;
    cancelBtn.disabled = true;
    try {
      await requestJson(`/api/student/computer-lab-bookings/${encodeURIComponent(cancelBtn.dataset.cancelBooking)}`, {
        method: 'DELETE',
      });
      showMessage('Computer lab booking cancelled.', true);
      if (hasAvailability && availabilityForm.reportValidity()) {
        const query = new URLSearchParams(slotValues()).toString();
        await Promise.all([loadLabs(`?${query}`), loadRequests()]);
      } else {
        await loadRequests();
      }
    } catch (error) {
      showMessage(error.message || 'Could not cancel this booking.');
      cancelBtn.disabled = false;
    }
  });

  document.getElementById('refresh-requests').addEventListener('click', () => {
    loadRequests().catch((error) => showMessage(error.message || 'Could not refresh requests.'));
  });

  document.getElementById('waitlist-list')?.addEventListener('click', async (event) => {
    const claimBtn = event.target.closest('[data-waitlist-claim]');
    const leaveBtn = event.target.closest('[data-waitlist-leave]');
    if (claimBtn) {
      claimBtn.disabled = true;
      try {
        await requestJson(`/api/student/waitlist/${encodeURIComponent(claimBtn.dataset.waitlistClaim)}/claim`, { method: 'POST', body: JSON.stringify({}) });
        showMessage('Waitlist slot claimed!', true);
        await Promise.all([loadWaitlist(), loadRequests()]);
      } catch (err) {
        showMessage(err.message || 'Could not claim waitlist slot.');
        claimBtn.disabled = false;
      }
      return;
    }
    if (leaveBtn) {
      leaveBtn.disabled = true;
      try {
        await requestJson(`/api/student/waitlist/${encodeURIComponent(leaveBtn.dataset.waitlistLeave)}`, { method: 'DELETE' });
        showMessage('Left the waitlist.', true);
        await loadWaitlist();
      } catch (err) {
        showMessage(err.message || 'Could not leave waitlist.');
        leaveBtn.disabled = false;
      }
    }
  });

  document.getElementById('enable-push-alerts')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const live = window.CampusLive;
      const result = live?.enableBrowserNotifications ? await live.enableBrowserNotifications() : null;
      showMessage(result?.granted ? 'Push alerts enabled — waitlist openings will notify you instantly.' : 'Push permission was not granted in this browser.', Boolean(result?.granted));
    } catch (err) {
      showMessage(err.message || 'Could not enable push alerts.');
    } finally {
      btn.disabled = false;
    }
  });

  window.CampusCalendar?.renderSubscriptionPanel?.(document.getElementById('calendar-subscription-panel'));

  Promise.all([loadLabs(), loadRequests(), loadWaitlist()]).catch((error) => {
    if (error.status === 401 || error.status === 403) {
      showMessage('Please sign in with a student account to manage computer lab bookings.');
    } else {
      showMessage(error.message || 'Computer laboratories could not be loaded.');
    }
  });
});
