(() => {
  const views = {
    dashboard: 'Dashboard',
    timetable: 'My Timetable',
    availability: 'Office Availability',
    spaces: 'Classrooms & Labs',
    map: 'Campus Map',
    notifications: 'Notifications',
    profile: 'My Profile',
    developer: 'Meet the Developer',
  };

  const page = document.getElementById('page-content');
  const toast = document.getElementById('toast');
  let data = null;
  let spacesData = { classrooms: [], labs: [] };
  let activeView = 'dashboard';
  let timetableFilter = 'weekly';
  let spaceSearch = '';
  let toastTimer = null;
  let roomFinderState = null;

  const escapeHtml = (value) => String(value == null ? '' : value)
    .replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(result.message || `Request failed (${response.status})`);
      err.status = response.status;
      throw err;
    }
    return result;
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3200);
  }

  function localDateKey(date = new Date()) {
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${m}-${d}`;
  }

  function initials(name) {
    return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  }

  function displayDate(value) {
    if (!value) return '';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? String(value) : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(d);
  }

  function mapHref(building, floor, room, roomId) {
    if (window.CampusMapHelpers?.buildMapHref) {
      return window.CampusMapHelpers.buildMapHref({ from: 'faculty', building, floor, room, roomId });
    }
    return 'campus-map.html?from=faculty';
  }

  function emptyState(title, message) {
    return `<div class="empty-state"><strong>${escapeHtml(title)}</strong>${escapeHtml(message)}</div>`;
  }

  function pageHeading(title, description, trailing = '') {
    return `<div class="page-heading"><div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>${trailing}</div>`;
  }

  function updateHeader() {
    document.getElementById('view-name').textContent = views[activeView];
    document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
      const current = btn.dataset.view === activeView;
      btn.classList.toggle('is-active', current);
      if (current) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    const email = data.profile.email || '';
    document.getElementById('teacher-email').textContent = email;
    document.getElementById('user-avatar').textContent = initials(data.profile.fullName || email);
    const unread = (data.notifications || []).filter((n) => !n.read).length;
    const badge = document.getElementById('notification-count');
    badge.hidden = unread === 0;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  }

  function liveStatusPill(entry) {
    const st = window.CampusLiveClock?.getClassStatus?.(entry);
    if (!st || st.state === 'other_day') return '';
    return `<span class="live-status-pill is-${escapeHtml(st.state)}">${st.state === 'live' ? '● ' : ''}${escapeHtml(st.label)}</span>`;
  }

  function renderClassRow(entry) {
    const roomLabel = entry.classroomNumber || entry.classroomName || 'Room';
    const meta = [entry.day, entry.building, roomLabel && `Room ${roomLabel}`, entry.classOrSemester, entry.section]
      .filter(Boolean)
      .join(' · ');
    const locateHref = mapHref(entry.building, entry.floor, roomLabel, entry.classroomId);
    return `<div class="timetable-item">
      <div>
        <strong>${escapeHtml(entry.subjectName || 'Class')}${entry.subjectCode ? ` (${escapeHtml(entry.subjectCode)})` : ''}</strong>
        <small>${escapeHtml(meta)}</small>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        ${liveStatusPill(entry)}
        <span class="timetable-time">${escapeHtml(entry.startTime)}–${escapeHtml(entry.endTime)}</span>
        ${entry.classroomId ? `<a class="text-button" href="room.html?id=${encodeURIComponent(entry.classroomId)}">Room status</a>` : ''}
        <a class="text-button" href="${escapeHtml(locateHref)}">Map</a>
      </div>
    </div>`;
  }

  function dashboard() {
    const name = data.profile.fullName || 'Faculty';
    const now = window.CampusLiveClock?.now?.() || new Date();
    const clockTime = window.CampusLiveClock?.formatClockTime?.(now) || now.toLocaleTimeString();
    const todayList = data.todayClasses || [];
    const liveNow = todayList.find((e) => window.CampusLiveClock?.getClassStatus?.(e, now)?.state === 'live');
    const nextUp = todayList.find((e) => ['upcoming', 'scheduled'].includes(window.CampusLiveClock?.getClassStatus?.(e, now)?.state));
    const liveTeachingPill = liveNow
      ? `<span class="live-status-pill is-live">● Teaching now: ${escapeHtml(liveNow.subjectName || 'Class')} · ${escapeHtml(clockTime)}</span>`
      : (nextUp
        ? `<span class="live-status-pill is-upcoming">Next: ${escapeHtml(nextUp.subjectName || 'Class')} at ${escapeHtml(nextUp.startTime)} · ${escapeHtml(clockTime)}</span>`
        : `<span class="live-status-pill is-scheduled">No class right now · ${escapeHtml(clockTime)}</span>`);
    const roomCards = todayList.map(renderClassRow).join('');
    const pendingAppointments = (data.appointments || []).filter((a) => String(a.status || '').toLowerCase() === 'pending');
    const pendingApptRows = pendingAppointments.slice(0, 4).map((a) => `
      <div class="resource-row">
        <span class="resource-symbol" aria-hidden="true">📅</span>
        <div class="resource-info"><strong>${escapeHtml(a.studentName || 'Student')} · ${escapeHtml(a.date)} (${escapeHtml(a.startTime)}–${escapeHtml(a.endTime)})</strong><small>${escapeHtml(a.purpose || 'Office-hour request')}</small></div>
        <button type="button" class="text-button" data-go="availability">Review</button>
      </div>`).join('');
    const todayRows = roomCards;
    const availRows = (data.availability || []).slice(0, 4).map((slot) => `
      <div class="resource-row">
        <span class="resource-symbol" aria-hidden="true">✓</span>
        <div class="resource-info"><strong>${escapeHtml(slot.date)} (${escapeHtml(slot.startTime)}–${escapeHtml(slot.endTime)})</strong><small>${escapeHtml(slot.location || slot.note || 'Office hours')}</small></div>
        <span class="status">Available</span>
      </div>`).join('');
    const announcements = (data.announcements || []).slice(0, 4).map((item) => `
      <div class="announcement-row"><span class="announcement-dot"></span><div><strong>${escapeHtml(item.title || 'Announcement')}</strong><small>${escapeHtml(item.summary || item.message || '')}</small></div></div>`
    ).join('');

    return `<div class="welcome-row">
      <div><h1>Welcome, ${escapeHtml(name)}</h1><p>${escapeHtml(data.profile.designation || 'Faculty')} · ${escapeHtml(data.profile.department || '')}</p></div>
      <span class="date-pill"><span aria-hidden="true">◷</span>${escapeHtml(data.today || '')}</span>
    </div>
    <section class="panel" style="margin-bottom:18px;">
      <div class="section-title-row"><div><h2>Smart Campus Ask</h2><p class="panel-subtitle">Search available classrooms, labs, or faculty in natural language.</p></div></div>
      <form class="search-control" id="faculty-smart-ask-form">
        <span aria-hidden="true">⌕</span>
        <input id="faculty-smart-ask-input" type="search" placeholder="Try: free room for 60 tomorrow 10am to 12pm, or AI building" aria-label="Smart Campus Ask" />
        <button type="submit">Ask</button>
      </form>
      <div id="faculty-smart-ask-results" class="smart-ask-results" hidden></div>
    </section>
    <section class="quick-grid" aria-label="Quick links">
      <button class="quick-card" data-go="timetable"><span class="quick-icon quick-icon--violet">◷</span><span class="quick-card-copy"><strong>My Timetable</strong><small>${data.timetable.length} weekly scheduled classes</small></span><span class="quick-arrow">›</span></button>
      <button class="quick-card" data-go="availability"><span class="quick-icon quick-icon--green">✓</span><span class="quick-card-copy"><strong>Office Availability</strong><small>Publish consultation slots for students</small></span><span class="quick-arrow">›</span></button>
      <button class="quick-card" data-go="spaces"><span class="quick-icon quick-icon--orange">▤</span><span class="quick-card-copy"><strong>Classrooms &amp; Labs</strong><small>View MITS Gwalior rooms and live status</small></span><span class="quick-arrow">›</span></button>
      <button class="quick-card" data-go="map"><span class="quick-icon quick-icon--blue">🗺</span><span class="quick-card-copy"><strong>Campus Map</strong><small>Open interactive UniMap campus routing</small></span><span class="quick-arrow">›</span></button>
    </section>
    <section class="dashboard-grid">
      <div class="panel">
        <div class="section-title-row"><div><h2>Today's classes (${escapeHtml(data.today)})</h2><p class="panel-subtitle">Published academic schedule · ${liveTeachingPill}</p></div><button class="text-button" data-go="timetable">Full timetable</button></div>
        ${todayRows || emptyState('No classes scheduled today', 'Enjoy a class-free day or publish student office hours.')}
      </div>
      <div class="stack">
        <div class="panel">
          <div class="section-title-row"><div><h2>Confirmed availability slots</h2><p class="panel-subtitle">Visible to students searching faculty</p></div><button class="text-button" data-go="availability">Manage</button></div>
          <div class="resource-list">${availRows || emptyState('No office hours published', 'Add slots in Office Availability so students can find you.')}</div>
        </div>
        <div class="panel">
          <div class="section-title-row"><div><h2>Pending student appointments (${pendingAppointments.length})</h2><p class="panel-subtitle">Consultation requests awaiting review</p></div><button class="text-button" data-go="availability">Open queue</button></div>
          <div class="resource-list">${pendingApptRows || emptyState('No pending requests', 'Student office-hour requests will appear here.')}</div>
        </div>
        <div class="panel">
          <div class="section-title-row"><div><h2>Important announcements</h2><p class="panel-subtitle">Updates for faculty</p></div><button class="text-button" data-go="notifications">All updates</button></div>
          <div class="announcement-list">${announcements || emptyState('No announcements', 'Campus notices will appear here.')}</div>
        </div>
      </div>
    </section>`;
  }

  function timetableView() {
    const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const entries = (timetableFilter === 'today' ? (data.todayClasses || []) : (data.timetable || []))
      .slice()
      .sort((a, b) => dayOrder.indexOf(a.day) - dayOrder.indexOf(b.day) || String(a.startTime).localeCompare(String(b.startTime)));
    return `${pageHeading('My Timetable', 'Your scheduled lectures and labs (managed by Academic Admin).', '<button type="button" class="button button--primary" data-export-teacher-tt="1">Export Timetable (.ics)</button>')}
      <div class="toolbar">
        <select class="input" id="faculty-tt-filter" style="max-width:240px">
          <option value="weekly" ${timetableFilter === 'weekly' ? 'selected' : ''}>List (Weekly)</option>
          <option value="today" ${timetableFilter === 'today' ? 'selected' : ''}>Today Only (${escapeHtml(data.today)})</option>
          <option value="grid" ${timetableFilter === 'grid' ? 'selected' : ''}>Visual Weekly Grid</option>
        </select>
      </div>
      ${timetableFilter === 'grid'
        ? '<section class="panel"><div id="teacher-timetable-grid-root"></div></section>'
        : `<section class="panel">${entries.map(renderClassRow).join('') || emptyState('No classes found', 'No timetable entries match this view.')}</section>`}`;
  }

  function availabilityView() {
    const slots = data.availability || [];
    const today = localDateKey();
    const listHtml = slots.map((slot) => `
      <div class="timetable-item">
        <div>
          <strong>${escapeHtml(slot.date)} (${escapeHtml(slot.day || '')}) · ${escapeHtml(slot.startTime)}–${escapeHtml(slot.endTime)}</strong>
          <small>${escapeHtml([slot.location, slot.note].filter(Boolean).join(' · ') || 'Confirmed consultation slot')}</small>
        </div>
        <button type="button" class="button button--quiet" data-remove-slot="${escapeHtml(slot.id)}">Remove</button>
      </div>`).join('');

    const appts = data.appointments || [];
    const apptHtml = appts.map((appt) => {
      const st = String(appt.status || 'pending').toLowerCase();
      const statusBadge = st === 'approved' ? '' : st === 'rejected' || st === 'cancelled' ? 'status--busy' : 'status--neutral';
      return `<div class="timetable-item">
        <div>
          <strong>${escapeHtml(appt.studentName || 'Student')}${appt.studentCode ? ` (${escapeHtml(appt.studentCode)})` : ''} · ${escapeHtml(appt.date)} (${escapeHtml(appt.startTime)}–${escapeHtml(appt.endTime)})</strong>
          <small>${escapeHtml(appt.purpose || 'Consultation')}${appt.decisionNote ? ` · Note: ${escapeHtml(appt.decisionNote)}` : ''}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="status ${statusBadge}">${escapeHtml(appt.status || 'pending')}</span>
          ${st === 'pending' ? `<button type="button" class="button button--primary" data-appt-approve="${escapeHtml(appt.id)}">Approve</button><button type="button" class="button button--quiet" data-appt-reject="${escapeHtml(appt.id)}">Decline</button>` : ''}
          ${st === 'approved' ? `<button type="button" class="text-button" data-ics-appt="${escapeHtml(appt.id)}">.ics</button>` : ''}
        </div>
      </div>`;
    }).join('');

    return `${pageHeading('Office Availability & Appointments', 'Publish consultation hours and manage student office-hour requests.')}
      <section class="panel" style="margin-bottom:18px;">
        <div class="section-title-row"><div><h2>Add availability slot</h2><p class="panel-subtitle">Validated against your scheduled classes automatically.</p></div></div>
        <form id="teacher-availability-form" class="request-form">
          <label>Date<input class="input" type="date" name="date" min="${escapeHtml(today)}" value="${escapeHtml(today)}" required /></label>
          <label>Start time<input class="input" type="time" name="startTime" required /></label>
          <label>End time<input class="input" type="time" name="endTime" required /></label>
          <label>Location / Cabin<input class="input" type="text" name="location" maxlength="120" placeholder="e.g. Faculty Cabin 204" /></label>
          <label class="form-wide">Note<input class="input" type="text" name="note" maxlength="200" placeholder="e.g. Project mentoring / doubt session" /></label>
          <div class="form-wide"><button class="button button--primary" type="submit">Publish availability slot</button></div>
        </form>
      </section>
      <section class="panel" style="margin-bottom:18px;">
        <div class="section-title-row"><div><h2>Published slots</h2><p class="panel-subtitle">${slots.length} active slot${slots.length === 1 ? '' : 's'}</p></div></div>
        ${listHtml || emptyState('No slots published yet', 'Use the form above to add student consultation hours.')}
      </section>
      <section class="panel">
        <div class="section-title-row"><div><h2>Student consultation appointments</h2><p class="panel-subtitle">${appts.length} appointment${appts.length === 1 ? '' : 's'}</p></div></div>
        ${apptHtml || emptyState('No consultation requests yet', 'Students can request an appointment during your published slots.')}
      </section>`;
  }

  function spacesView() {
    const q = spaceSearch.trim().toLowerCase();
    const rooms = (spacesData.classrooms || []).filter((r) => {
      if (!q) return true;
      return [r.name, r.roomNumber, r.building, r.roomType, ...(r.facilities || [])].join(' ').toLowerCase().includes(q);
    });
    const labs = (spacesData.labs || []).filter((l) => {
      if (!q) return true;
      return [l.name, l.category, l.building, l.room, ...(l.equipment || [])].join(' ').toLowerCase().includes(q);
    });

    const roomCards = rooms.slice(0, 60).map((r) => `
      <article class="info-card">
        <div class="section-title-row"><h3>${escapeHtml(r.name || r.roomNumber)}</h3><span class="badge badge--neutral">${escapeHtml(r.capacity ?? r.seatingCapacity ?? 0)} seats</span></div>
        <p>${escapeHtml([r.building, r.floor !== '' && r.floor !== undefined ? `Floor ${r.floor}` : '', r.roomType].filter(Boolean).join(' · '))}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <a class="text-button" href="room.html?id=${encodeURIComponent(r.id)}">Live status</a>
          <a class="text-button" href="${escapeHtml(mapHref(r.building, r.floor, r.name || r.roomNumber, r.id))}">Locate on map</a>
        </div>
      </article>`).join('');

    const labCards = labs.map((l) => `
      <article class="info-card">
        <div class="section-title-row"><h3>${escapeHtml(l.name)}</h3><span class="badge badge--type">${escapeHtml(l.category || 'LPC')}</span></div>
        <p>${escapeHtml([l.building, l.floor !== '' && l.floor !== undefined ? `Floor ${l.floor}` : '', `${(l.computers || []).length} PCs`].filter(Boolean).join(' · '))}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <a class="text-button" href="room.html?id=${encodeURIComponent(l.id)}">Live status</a>
          <a class="text-button" href="${escapeHtml(mapHref(l.building, l.floor, l.name, l.id))}">Locate on map</a>
        </div>
      </article>`).join('');

    const finderCard = `
      <section class="panel" style="margin-bottom:20px;">
        <div class="section-title-row"><div><h2>Substitute / Room-Swap Finder</h2><p class="panel-subtitle">Find capacity-matched available classrooms for extra or makeup sessions.</p></div></div>
        <form id="faculty-room-finder-form" class="request-form">
          <label>Date<input class="input" type="date" name="date" min="${escapeHtml(localDateKey())}" value="${escapeHtml(roomFinderState?.date || localDateKey())}" required /></label>
          <label>Start Time<input class="input" type="time" name="startTime" value="${escapeHtml(roomFinderState?.startTime || '10:00')}" required /></label>
          <label>End Time<input class="input" type="time" name="endTime" value="${escapeHtml(roomFinderState?.endTime || '11:00')}" required /></label>
          <label>Min Capacity<input class="input" type="number" name="minCapacity" min="1" max="500" value="${escapeHtml(roomFinderState?.minCapacity || 30)}" /></label>
          <label class="form-wide">Makeup Subject / Topic<input class="input" type="text" name="subjectName" maxlength="160" placeholder="e.g. CS301 Extra Tutorial" value="${escapeHtml(roomFinderState?.subjectName || '')}" /></label>
          <div class="form-wide"><button type="submit" class="button button--primary">Find Available Classrooms</button></div>
        </form>
        ${roomFinderState ? `
          <div style="margin-top:14px;">
            <p class="panel-subtitle" style="margin-bottom:8px;">${roomFinderState.rooms.length} room(s) open on ${escapeHtml(roomFinderState.date)} (${escapeHtml(roomFinderState.startTime)}–${escapeHtml(roomFinderState.endTime)})</p>
            <div class="card-grid">
              ${roomFinderState.rooms.slice(0, 20).map((r) => `
                <article class="info-card">
                  <div class="section-title-row"><h3>${escapeHtml(r.roomNumber || 'Room')}</h3><span class="badge badge--neutral">${escapeHtml(r.seatingCapacity || 0)} seats</span></div>
                  <p>${escapeHtml([r.building, r.floor !== null && r.floor !== '' ? `Floor ${r.floor}` : '', r.roomType].filter(Boolean).join(' · '))}</p>
                  <button type="button" class="button button--primary" data-book-makeup="${escapeHtml(r.id)}" style="margin-top:8px;">Book Makeup Class</button>
                </article>`).join('') || emptyState('No matching free classrooms', 'Try adjusting time or minimum capacity.')}
            </div>
          </div>` : ''}
      </section>`;

    return `${pageHeading('Classrooms & Labs', 'Find substitute classrooms, check live schedules, and locate MITS Gwalior rooms.')}
      ${finderCard}
      <div class="toolbar"><input class="input" id="faculty-space-search" type="search" placeholder="Search classroom, lab, building, or facility..." value="${escapeHtml(spaceSearch)}" /></div>
      <div class="section-title-row"><h2>Classrooms (${rooms.length})</h2></div>
      <section class="card-grid" style="margin-bottom:24px;">${roomCards || emptyState('No classrooms match', 'Try a different filter.')}</section>
      <div class="section-title-row"><h2>Computer Laboratories (${labs.length})</h2></div>
      <section class="card-grid">${labCards || emptyState('No labs match', 'Try a different filter.')}</section>`;
  }

  function notificationsView() {
    const items = data.notifications || [];
    const list = items.map((n) => `
      <article class="notification-card ${n.read ? '' : 'is-unread'}">
        <span class="announcement-dot"></span>
        <div class="notification-copy">
          <strong>${escapeHtml(n.title || 'Update')}</strong>
          <p>${escapeHtml(n.message || '')}</p>
          <small>${escapeHtml(displayDate(n.createdAt))}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          ${n.read ? '' : `<button type="button" class="text-button" data-read="${escapeHtml(n.id)}">Mark read</button>`}
          <button type="button" class="text-button" data-delete-notif="${escapeHtml(n.id)}">Delete</button>
        </div>
      </article>`).join('');
    return `${pageHeading('Notifications', 'Timetable updates and campus announcements.')}
      <div class="section-title-row"><h2>Your notifications</h2>${items.some((n) => !n.read) ? '<button type="button" class="text-button" data-action="mark-all-read">Mark all read</button>' : ''}</div>
      <section>${list || emptyState('No notifications', 'You are all caught up.')}</section>`;
  }

  function profileView() {
    const p = data.profile;
    const fields = [
      ['Full name', p.fullName],
      ['Email', p.email],
      ['Department', p.department],
      ['Designation', p.designation],
      ['Contact', p.contactNumber],
      ['Subjects', Array.isArray(p.subjectsTaught) ? p.subjectsTaught.join(', ') : p.subjectsTaught],
      ['Assigned Classrooms', Array.isArray(p.assignedClassrooms) ? p.assignedClassrooms.join(', ') : p.assignedClassrooms],
    ];
    return `${pageHeading('My Profile', 'Your faculty directory details and password settings.')}
      <section class="panel" style="margin-bottom:18px;">
        <div class="profile-grid">${fields.map(([l, v]) => `<div class="profile-field"><small>${escapeHtml(l)}</small><strong>${escapeHtml(v || 'Not listed')}</strong></div>`).join('')}</div>
      </section>
      <section class="panel">
        <div class="section-title-row"><div><h2>Change password</h2><p class="panel-subtitle">Use at least 8 characters.</p></div></div>
        <form id="teacher-password-form" class="request-form">
          <label>Current password<input class="input" type="password" name="currentPassword" required /></label>
          <label>New password<input class="input" type="password" name="newPassword" minlength="8" required /></label>
          <div class="form-wide"><button class="button button--primary" type="submit">Update password</button></div>
        </form>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;">
          <button type="button" class="button button--quiet" data-action="enable-push">Enable Desktop Alerts</button>
          <button type="button" class="button button--quiet" data-action="logout-all">Sign Out All Devices</button>
        </div>
      </section>`;
  }

  function render() {
    if (!data) return;
    updateHeader();
    const viewsMap = {
      dashboard,
      timetable: timetableView,
      availability: availabilityView,
      spaces: spacesView,
      map: () => `${pageHeading('Campus Map', 'MITS Gwalior interactive UniMap campus navigation.')}<div id="teacher-campus-map-root"></div>`,
      notifications: notificationsView,
      profile: profileView,
      developer: () => `${pageHeading('Meet the Developer', 'Built and architected by Puneet Kumar Singh.')}<div id="teacher-developer-root"></div>`,
    };
    page.innerHTML = viewsMap[activeView]();
    if (activeView === 'map' && typeof window.renderCampusMap === 'function') {
      window.renderCampusMap(document.getElementById('teacher-campus-map-root'), {
        portal: 'faculty',
        showFullPageLink: true,
      });
    }
    if (activeView === 'timetable' && timetableFilter === 'grid' && typeof window.renderTimetableGrid === 'function') {
      window.renderTimetableGrid(document.getElementById('teacher-timetable-grid-root'), {
        entries: (data.timetable || []).map((e) => ({ ...e, teacherName: data.profile.fullName })),
        mode: 'grid',
        allowCreateSlot: false,
      });
    }
    if (activeView === 'developer' && typeof window.renderDeveloperProfile === 'function') {
      window.renderDeveloperProfile(document.getElementById('teacher-developer-root'), {
        portal: 'faculty',
        userName: data.profile.fullName || '',
        userEmail: data.profile.email || '',
        onCopy: showToast,
      });
    }
  }

  function closeMenu() {
    document.getElementById('sidebar').classList.remove('is-open');
    document.getElementById('backdrop').hidden = true;
    document.getElementById('menu-button').setAttribute('aria-expanded', 'false');
  }

  async function setView(view) {
    if (!views[view]) return;
    activeView = view;
    if (view === 'spaces' && !spacesData.classrooms.length && !spacesData.labs.length) {
      try {
        spacesData = await requestJson('/api/teacher/classrooms');
      } catch (err) {
        showToast(err.message || 'Could not load rooms.');
      }
    }
    render();
    closeMenu();
    page.focus();
  }

  async function loadDashboard() {
    try {
      data = await requestJson('/api/teacher/dashboard');
      render();
      if (window.CampusLive?.subscribe) {
        window.CampusLive.subscribe('notification', (payload) => {
          if (payload?.source === 'poll') {
            refreshLiveNotifications().catch((error) => console.error('Unable to refresh faculty notifications:', error));
            return;
          }
          if (data && payload?.notification) {
            data.notifications = [payload.notification, ...(data.notifications || []).filter((n) => n.id !== payload.notification.id)];
            updateHeader();
            if (activeView === 'notifications' || activeView === 'dashboard') render();
            showToast(payload.notification.title || 'New notification');
          }
        });
      }
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        window.location.replace('login.html');
        return;
      }
      showToast(err.message || 'Could not load faculty dashboard.');
    }
  }

  async function refreshLiveNotifications() {
    const previousIds = new Set((data?.notifications || []).map((item) => item.id));
    const result = await requestJson('/api/teacher/notifications');
    if (!data) return;
    data.notifications = result.notifications || [];
    updateHeader();
    if (activeView === 'notifications' || activeView === 'dashboard') render();

    const newest = data.notifications.find((item) => !previousIds.has(item.id));
    if (newest) showToast(newest.title || 'New notification');
  }

  document.querySelector('.navigation').addEventListener('click', (event) => {
    const item = event.target.closest('[data-view]');
    if (item) setView(item.dataset.view);
  });

  document.getElementById('logout-button').addEventListener('click', async () => {
    window.CampusLive?.disconnect();
    try {
      await requestJson('/api/logout', { method: 'POST' });
    } catch (_) {}
    window.location.assign('login.html');
  });

  document.getElementById('menu-button').addEventListener('click', () => {
    const sidebar = document.getElementById('sidebar');
    const open = !sidebar.classList.contains('is-open');
    sidebar.classList.toggle('is-open', open);
    document.getElementById('backdrop').hidden = !open;
    document.getElementById('menu-button').setAttribute('aria-expanded', String(open));
  });
  document.getElementById('backdrop').addEventListener('click', closeMenu);

  page.addEventListener('click', async (event) => {
    const goBtn = event.target.closest('[data-go]');
    if (goBtn) return setView(goBtn.dataset.go);

    const makeupBtn = event.target.closest('[data-book-makeup]');
    if (makeupBtn && roomFinderState) {
      makeupBtn.disabled = true;
      try {
        const res = await requestJson('/api/teacher/makeup-sessions', {
          method: 'POST',
          body: JSON.stringify({
            classroomId: makeupBtn.dataset.bookMakeup,
            date: roomFinderState.date,
            startTime: roomFinderState.startTime,
            endTime: roomFinderState.endTime,
            subjectName: roomFinderState.subjectName || 'Extra / Makeup Class',
          }),
        });
        showToast(`Booked ${res.roomName || 'classroom'} for makeup session.`);
        roomFinderState.rooms = roomFinderState.rooms.filter((r) => r.id !== makeupBtn.dataset.bookMakeup);
        render();
      } catch (err) {
        showToast(err.message || 'Could not reserve classroom.');
        makeupBtn.disabled = false;
      }
      return;
    }

    if (event.target.closest('[data-action="enable-push"]')) {
      const perm = await window.CampusLive?.enableBrowserNotifications();
      showToast(perm?.granted ? 'Desktop alerts enabled!' : `Notification permission: ${perm?.status || 'unavailable'}`);
      return;
    }

    if (event.target.closest('[data-action="logout-all"]')) {
      if (!window.confirm('Sign out across all browsers and devices?')) return;
      try {
        window.CampusLive?.disconnect();
        await requestJson('/api/auth/logout-all', { method: 'POST' });
        window.location.assign('login.html');
      } catch (err) {
        showToast(err.message || 'Could not revoke sessions.');
      }
      return;
    }

    if (event.target.closest('[data-export-teacher-tt]')) {
      if (!data.timetable.length) return showToast('No timetable classes to export.');
      window.CampusCalendar?.downloadWeeklyTimetable(
        data.timetable.map((e) => ({ ...e, teacherName: data.profile.fullName })),
        `${(data.profile.fullName || 'faculty').toLowerCase().replace(/\s+/g, '-')}-timetable.ics`
      );
      showToast('Weekly timetable exported (.ics).');
      return;
    }

    const icsApptBtn = event.target.closest('[data-ics-appt]');
    if (icsApptBtn) {
      const appt = (data.appointments || []).find((a) => a.id === icsApptBtn.dataset.icsAppt);
      if (appt) {
        window.CampusCalendar?.downloadEvent({
          uid: `appt-${appt.id}@campusspace`,
          title: `Consultation: ${appt.studentName || 'Student'}`,
          description: appt.purpose || 'Faculty consultation',
          location: appt.location || data.profile.officeLocation || 'Faculty Office',
          date: appt.date,
          startTime: appt.startTime,
          endTime: appt.endTime,
        }, `consultation-${appt.date}.ics`);
      }
      return;
    }

    const approveBtn = event.target.closest('[data-appt-approve]');
    const rejectBtn = event.target.closest('[data-appt-reject]');
    if (approveBtn || rejectBtn) {
      const btn = approveBtn || rejectBtn;
      const decision = approveBtn ? 'approved' : 'rejected';
      const apptId = btn.dataset.apptApprove || btn.dataset.apptReject;
      const note = decision === 'rejected' ? (window.prompt('Optional note for student:') || '') : '';
      btn.disabled = true;
      try {
        const res = await requestJson(`/api/teacher/appointments/${encodeURIComponent(apptId)}/decision`, {
          method: 'POST',
          body: JSON.stringify({ decision, note }),
        });
        const idx = (data.appointments || []).findIndex((a) => a.id === apptId);
        if (idx !== -1 && res.appointment) {
          data.appointments[idx] = { ...data.appointments[idx], ...res.appointment };
        }
        showToast(`Appointment ${decision}.`);
        render();
      } catch (err) {
        showToast(err.message || `Could not mark appointment as ${decision}.`);
        btn.disabled = false;
      }
      return;
    }

    const removeSlot = event.target.closest('[data-remove-slot]');
    if (removeSlot) {
      removeSlot.disabled = true;
      try {
        await requestJson(`/api/teacher/availability/${encodeURIComponent(removeSlot.dataset.removeSlot)}`, { method: 'DELETE' });
        data.availability = data.availability.filter((s) => s.id !== removeSlot.dataset.removeSlot);
        showToast('Availability slot removed.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not remove slot.');
        removeSlot.disabled = false;
      }
      return;
    }

    const markBtn = event.target.closest('[data-read]');
    if (markBtn) {
      try {
        await requestJson(`/api/teacher/notifications/${encodeURIComponent(markBtn.dataset.read)}`, {
          method: 'PATCH',
          body: JSON.stringify({ read: true }),
        });
        const found = data.notifications.find((n) => n.id === markBtn.dataset.read);
        if (found) found.read = true;
        render();
      } catch (err) {
        showToast(err.message || 'Could not update notification.');
      }
      return;
    }

    const delNotif = event.target.closest('[data-delete-notif]');
    if (delNotif) {
      try {
        await requestJson(`/api/teacher/notifications/${encodeURIComponent(delNotif.dataset.deleteNotif)}`, { method: 'DELETE' });
        data.notifications = data.notifications.filter((n) => n.id !== delNotif.dataset.deleteNotif);
        showToast('Notification deleted.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not delete notification.');
      }
      return;
    }

    if (event.target.closest('[data-action="mark-all-read"]')) {
      try {
        await requestJson('/api/teacher/notifications/read-all', { method: 'PATCH' });
        data.notifications.forEach((n) => { n.read = true; });
        render();
      } catch (err) {
        showToast(err.message || 'Could not update notifications.');
      }
    }
  });

  page.addEventListener('change', (event) => {
    if (event.target.id === 'faculty-tt-filter') {
      timetableFilter = event.target.value;
      render();
    }
  });

  page.addEventListener('input', (event) => {
    if (event.target.id === 'faculty-space-search') {
      const pos = event.target.selectionStart;
      spaceSearch = event.target.value;
      render();
      const input = document.getElementById('faculty-space-search');
      if (input) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    }
  });

  page.addEventListener('submit', async (event) => {
    if (event.target.id === 'faculty-smart-ask-form') {
      event.preventDefault();
      const q = document.getElementById('faculty-smart-ask-input')?.value?.trim();
      const resultsEl = document.getElementById('faculty-smart-ask-results');
      if (q && window.CampusSmartAsk?.run) {
        window.CampusSmartAsk.run(q, resultsEl, {
          portal: 'faculty',
          onNavigate: (view) => setView(view),
          showToast,
        });
      }
      return;
    }

    if (event.target.id === 'faculty-room-finder-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      const values = Object.fromEntries(new FormData(form));
      try {
        const res = await requestJson('/api/teacher/room-finder', {
          method: 'POST',
          body: JSON.stringify({
            date: values.date,
            startTime: values.startTime,
            endTime: values.endTime,
            minCapacity: Number(values.minCapacity) || 1,
          }),
        });
        roomFinderState = { ...values, rooms: res.rooms || [] };
        render();
      } catch (err) {
        showToast(err.message || 'Could not search available rooms.');
      } finally {
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'teacher-availability-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const res = await requestJson('/api/teacher/availability', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        data.availability.push(res.slot);
        showToast('Availability slot published.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not publish availability.');
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'teacher-password-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        await requestJson('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        form.reset();
        showToast('Password updated successfully.');
      } catch (err) {
        showToast(err.message || 'Could not update password.');
      } finally {
        submit.disabled = false;
      }
    }
  });

  window.addEventListener('campusspace:clock-minute', () => {
    if (!data || !['dashboard', 'timetable'].includes(activeView)) return;
    const focused = document.activeElement;
    if (focused && page.contains(focused) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName)) return;
    render();
  });

  loadDashboard();
})();
