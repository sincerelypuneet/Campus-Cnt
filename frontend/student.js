(() => {
  const views = {
    dashboard: 'Dashboard',
    timetable: 'Master Timetable',
    teachers: 'Find a Teacher',
    availability: 'Teacher Availability',
    classrooms: 'Find Free Classroom',
    resources: 'Find a Free Resource',
    labs: 'Computer Labs',
    requests: 'My Bookings & Requests',
    map: 'Campus Map',
    notifications: 'Notifications',
    profile: 'My Profile',
    developer: 'Meet the Developer'
  };
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const loginScreen = document.getElementById('login-screen');
  const appShell = document.getElementById('app-shell');
  const page = document.getElementById('page-content');
  const toast = document.getElementById('toast');
  let data = null;
  let activeView = 'dashboard';
  let selectedTeacherId = null;
  let searchTerm = '';
  let toastTimer;
  let authUi = null;
  const masterTimetableState = { classFilter: '', teacherId: '', classroomId: '', mode: 'grid' };
  const teacherSlotsState = { teacherId: '', loading: false, slots: [], error: '' };

  const escapeHtml = (value) => String(value == null ? '' : value)
    .replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.message || result.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3000);
  }

  function showLogin(message = '') {
    appShell.hidden = true;
    loginScreen.hidden = false;
    authUi?.resetAuthViews({ preserveMessage: true });
    const msgEl = document.getElementById('login-message');
    msgEl.classList.remove('is-success');
    msgEl.textContent = message;
  }

  function initials(name) {
    return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
  }

  function formatDate(date) {
    return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(date);
  }

  function localDateKey(date) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }

  function displayDate(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
  }

  function teacherById(id) {
    return data.teachers.find((teacher) => teacher.id === id);
  }

  function teacherName(id) {
    const teacher = teacherById(id);
    return teacher ? teacher.fullName : 'Teacher';
  }

  function updateHeader() {
    document.getElementById('view-name').textContent = views[activeView];
    document.querySelectorAll('.nav-item[data-view]').forEach((item) => {
      const current = item.dataset.view === activeView;
      item.classList.toggle('is-active', current);
      if (current) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    const email = data.profile.email || '';
    document.getElementById('student-email').textContent = email;
    document.getElementById('user-avatar').textContent = initials(data.profile.fullName || email);
    const unread = data.notifications.filter((item) => !item.read).length;
    const badge = document.getElementById('notification-count');
    badge.hidden = unread === 0;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  }

  function emptyState(title, message) {
    return `<div class="empty-state"><strong>${escapeHtml(title)}</strong>${escapeHtml(message)}</div>`;
  }

  function pageHeading(title, description, trailing = '') {
    return `<div class="page-heading"><div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>${trailing}</div>`;
  }

  function liveStatusPill(entry) {
    const st = window.CampusLiveClock?.getClassStatus?.(entry);
    if (!st || st.state === 'other_day') return '';
    return `<span class="live-status-pill is-${escapeHtml(st.state)}">${st.state === 'live' ? '● ' : ''}${escapeHtml(st.label)}</span>`;
  }

  function liveRoomSnapshot(room) {
    if (window.CampusLiveClock?.getRoomLiveStatus) {
      const live = window.CampusLiveClock.getRoomLiveStatus(room.id, data?.timetable || []);
      let detail = '';
      if (live.currentEntry) {
        detail = `In class: ${live.currentEntry.subjectName || 'Class'} (until ${live.currentEntry.endTime})`;
      } else if (live.nextEntry) {
        detail = `Free now · Next: ${live.nextEntry.subjectName || 'Class'} at ${live.nextEntry.startTime}`;
      } else if (live.hasSchedule) {
        detail = 'Free for rest of today';
      }
      return { availability: live.availability, detail };
    }
    return { availability: room.availability || 'unknown', detail: '' };
  }

  function resourceRow(room) {
    const live = liveRoomSnapshot(room);
    const label = live.availability === 'busy' ? 'In class now' : live.availability === 'free' ? 'Free now' : 'No schedule';
    const statusClass = live.availability === 'busy' ? 'status--busy' : live.availability === 'unknown' ? 'status--neutral' : '';
    return `<div class="resource-row">
      <span class="resource-symbol" aria-hidden="true">▤</span>
      <div class="resource-info"><strong>${escapeHtml(room.name || 'Classroom')}</strong><small>${escapeHtml([room.building, room.classroomNumber && `Room ${room.classroomNumber}`, room.capacity && `${room.capacity} seats`, live.detail].filter(Boolean).join(' · ') || 'Campus classroom')}</small></div>
      <span class="status ${statusClass}">${label}</span>
    </div>`;
  }

  function teacherRow(teacher) {
    return `<button class="teacher-row" data-teacher="${escapeHtml(teacher.id)}">
      <span class="teacher-avatar">${escapeHtml(initials(teacher.fullName))}</span>
      <span class="teacher-info"><strong>${escapeHtml(teacher.fullName)}</strong><small>${escapeHtml(teacher.designation || teacher.department || 'Faculty')}</small></span>
      <span class="quick-arrow" aria-hidden="true">›</span>
    </button>`;
  }

  function announcementRow(item) {
    return `<div class="announcement-row"><span class="announcement-dot"></span><div><strong>${escapeHtml(item.title || 'Campus announcement')}</strong><small>${escapeHtml(item.summary || item.message || '')}${item.createdAt ? ` · ${escapeHtml(displayDate(item.createdAt))}` : ''}</small></div></div>`;
  }

  function dashboard() {
    const profileName = data.profile.fullName || data.profile.email || 'Student';
    const freeRooms = data.classrooms.filter((room) => liveRoomSnapshot(room).availability === 'free');
    const recentIds = getRecentTeacherIds();
    const recent = recentIds.map(teacherById).filter(Boolean).slice(0, 3);
    const announcements = data.announcements.slice(0, 3);
    const resourcesMarkup = [
      ...freeRooms.slice(0, 3).map(resourceRow),
      ...data.labs.slice(0, 2).map((lab) => `<div class="resource-row">
        <span class="resource-symbol" aria-hidden="true">▦</span>
        <div class="resource-info"><strong>${escapeHtml(lab.name || 'Computer lab')}</strong><small>${escapeHtml([lab.building, ...((lab.equipment || []).slice(0, 2))].filter(Boolean).join(' · ') || 'Computer lab')}</small></div>
        <span class="status status--neutral">Check availability</span>
      </div>`)
    ].join('');
    const roomsMarkup = resourcesMarkup || emptyState('No available resources listed', 'There are no free classrooms or lab records available right now.');
    const teachersMarkup = recent.length
      ? recent.map(teacherRow).join('')
      : emptyState('Your recently viewed teachers will appear here', 'Choose “Find a Teacher” to browse faculty profiles.');
    const announcementsMarkup = announcements.length
      ? announcements.map(announcementRow).join('')
      : emptyState('No announcements right now', 'New campus notices will appear here when they are published.');
    return `<div class="welcome-row">
      <div><h1>Hi${profileName.includes('@') ? '' : `, ${escapeHtml(profileName.split(/\s+/)[0])}`} 👋</h1><p>What would you like to find on campus today?</p></div>
      <span class="date-pill"><span aria-hidden="true">◷</span>${escapeHtml(formatDate(new Date()))}</span>
    </div>
    <section class="search-hero" aria-label="Search campus resources">
      <div class="search-copy"><h2>What are you looking for?</h2><p>Ask naturally in plain English — search free rooms, labs, equipment, or faculty schedules in one place.</p>
        <form class="search-control" id="global-search-form"><span aria-hidden="true">⌕</span><input id="global-search" type="search" placeholder="Try: free AC room for 60 today 2pm to 4pm, Prof name, or HPC lab" aria-label="What are you looking for?" value="${escapeHtml(searchTerm)}" /><button type="submit">Smart Ask</button></form>
        <div class="smart-ask-suggestions" aria-label="Example smart queries">
          <button type="button" class="smart-ask-example" data-smart-prompt="Free classroom right now">Free classroom right now</button>
          <button type="button" class="smart-ask-example" data-smart-prompt="Free AC room for 60 today 2pm to 4pm">AC room for 60 today 2pm–4pm</button>
          <button type="button" class="smart-ask-example" data-smart-prompt="Find HPC lab">Find HPC lab</button>
          <button type="button" class="smart-ask-example" data-smart-prompt="Open live campus floor map">Live floor map</button>
        </div>
      </div><div class="search-illustration" aria-hidden="true">⌕</div>
    </section>
    <div id="student-smart-ask-results" class="smart-ask-results" hidden></div>
    <div class="section-title-row"><h2>Quick links</h2></div>
    <section class="quick-grid" aria-label="Quick links">
      <button class="quick-card" data-go="timetable"><span class="quick-icon quick-icon--blue">📅</span><span class="quick-card-copy"><strong>Master Timetable</strong><small>Browse Centre for AI class schedules (July–Dec 2026)</small></span><span class="quick-arrow">›</span></button>
      <button class="quick-card" data-go="teachers"><span class="quick-icon quick-icon--violet">♙</span><span class="quick-card-copy"><strong>Find a Teacher</strong><small>Browse faculty profiles and contact details</small></span><span class="quick-arrow">›</span></button>
      <button class="quick-card" data-go="classrooms"><span class="quick-icon quick-icon--green">▤</span><span class="quick-card-copy"><strong>Find a Free Classroom</strong><small>See rooms not scheduled for use right now</small></span><span class="quick-arrow">›</span></button>
      <button class="quick-card" data-go="labs"><span class="quick-icon quick-icon--orange">▦</span><span class="quick-card-copy"><strong>Find a Computer Lab</strong><small>Explore campus labs and request a visit</small></span><span class="quick-arrow">›</span></button>
    </section>
    <section class="dashboard-grid">
      <div class="panel"><div class="section-title-row"><div><h2>Today's available resources</h2><p class="panel-subtitle">Room schedule and campus lab information</p></div><button class="text-button" data-go="classrooms">See all</button></div><div class="resource-list">${roomsMarkup}</div></div>
      <div class="stack">
        <div class="panel"><div class="section-title-row"><div><h2>Recently viewed teachers</h2><p class="panel-subtitle">Pick up where you left off</p></div><button class="text-button" data-go="teachers">Browse</button></div><div class="teacher-list">${teachersMarkup}</div></div>
        <div class="panel"><div class="section-title-row"><div><h2>Important announcements</h2><p class="panel-subtitle">Updates from your campus</p></div><button class="text-button" data-go="notifications">All updates</button></div><div class="announcement-list">${announcementsMarkup}</div></div>
      </div>
    </section>`;
  }

  function teachersView() {
    if (selectedTeacherId) {
      const teacher = teacherById(selectedTeacherId);
      if (!teacher) selectedTeacherId = null;
      else {
        const entries = data.timetable.filter((entry) =>
          typeof window.entryMatchesTimetableTeacher === 'function'
            ? window.entryMatchesTimetableTeacher(entry, teacher.id)
            : entry.teacherId === teacher.id
        );
        const timetable = entries.length
          ? entries.map((entry) => `<div class="timetable-item"><div><strong>${escapeHtml(entry.day)} · ${escapeHtml(entry.subjectName || entry.activity || 'Scheduled activity')}${entry.subjectCode ? ` (${escapeHtml(entry.subjectCode)})` : ''}</strong><small>${escapeHtml([entry.classOrSemester, entry.section, entry.building, entry.classroomNumber && entry.classroomNumber !== 'Online' && entry.classroomNumber !== 'Institutional Slot' ? `Room ${entry.classroomNumber}` : entry.classroomNumber].filter(Boolean).join(' · '))}</small></div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">${liveStatusPill(entry)}<span class="timetable-time">${escapeHtml(entry.startTime)}–${escapeHtml(entry.endTime)}</span></div></div>`).join('')
          : emptyState('No timetable published', 'The campus has not added timetable entries for this teacher.');
        const slotsBody = teacherSlotsState.teacherId === teacher.id
          ? (teacherSlotsState.loading
            ? '<p class="muted">Loading office hours...</p>'
            : teacherSlotsState.error
              ? `<p class="message--error">${escapeHtml(teacherSlotsState.error)}</p>`
              : teacherSlotsState.slots.length
                ? `<div class="chip-row" style="margin-bottom:12px;">${teacherSlotsState.slots.map((s) => `
                    <button type="button" class="button button--quiet" data-pick-slot="${escapeHtml(s.id)}" data-slot-date="${escapeHtml(s.date)}" data-slot-start="${escapeHtml(s.startTime)}" data-slot-end="${escapeHtml(s.endTime)}">
                      ✓ ${escapeHtml(s.date)} (${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)})${s.location ? ` · ${escapeHtml(s.location)}` : ''}
                    </button>`).join('')}</div>
                  <form id="student-appointment-form" class="request-form">
                    <input type="hidden" name="availabilityId" value="${escapeHtml(teacherSlotsState.slots[0]?.id || '')}" />
                    <label>Date<input class="input" type="date" name="date" value="${escapeHtml(teacherSlotsState.slots[0]?.date || '')}" required /></label>
                    <label>Start time<input class="input" type="time" name="startTime" value="${escapeHtml(teacherSlotsState.slots[0]?.startTime || '')}" required /></label>
                    <label>End time<input class="input" type="time" name="endTime" value="${escapeHtml(teacherSlotsState.slots[0]?.endTime || '')}" required /></label>
                    <label class="form-wide">Purpose<input class="input" type="text" name="purpose" maxlength="400" placeholder="Reason for consultation" required /></label>
                    <div class="form-wide"><button type="submit" class="button button--primary">Request consultation appointment</button></div>
                  </form>`
                : emptyState('No published office hours', 'This faculty member has not published consultation slots yet.'))
          : '<p class="muted">Loading office hours...</p>';

        return `${pageHeading(teacher.fullName, 'Faculty profile', '<span class="read-only">◉ Read-only profile</span>')}
          <button class="button button--quiet" data-action="back-teachers">← All teachers</button>
          <section class="panel detail-panel"><div class="teacher-card-top"><span class="teacher-avatar">${escapeHtml(initials(teacher.fullName))}</span><div><h3>${escapeHtml(teacher.designation || 'Faculty')}</h3><p>${escapeHtml(teacher.department || 'Department not listed')}</p></div></div>
            <div class="profile-grid" style="margin-top:17px">
              <div class="profile-field"><small>Email</small><strong>${escapeHtml(teacher.email || 'Not listed')}</strong></div>
              <div class="profile-field"><small>Office / cabin</small><strong>${escapeHtml(teacher.cabin || teacher.office || teacher.officeLocation || 'Not listed')}</strong></div>
              <div class="profile-field"><small>Subjects</small><strong>${escapeHtml(Array.isArray(teacher.subjectsTaught) ? teacher.subjectsTaught.join(', ') : teacher.subjectsTaught || 'Not listed')}</strong></div>
              <div class="profile-field"><small>Specialization</small><strong>${escapeHtml(teacher.specialization || 'Not listed')}</strong></div>
            </div>
            <div class="section-title-row" style="margin-top:22px">
              <h2>Timetable</h2>
              <div style="display:flex;gap:8px;align-items:center;">
                <span class="read-only">Read only</span>
                ${entries.length ? `<button type="button" class="text-button" data-export-teacher-tt="${escapeHtml(teacher.id)}">Export .ics</button>` : ''}
              </div>
            </div>
            ${timetable}
            <div class="section-title-row" style="margin-top:24px"><div><h2>Book Office-Hour Appointment</h2><p class="panel-subtitle">Choose an open slot published by ${escapeHtml(teacher.fullName)}</p></div></div>
            ${slotsBody}
          </section>`;
      }
    }
    const matched = data.teachers.filter((teacher) => {
      const haystack = [teacher.fullName, teacher.department, teacher.designation, teacher.email, teacher.subjectsTaught]
        .flat().join(' ').toLowerCase();
      return haystack.includes(searchTerm.toLowerCase());
    });
    const cards = matched.map((teacher) => `<article class="teacher-card" role="button" tabindex="0" data-teacher="${escapeHtml(teacher.id)}">
      <div class="teacher-card-top"><span class="teacher-avatar">${escapeHtml(initials(teacher.fullName))}</span><div><h3>${escapeHtml(teacher.fullName)}</h3><p>${escapeHtml(teacher.designation || 'Faculty')}</p></div><span class="read-only">Read only</span></div>
      <p>${escapeHtml(teacher.department || 'Department not listed')}</p><p>${escapeHtml(teacher.email || 'Contact details not listed')}</p></article>`).join('');
    return `${pageHeading('Find a Teacher', 'Search faculty profiles and view their published timetables. Faculty information is read-only.', '<a class="button button--primary" href="find-teacher.html">Open faculty finder</a>')}
      <div class="toolbar"><input class="input" id="teacher-search" type="search" placeholder="Name, subject, or department" value="${escapeHtml(searchTerm)}" aria-label="Search teachers" /></div>
      <section class="card-grid">${cards || emptyState('No teachers found', 'Try another name or ask your campus office about faculty directory access.')}</section>`;
  }

  function availabilityView() {
    const now = window.CampusLiveClock?.now?.() || new Date();
    const day = window.CampusLiveClock?.weekdayName?.(now) || now.toLocaleDateString(undefined, { weekday: 'long' });
    const clockTime = window.CampusLiveClock?.formatClockTime?.(now) || now.toLocaleTimeString();
    const entries = data.timetable.filter((entry) => entry.day === day).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
    const liveEntries = entries.filter((entry) => window.CampusLiveClock?.getClassStatus?.(entry, now)?.state === 'live');
    const rows = entries.map((entry) => `<div class="timetable-item"><div><strong>${escapeHtml(entry.teacherNames || teacherName(entry.teacherId))} · ${escapeHtml(entry.subjectName || entry.activity || 'Scheduled activity')}</strong><small>${escapeHtml([entry.classOrSemester, entry.section, entry.building, entry.classroomName, entry.classroomNumber && `Room ${entry.classroomNumber}`].filter(Boolean).join(' · '))}</small></div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">${liveStatusPill(entry)}<span class="timetable-time">${escapeHtml(entry.startTime)}–${escapeHtml(entry.endTime)}</span></div></div>`).join('');
    const teacherCards = data.teachers.map((teacher) => {
      const activeClass = entries.find((e) =>
        (typeof window.entryMatchesTimetableTeacher === 'function' ? window.entryMatchesTimetableTeacher(e, teacher.id) : e.teacherId === teacher.id) &&
        window.CampusLiveClock?.getClassStatus?.(e, now)?.state === 'live'
      );
      const statusPill = activeClass
        ? `<span class="live-status-pill is-live">● In class (${escapeHtml(activeClass.classroomNumber || activeClass.building || 'Session')})</span>`
        : '<span class="live-status-pill is-scheduled">Not in class now</span>';
      return `<article class="teacher-card" role="button" tabindex="0" data-teacher="${escapeHtml(teacher.id)}"><div class="teacher-card-top"><span class="teacher-avatar">${escapeHtml(initials(teacher.fullName))}</span><div><h3>${escapeHtml(teacher.fullName)}</h3><p>${escapeHtml(teacher.department || 'Faculty')}</p></div></div><div style="margin-top:8px;">${statusPill}</div></article>`;
    }).join('');
    return `${pageHeading('Teacher Availability', `Live faculty status checked at ${clockTime} (${day}). Timetable entries show scheduled classes, not unscheduled office hours.`)}
      <section class="panel"><div class="section-title-row"><div><h2>${escapeHtml(day)}'s timetable</h2><p class="panel-subtitle">${liveEntries.length} class${liveEntries.length === 1 ? '' : 'es'} in session right now · checked as of ${escapeHtml(clockTime)}</p></div><span class="live-status-pill ${liveEntries.length ? 'is-live' : 'is-scheduled'}">${liveEntries.length ? `● ${liveEntries.length} live now` : 'None live now'}</span></div>
        ${rows || emptyState('No timetable entries for today', 'There are no published faculty schedule entries for today.')}</section>
      <div class="section-title-row" style="margin-top:20px"><h2>Browse all faculty schedules</h2><button class="text-button" data-go="teachers">Find a teacher</button></div>
      <section class="card-grid">${teacherCards || emptyState('No faculty listed', 'Faculty schedules will appear once published.')}</section>`;
  }

  function mapHrefFor(building, floor, room, roomId) {
    if (window.CampusMapHelpers?.buildMapHref) {
      return window.CampusMapHelpers.buildMapHref({ from: 'student', building, floor, room, roomId });
    }
    return 'campus-map.html?from=student';
  }

  function classroomsView() {
    const now = window.CampusLiveClock?.now?.() || new Date();
    const clockTime = window.CampusLiveClock?.formatClockTime?.(now) || now.toLocaleTimeString();
    const snapshots = data.classrooms.map((room) => ({ room, live: liveRoomSnapshot(room) }));
    const available = snapshots.filter(({ live }) => live.availability === 'free');
    const rooms = snapshots.map(({ room, live }) => `<article class="info-card"><div class="section-title-row"><h3>${escapeHtml(room.name || 'Classroom')}</h3><span class="status ${live.availability === 'busy' ? 'status--busy' : live.availability === 'unknown' ? 'status--neutral' : ''}">${live.availability === 'busy' ? 'In class now' : live.availability === 'unknown' ? 'No schedule' : 'Free now'}</span></div>
      <p>${escapeHtml([room.building, room.floor !== '' && room.floor !== undefined ? `Floor ${room.floor}` : '', room.classroomNumber && `Room ${room.classroomNumber}`].filter(Boolean).join(' · ') || 'Location not listed')}</p>
      <p>${escapeHtml([room.capacity && `${room.capacity} seats`, live.detail, ...(room.resources || room.amenities || [])].filter(Boolean).join(' · ') || 'No room details listed')}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
        <a class="text-button" href="room.html?id=${encodeURIComponent(room.id)}">Live status</a>
        <a class="text-button" href="${escapeHtml(mapHrefFor(room.building, room.floor, room.name || room.roomNumber, room.id))}">Locate on map</a>
      </div></article>`).join('');
    return `${pageHeading('Find a Free Classroom', `${available.length} room${available.length === 1 ? '' : 's'} free as of ${clockTime}, based on today's timetable.`, '<a class="button button--primary" href="find-classroom.html">Search by date &amp; time</a>')}
      <section class="card-grid">${rooms || emptyState('No classrooms listed', 'Classrooms will appear here when campus records are available.')}</section>`;
  }

  function resourcesView() {
    return `${pageHeading('Find a Free Resource', 'Search across classrooms, computer laboratories, and individual workstations in one unified interface.', '<a class="button button--primary" href="find-resource.html">Open unified search</a>')}
      <section class="panel detail-panel">
        <div class="section-title-row">
          <div>
            <h2>Unified Resource Finder</h2>
            <p class="panel-subtitle">Check verified availability for all spaces, labs, and workstations by exact date and time interval.</p>
          </div>
          <a class="button button--primary" href="find-resource.html">Launch Resource Finder →</a>
        </div>
        <div class="card-grid" style="margin-top:20px;">
          <article class="info-card">
            <h3>🏫 Classrooms</h3>
            <p>Search by seating capacity, building, and equipment. Only verified free rooms are displayed.</p>
          </article>
          <article class="info-card">
            <h3>🖥 Computer Labs</h3>
            <p>Find open labs with free workstations or submit HPC access requests for approval.</p>
          </article>
          <article class="info-card">
            <h3>💻 Workstations</h3>
            <p>Book individual LPC computers directly or check workstation hardware specifications.</p>
          </article>
        </div>
      </section>`;
  }

  function labsView() {
    const labs = data.labs.map((lab) => `<article class="info-card"><div class="section-title-row"><h3>${escapeHtml(lab.name || 'Computer lab')}</h3><span class="status status--neutral">${escapeHtml(lab.category || 'Lab')}</span></div>
      <p>${escapeHtml([lab.building, lab.floor !== '' && lab.floor !== undefined ? `Floor ${lab.floor}` : '', lab.room].filter(Boolean).join(' · ') || 'Location not listed')}</p>
      <p>${escapeHtml([...(lab.equipment || lab.resources || []), lab.capacity && `${lab.capacity} seats`].filter(Boolean).join(' · ') || 'Computer laboratory')}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
        <a class="text-button" href="room.html?id=${encodeURIComponent(lab.id)}">Live status</a>
        <a class="text-button" href="${escapeHtml(mapHrefFor(lab.building, lab.floor, lab.name, lab.id))}">Locate on map</a>
      </div></article>`).join('');
    return `${pageHeading('Computer Labs', 'Reserve an LPC computer or submit an HPC booking request for approval.', '<a class="button button--primary" href="computer-labs.html">Open lab booking system</a>')}
      <section class="card-grid">${labs || emptyState('No computer labs listed', 'Lab information will appear here when campus records are available.')}</section>
      <section class="panel detail-panel"><div class="section-title-row"><div><h2>Track computer lab requests</h2><p class="panel-subtitle">View HPC decisions and confirmed LPC reservations.</p></div><a class="button button--quiet" href="computer-labs.html#my-requests">My lab requests</a></div></section>`;
  }

  function requestsView() {
    const roomReservations = data.classroomReservations || [];
    const roomRows = roomReservations.map((item) => {
      const status = String(item.status || 'confirmed').toLowerCase();
      const canCancel = status === 'confirmed' && item.active !== false;
      return `<div class="timetable-item">
        <div>
          <strong>${escapeHtml(item.roomName || 'Classroom')} · ${escapeHtml(item.building || '')}</strong>
          <small>${escapeHtml(displayDate(item.date))} · ${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}${item.checkedInAt ? ' · ✓ Checked in' : ''}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="status ${['cancelled', 'released'].includes(status) ? 'status--busy' : ''}">${escapeHtml(item.status || 'confirmed')}</span>
          ${canCancel && !item.checkedInAt ? `<button type="button" class="text-button" data-checkin-booking="classroom:${escapeHtml(item.id)}">Check In</button>` : ''}
          ${!['cancelled', 'released'].includes(status) ? `<button type="button" class="text-button" data-share-booking="${escapeHtml(item.classroomId || '')}" data-share-date="${escapeHtml(item.date || '')}" data-share-start="${escapeHtml(item.startTime || '')}" data-share-end="${escapeHtml(item.endTime || '')}" data-share-building="${escapeHtml(item.building || '')}" data-share-room="${escapeHtml(item.roomName || item.roomNumber || 'Classroom')}">Share Booking</button><button type="button" class="text-button" data-ics-room="${escapeHtml(item.id)}">.ics</button>` : ''}
          ${canCancel ? `<button type="button" class="text-button" data-cancel-room="${escapeHtml(item.id)}">Cancel</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const rows = (data.requests || []).map((item) => {
      const st = String(item.status || 'pending').toLowerCase();
      const canCancel = ['pending', 'confirmed', 'approved'].includes(st) && item.active !== false;
      const canCheckIn = ['confirmed', 'approved'].includes(st) && !item.checkedInAt && item.active !== false;
      return `<div class="timetable-item">
        <div>
          <strong>${escapeHtml(item.labName || 'Computer lab request')} · ${escapeHtml(item.purpose || item.category || 'Lab slot')}</strong>
          <small>${escapeHtml(displayDate(item.date))}${item.startTime ? ` · ${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}` : item.timeSlot ? ` · ${escapeHtml(item.timeSlot)}` : ''}${item.computerName ? ` · ${escapeHtml(item.computerName)}` : ''}${item.checkedInAt ? ' · ✓ Checked in' : ''}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="status ${['rejected', 'cancelled', 'released'].includes(st) ? 'status--busy' : 'status--neutral'}">${escapeHtml(item.status || 'Pending')}</span>
          ${canCheckIn ? `<button type="button" class="text-button" data-checkin-booking="lab:${escapeHtml(item.id)}">Check In</button>` : ''}
          ${item.startTime && !['cancelled', 'rejected', 'released'].includes(st) ? `<button type="button" class="text-button" data-share-booking="${escapeHtml(item.labId || '')}" data-share-date="${escapeHtml(item.date || '')}" data-share-start="${escapeHtml(item.startTime || '')}" data-share-end="${escapeHtml(item.endTime || '')}" data-share-building="${escapeHtml(item.building || '')}" data-share-room="${escapeHtml(item.labName || 'Computer Lab')}" data-share-pc="${escapeHtml(item.computerName || '')}">Share Booking</button><button type="button" class="text-button" data-ics-lab="${escapeHtml(item.id)}">.ics</button>` : ''}
          ${canCancel ? `<button type="button" class="text-button" data-cancel-lab="${escapeHtml(item.id)}">Cancel</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const apptRows = (data.appointments || []).map((item) => {
      const st = String(item.status || 'pending').toLowerCase();
      const canCancel = ['pending', 'approved'].includes(st) && item.active !== false;
      return `<div class="timetable-item">
        <div>
          <strong>${escapeHtml(item.teacherName || 'Faculty')} · ${escapeHtml(item.purpose || 'Office-hour meeting')}</strong>
          <small>${escapeHtml(displayDate(item.date))} · ${escapeHtml(item.startTime)}–${escapeHtml(item.endTime)}${item.location ? ` · ${escapeHtml(item.location)}` : ''}${item.decisionNote ? ` · Note: ${escapeHtml(item.decisionNote)}` : ''}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="status ${st === 'rejected' || st === 'cancelled' ? 'status--busy' : st === 'approved' ? '' : 'status--neutral'}">${escapeHtml(item.status || 'pending')}</span>
          ${st === 'approved' ? `<button type="button" class="text-button" data-ics-appt="${escapeHtml(item.id)}">.ics</button>` : ''}
          ${canCancel ? `<button type="button" class="text-button" data-cancel-appt="${escapeHtml(item.id)}">Cancel</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const waitlistRows = (data.waitlist || []).map((w) => {
      const isHeld = w.status === 'notified';
      const minsLeft = isHeld && w.holdExpiresAt
        ? Math.max(0, Math.ceil((Date.parse(w.holdExpiresAt) - Date.now()) / 60000))
        : 0;
      const badgeLabel = isHeld
        ? (minsLeft > 0 ? `Priority Hold · ${minsLeft}m left` : 'Hold Expiring')
        : (w.status || 'waiting');
      return `
      <div class="timetable-item">
        <div>
          <strong>${escapeHtml(w.resourceName || 'Resource')} (${escapeHtml(w.resourceKind || 'room')})</strong>
          <small>${escapeHtml(displayDate(w.date))} · ${escapeHtml(w.startTime)}–${escapeHtml(w.endTime)}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="status ${isHeld ? '' : 'status--neutral'}">${escapeHtml(badgeLabel)}</span>
          ${isHeld ? `<button type="button" class="button button--primary" data-claim-waitlist="${escapeHtml(w.id)}">Claim Slot</button>` : ''}
          ${isHeld ? `<button type="button" class="text-button" data-decline-waitlist="${escapeHtml(w.id)}">Pass</button>` : ''}
          <button type="button" class="text-button" data-leave-waitlist="${escapeHtml(w.id)}">Remove</button>
        </div>
      </div>`;
    }).join('');

    const eventRows = (data.eventRequests || []).map((evt) => {
      const st = String(evt.status || 'pending').toLowerCase();
      return `<div class="timetable-item">
        <div>
          <strong>${escapeHtml(evt.title)} · ${escapeHtml((evt.roomNames || []).join(', '))}</strong>
          <small>${escapeHtml(evt.startDate)}${evt.endDate && evt.endDate !== evt.startDate ? `..${escapeHtml(evt.endDate)}` : ''} · ${escapeHtml(evt.startTime)}–${escapeHtml(evt.endTime)}${evt.decisionNote ? ` · ${escapeHtml(evt.decisionNote)}` : ''}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <span class="status ${st === 'rejected' || st === 'cancelled' ? 'status--busy' : st === 'approved' ? '' : 'status--neutral'}">${escapeHtml(evt.status || 'pending')}</span>
          ${['pending', 'approved'].includes(st) ? `<button type="button" class="text-button" data-cancel-event="${escapeHtml(evt.id)}">Cancel</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const issueRows = (data.issues || []).map((iss) => `
      <div class="timetable-item">
        <div>
          <strong>[${escapeHtml(String(iss.severity || 'medium').toUpperCase())}] ${escapeHtml(iss.title)}</strong>
          <small>${escapeHtml([iss.resourceName, iss.category, iss.resolutionNote].filter(Boolean).join(' · '))}</small>
        </div>
        <span class="status ${iss.status === 'resolved' ? '' : 'status--neutral'}">${escapeHtml(iss.status || 'open')}</span>
      </div>`).join('');

    const todayKey = new Date().toISOString().slice(0, 10);
    const roomSelectOpts = (data.classrooms || []).map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || c.roomNumber)} (${escapeHtml(c.building || '')})</option>`).join('');
    const labSelectOpts = (data.labs || []).map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.name)} (${escapeHtml(l.building || '')})</option>`).join('');
    const upcomingBlackouts = (data.blackouts || []).filter((b) => b.endDate >= todayKey);
    const blackoutBanner = upcomingBlackouts.length
      ? `<section class="panel" style="margin-bottom:20px;"><div class="section-title-row"><h2>Upcoming Campus Holidays / Blackout Dates</h2></div>${upcomingBlackouts.map((b) => `<div class="timetable-item"><div><strong>${escapeHtml(b.title)} (${escapeHtml(b.kind || 'holiday')})</strong><small>${escapeHtml(b.startDate)} to ${escapeHtml(b.endDate)}${b.blockStudentBookings ? ' · Student bookings blocked' : ''}</small></div></div>`).join('')}</section>`
      : '';

    const lpcLabs = (data.labs || []).filter((l) => String(l.category || l.type || 'LPC').toUpperCase() === 'LPC');
    const lpcLabOpts = lpcLabs.map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.name)} (${escapeHtml(l.building || '')})</option>`).join('');
    const seriesRows = (data.recurringSeries || []).map((s) => {
      const st = String(s.status || 'active').toLowerCase();
      return `<div class="timetable-item">
        <div>
          <strong>${escapeHtml(s.title)} · ${escapeHtml(s.resourceLabel)} (${escapeHtml(s.frequency)})</strong>
          <small>${escapeHtml(s.activeCount)} active / ${escapeHtml((s.bookedDates || []).length)} booked · ${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)} starting ${escapeHtml(s.startDate)}</small>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <span class="status ${st === 'cancelled' ? 'status--busy' : ''}">${escapeHtml(s.status || 'active')}</span>
          ${st === 'active' ? `<button type="button" class="text-button" data-cancel-series="${escapeHtml(s.id)}">Cancel Series</button>` : ''}
        </div>
      </div>`;
    }).join('');

    return `${pageHeading('My Bookings & Requests', 'Manage classroom reservations, labs, recurring series, consultations, waitlists, events, and issue reports.')}
      ${blackoutBanner}
      <div class="section-title-row"><h2>Classroom reservations</h2><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;"><button type="button" class="button button--quiet" data-action="open-qr-scanner">Scan Room QR</button><a class="text-button" href="find-classroom.html">Reserve another room</a></div></div>
      <section class="panel" id="student-qr-scanner-panel" hidden style="margin-bottom:20px;">
        <div class="section-title-row"><div><h2>Room QR Check-In Scanner</h2><p class="panel-subtitle">Point your camera at the room QR poster or paste the scanned room link below.</p></div><button type="button" class="text-button" data-action="close-qr-scanner">Close</button></div>
        <div id="student-qr-camera-wrap" style="display:grid;gap:10px;max-width:460px;">
          <video id="student-qr-video" playsinline muted style="width:100%;border-radius:12px;background:#0f172a;max-height:240px;object-fit:cover;" hidden></video>
          <p id="student-qr-scan-status" class="muted" style="margin:0;">Initializing QR scanner…</p>
          <form id="student-qr-manual-form" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input class="input" type="text" name="qrUrl" placeholder="Paste room QR URL (room.html?id=...&qrToken=...)" aria-label="Room QR link" style="flex:1;min-width:220px;" />
            <button type="submit" class="button button--primary">Open Check-In</button>
          </form>
        </div>
      </section>
      <section class="panel" style="margin-bottom:20px;">${roomRows || emptyState('No classroom reservations yet', 'Use Find Free Classroom to search and reserve an available room.')}</section>
      <div class="section-title-row"><h2>Computer lab bookings &amp; requests</h2><a class="text-button" href="computer-labs.html#my-requests">Open lab portal</a></div>
      <section class="panel" style="margin-bottom:20px;">${rows || emptyState('No lab bookings or requests yet', 'Reserve an LPC PC or request an HPC session in Computer Labs.')}</section>
      <section class="panel" style="margin-bottom:20px;">
        <div class="section-title-row"><div><h2>Recurring Weekly Study / Club Series</h2><p class="panel-subtitle">Preview conflicts across every week and book an entire weekly or bi-weekly series at once.</p></div></div>
        <form id="student-recurring-form" class="request-form" style="margin-bottom:14px;">
          <label>Resource Type<select class="input" name="resourceKind"><option value="classroom">Classroom / Hall</option><option value="lab" ${lpcLabs.length ? '' : 'disabled'}>LPC Lab Workstation</option></select></label>
          <label data-recurring-room-group>Classroom / Hall<select class="input" name="classroomId">${roomSelectOpts}</select></label>
          <label data-recurring-lab-group hidden>LPC Laboratory<select class="input" name="labId">${lpcLabOpts}</select></label>
          <label data-recurring-lab-group hidden>Workstation<select class="input" name="computerId"></select></label>
          <label>Series Title<input class="input" type="text" name="title" maxlength="120" placeholder="e.g. Coding Club Weekly Meetup" required /></label>
          <label>Frequency<select class="input" name="frequency"><option value="weekly">Weekly (every 7 days)</option><option value="biweekly">Bi-Weekly (every 14 days)</option></select></label>
          <label>Start Date<input class="input" type="date" name="startDate" min="${escapeHtml(todayKey)}" value="${escapeHtml(todayKey)}" required /></label>
          <label>Weeks / Occurrences<input class="input" type="number" name="occurrences" min="2" max="12" value="4" required /></label>
          <label>Start Time<input class="input" type="time" name="startTime" value="15:00" required /></label>
          <label>End Time<input class="input" type="time" name="endTime" value="16:00" required /></label>
          <label class="form-wide" style="display:flex;align-items:center;gap:8px;grid-auto-flow:column;justify-content:start;">
            <input type="checkbox" name="skipConflicts" style="width:auto;" /> Skip conflicting dates and book remaining free dates automatically
          </label>
          <div class="form-wide" style="display:flex;gap:10px;flex-wrap:wrap;">
            <button type="button" id="student-recurring-preview-btn" class="button button--quiet">Preview All Dates</button>
            <button type="submit" class="button button--primary">Book Recurring Series</button>
          </div>
        </form>
        <div id="student-recurring-preview-root" style="margin-bottom:12px;"></div>
        ${seriesRows || ''}
      </section>
      <div class="section-title-row"><h2>Faculty office-hour appointments</h2><a class="text-button" href="find-teacher.html">Book with faculty</a></div>
      <section class="panel" style="margin-bottom:20px;">${apptRows || emptyState('No faculty appointments yet', 'Open Find a Teacher to view published office hours and request a meeting.')}</section>
      <div class="section-title-row"><h2>Resource Waitlist</h2></div>
      <section class="panel" style="margin-bottom:20px;">${waitlistRows || emptyState('Not waiting on any slots', 'Use Classroom Finder or Computer Labs to join a waitlist when a slot is occupied.')}</section>
      <section class="panel" style="margin-bottom:20px;">
        <div class="section-title-row"><div><h2>Seminar Hall / Multi-Day Event Booking</h2><p class="panel-subtitle">Request a hall or classroom for a workshop, club meeting, or multi-day event.</p></div></div>
        <form id="student-event-form" class="request-form" style="margin-bottom:14px;">
          <label>Event Title<input class="input" type="text" name="title" maxlength="140" placeholder="e.g. Coding Club Workshop" required /></label>
          <label>Classroom / Hall<select class="input" name="classroomId" required>${roomSelectOpts}</select></label>
          <label>Start Date<input class="input" type="date" name="startDate" min="${escapeHtml(todayKey)}" value="${escapeHtml(todayKey)}" required /></label>
          <label>End Date<input class="input" type="date" name="endDate" min="${escapeHtml(todayKey)}" value="${escapeHtml(todayKey)}" required /></label>
          <label>Start Time<input class="input" type="time" name="startTime" required /></label>
          <label>End Time<input class="input" type="time" name="endTime" required /></label>
          <label class="form-wide">Purpose<input class="input" type="text" name="purpose" maxlength="500" placeholder="Event details and expected attendees" required /></label>
          <div class="form-wide"><button type="submit" class="button button--primary">Request Event Booking</button></div>
        </form>
        ${eventRows || ''}
      </section>
      <section class="panel">
        <div class="section-title-row"><div><h2>Facility &amp; Equipment Issues</h2><p class="panel-subtitle">Report broken projectors, PCs, or room hardware to Campus Admin.</p></div></div>
        <form id="student-issue-form" class="request-form" style="margin-bottom:14px;">
          <label>Resource Type<select class="input" name="resourceKind"><option value="classroom">Classroom</option><option value="lab">Computer Lab</option><option value="other">Other</option></select></label>
          <label>Space<select class="input" name="resourceId"><option value="">General Campus</option>${roomSelectOpts}${labSelectOpts}</select></label>
          <label>Severity<select class="input" name="severity"><option value="medium">Medium</option><option value="high">High</option><option value="low">Low</option></select></label>
          <label>Title<input class="input" type="text" name="title" maxlength="140" placeholder="Short summary" required /></label>
          <label class="form-wide">Description<input class="input" type="text" name="description" maxlength="1000" placeholder="Describe what needs attention" required /></label>
          <div class="form-wide"><button type="submit" class="button button--primary">Submit Issue Ticket</button></div>
        </form>
        ${issueRows || ''}
      </section>`;
  }

  function notificationsView() {
    const notifications = data.notifications.map((item) => `<article class="notification-card ${item.read ? '' : 'is-unread'}">
      <span class="announcement-dot"></span><div class="notification-copy"><strong>${escapeHtml(item.title || 'Campus update')}</strong><p>${escapeHtml(item.message || item.summary || '')}</p><small>${escapeHtml(displayDate(item.createdAt))}</small></div>
      <div style="display:flex;gap:8px;align-items:center;">
        ${item.read ? '' : `<button class="text-button" data-read="${escapeHtml(item.id)}">Mark read</button>`}
        <button class="text-button" data-delete-notif="${escapeHtml(item.id)}">Delete</button>
      </div></article>`).join('');
    const announcements = data.announcements.map(announcementRow).join('');
    return `${pageHeading('Notifications', 'Important updates and messages for your student account.')}
      <div class="section-title-row"><h2>Your notifications</h2>${data.notifications.some((item) => !item.read) ? '<button class="text-button" data-action="mark-all-read">Mark all read</button>' : ''}</div>
      <section>${notifications || emptyState('You are all caught up', 'New account notifications will appear here.')}</section>
      <div class="section-title-row" style="margin-top:25px"><h2>Campus announcements</h2></div>
      <section class="panel announcement-list">${announcements || emptyState('No announcements published', 'Campus notices will appear here when they are added.')}</section>`;
  }

  function getMasterTimetableClasses() {
    const raw = (data.timetable || []).flatMap((e) =>
      typeof window.getTimetableClassGroups === 'function' ? window.getTimetableClassGroups(e) : [e.classOrSemester]
    );
    return typeof window.sortTimetableClassGroups === 'function'
      ? window.sortTimetableClassGroups(raw)
      : [...new Set(raw.filter(Boolean))];
  }

  function getFilteredMasterEntries() {
    const { classFilter, teacherId, classroomId } = masterTimetableState;
    const activeClassFilter = classFilter && classFilter !== '__all__' ? classFilter : '';
    return (data.timetable || []).filter((e) => {
      if (!e || e.active === false) return false;
      if (activeClassFilter && typeof window.getTimetableClassGroups === 'function' && !window.getTimetableClassGroups(e).includes(activeClassFilter)) return false;
      if (teacherId && !(typeof window.entryMatchesTimetableTeacher === 'function' ? window.entryMatchesTimetableTeacher(e, teacherId) : e.teacherId === teacherId)) return false;
      if (classroomId && e.classroomId !== classroomId) return false;
      return true;
    });
  }

  function masterTimetableView() {
    const classOptions = getMasterTimetableClasses();
    if (!masterTimetableState.classFilter && classOptions.length && !masterTimetableState.teacherId && !masterTimetableState.classroomId) {
      masterTimetableState.classFilter = classOptions[0];
    }
    const scheduledTeacherIds = new Set();
    (data.timetable || []).forEach((e) => {
      if (e.teacherId) scheduledTeacherIds.add(e.teacherId);
      if (Array.isArray(e.coTeacherIds)) e.coTeacherIds.forEach((id) => scheduledTeacherIds.add(id));
    });
    const teacherOptions = (data.teachers || [])
      .filter((t) => scheduledTeacherIds.has(t.id))
      .sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));

    const roomMap = new Map();
    (data.timetable || []).forEach((e) => {
      if (e.classroomId && !roomMap.has(e.classroomId)) {
        roomMap.set(e.classroomId, e.classroomNumber || e.classroomName || 'Room');
      }
    });
    const roomOptions = [...roomMap.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    const filtered = getFilteredMasterEntries();
    const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const sortedList = [...filtered].sort((a, b) =>
      dayOrder.indexOf(a.day) - dayOrder.indexOf(b.day) || String(a.startTime || '').localeCompare(String(b.startTime || ''))
    );

    const now = window.CampusLiveClock?.now?.() || new Date();
    const clockTime = window.CampusLiveClock?.formatClockTime?.(now) || now.toLocaleTimeString();
    const todayName = window.CampusLiveClock?.weekdayName?.(now) || '';
    const liveNowList = filtered.filter((e) => window.CampusLiveClock?.getClassStatus?.(e, now)?.state === 'live');
    const upcomingSoonList = filtered.filter((e) => window.CampusLiveClock?.getClassStatus?.(e, now)?.state === 'upcoming');
    const liveSummaryText = liveNowList.length
      ? `${liveNowList.map((e) => `${e.subjectName || e.subjectCode} (${e.classroomNumber || e.building || 'Session'})`).slice(0, 3).join(' · ')}${liveNowList.length > 3 ? ` +${liveNowList.length - 3} more` : ''}`
      : (upcomingSoonList.length
        ? `Next up: ${upcomingSoonList[0].subjectName || upcomingSoonList[0].subjectCode} at ${upcomingSoonList[0].startTime}`
        : `No classes in session right now (${todayName})`);

    const listBody = sortedList.length
      ? sortedList.map((e) => `<div class="timetable-item">
          <div>
            <strong>${escapeHtml(e.day)} · ${escapeHtml(e.subjectName || 'Class')}${e.subjectCode && e.subjectCode !== e.subjectName ? ` (${escapeHtml(e.subjectCode)})` : ''}</strong>
            <small>${escapeHtml([
              [e.classOrSemester, e.section].filter(Boolean).join(' · '),
              e.teacherNames || e.teacherName || '',
              [e.building, e.classroomNumber].filter(Boolean).join(' · '),
            ].filter(Boolean).join(' · '))}</small>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            ${liveStatusPill(e)}
            <span class="timetable-time">${escapeHtml(e.startTime)}–${escapeHtml(e.endTime)}</span>
          </div>
        </div>`).join('')
      : emptyState('No matching classes', 'Try clearing one of the filters to see more scheduled slots.');

    return `${pageHeading(
      'Master Timetable',
      'Centre for Artificial Intelligence · Session: July–Dec. 2026 (W.E.F 28.07.2026)',
      filtered.length ? '<button type="button" class="button button--quiet" data-export-master-tt>Export .ics</button>' : ''
    )}
      <section class="panel" style="margin-bottom:20px;">
        <div class="tt-live-banner">
          <span class="live-status-pill ${liveNowList.length ? 'is-live' : (upcomingSoonList.length ? 'is-upcoming' : 'is-scheduled')}">${liveNowList.length ? `● ${liveNowList.length} live now` : (upcomingSoonList.length ? 'Starting soon' : 'Idle right now')} · ${escapeHtml(clockTime)}</span>
          <span>${escapeHtml(liveSummaryText)}</span>
        </div>
        <div class="request-form" style="grid-template-columns:repeat(auto-fit,minmax(175px,1fr));margin-bottom:14px;">
          <label>Branch &amp; Semester
            <select class="input" id="master-tt-class">
              <option value="__all__"${masterTimetableState.classFilter === '__all__' ? ' selected' : ''}>All Branches &amp; Semesters</option>
              ${classOptions.map((c) => `<option value="${escapeHtml(c)}"${masterTimetableState.classFilter === c ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('')}
            </select>
          </label>
          <label>Faculty
            <select class="input" id="master-tt-teacher">
              <option value="">All Faculty</option>
              ${teacherOptions.map((t) => `<option value="${escapeHtml(t.id)}"${masterTimetableState.teacherId === t.id ? ' selected' : ''}>${escapeHtml(t.fullName)}</option>`).join('')}
            </select>
          </label>
          <label>Room / Venue
            <select class="input" id="master-tt-room">
              <option value="">All Rooms</option>
              ${roomOptions.map(([id, label]) => `<option value="${escapeHtml(id)}"${masterTimetableState.classroomId === id ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}
            </select>
          </label>
          <label>View Mode
            <select class="input" id="master-tt-mode">
              <option value="grid"${masterTimetableState.mode === 'grid' ? ' selected' : ''}>Weekly Grid</option>
              <option value="list"${masterTimetableState.mode === 'list' ? ' selected' : ''}>List View</option>
            </select>
          </label>
        </div>
        ${masterTimetableState.mode === 'grid'
          ? '<div id="student-master-tt-grid"></div>'
          : `<div>${listBody}</div>`}
      </section>`;
  }

  function mapView() {
    return `${pageHeading('Campus Map', 'Official interactive campus map of MITS Gwalior (UniMap) for students and faculty.')}
      <div id="student-campus-map-root"></div>`;
  }

  function developerView() {
    return `${pageHeading('Meet the Developer', 'Built and architected by Puneet Kumar Singh.')}
      <div id="student-developer-root"></div>`;
  }

  function profileView() {
    const profile = data.profile;
    return `${pageHeading('My Profile', 'Update your student profile details or manage your account password.')}
      <section class="panel" style="margin-bottom:20px;">
        <div class="section-title-row">
          <div><h2>Student information</h2><p class="panel-subtitle">Student ID and email stay linked to your campus account.</p></div>
          <span class="read-only">${escapeHtml(profile.studentId || 'Student')}</span>
        </div>
        <div class="profile-grid" style="margin-bottom:18px;">
          <div class="profile-field"><small>Student ID</small><strong>${escapeHtml(profile.studentId || 'Not assigned')}</strong></div>
          <div class="profile-field"><small>Campus email</small><strong>${escapeHtml(profile.email || 'Not listed')}</strong></div>
        </div>
        <form id="student-profile-form" class="request-form">
          <label>Full name<input class="input" type="text" name="fullName" maxlength="120" value="${escapeHtml(profile.fullName || '')}" required /></label>
          <label>Department<input class="input" type="text" name="department" maxlength="80" placeholder="e.g. CSE / AI" value="${escapeHtml(profile.department || '')}" /></label>
          <label>Program<input class="input" type="text" name="program" maxlength="100" placeholder="e.g. B.Tech" value="${escapeHtml(profile.program || '')}" /></label>
          <label>Year / semester<input class="input" type="text" name="semester" maxlength="40" placeholder="e.g. 5th Semester" value="${escapeHtml(profile.semester || '')}" /></label>
          <label>Section<input class="input" type="text" name="section" maxlength="20" placeholder="e.g. A" value="${escapeHtml(profile.section || '')}" /></label>
          <label>Phone<input class="input" type="tel" name="phone" maxlength="30" placeholder="Optional phone number" value="${escapeHtml(profile.phone || '')}" /></label>
          <div class="form-wide"><button type="submit" class="button button--primary">Save profile</button></div>
        </form>
      </section>
      <section class="panel">
        <div class="section-title-row">
          <div><h2>${profile.hasPassword ? 'Change password' : 'Set account password'}</h2><p class="panel-subtitle">${profile.hasPassword ? 'Update your existing password (at least 8 characters).' : 'Set a password (at least 8 characters) to sign in with your campus email and password.'}</p></div>
        </div>
        <form id="student-password-form" class="request-form">
          ${profile.hasPassword ? '<label>Current password<input class="input" type="password" name="currentPassword" required /></label>' : ''}
          <label>New password<input class="input" type="password" name="newPassword" minlength="8" maxlength="128" required /></label>
          <div class="form-wide"><button type="submit" class="button button--primary">${profile.hasPassword ? 'Update password' : 'Set password'}</button></div>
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
    const renderers = {
      dashboard, timetable: masterTimetableView, teachers: teachersView, availability: availabilityView, classrooms: classroomsView,
      resources: resourcesView, labs: labsView, requests: requestsView, map: mapView, notifications: notificationsView, profile: profileView, developer: developerView
    };
    page.innerHTML = renderers[activeView]();
    if (activeView === 'timetable' && masterTimetableState.mode === 'grid' && typeof window.renderTimetableGrid === 'function') {
      window.renderTimetableGrid(document.getElementById('student-master-tt-grid'), {
        entries: data.timetable || [],
        teachers: data.teachers || [],
        mode: 'grid',
        filterClass: masterTimetableState.classFilter === '__all__' ? '' : masterTimetableState.classFilter,
        filterTeacherId: masterTimetableState.teacherId,
        filterClassroomId: masterTimetableState.classroomId,
      });
    }
    if (activeView === 'map' && typeof window.renderCampusMap === 'function') {
      window.renderCampusMap(document.getElementById('student-campus-map-root'), {
        portal: 'student',
        showFullPageLink: true,
      });
    }
    if (activeView === 'requests') {
      syncRecurringResourceFields();
    }
    if (activeView === 'developer' && typeof window.renderDeveloperProfile === 'function') {
      window.renderDeveloperProfile(document.getElementById('student-developer-root'), {
        portal: 'student',
        userName: data.profile.fullName || '',
        userEmail: data.profile.email || '',
        onCopy: showToast,
      });
    }
  }

  function syncRecurringResourceFields() {
    const form = document.getElementById('student-recurring-form');
    if (!form) return;
    const kind = form.elements.resourceKind?.value || 'classroom';
    const roomGroup = form.querySelector('[data-recurring-room-group]');
    const labGroups = form.querySelectorAll('[data-recurring-lab-group]');
    if (roomGroup) roomGroup.hidden = kind !== 'classroom';
    labGroups.forEach((g) => { g.hidden = kind !== 'lab'; });

    if (kind === 'lab' && form.elements.labId && form.elements.computerId) {
      const lab = (data.labs || []).find((l) => l.id === form.elements.labId.value);
      const pcs = (Array.isArray(lab?.computers) ? lab.computers : []).filter((p) => p && p.active !== false);
      form.elements.computerId.innerHTML = pcs.length
        ? pcs.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name || p.label || p.id)}</option>`).join('')
        : '<option value="">No active PCs</option>';
    }
  }

  function getRecurringPayload(form) {
    const raw = Object.fromEntries(new FormData(form));
    return {
      ...raw,
      occurrences: Number(raw.occurrences),
      skipConflicts: Boolean(form.elements.skipConflicts?.checked),
    };
  }

  function runStudentSmartAsk(query) {
    const resultsEl = document.getElementById('student-smart-ask-results');
    if (window.CampusSmartAsk?.run) {
      window.CampusSmartAsk.run(query, resultsEl, {
        portal: 'student',
        onSelectTeacher: (tid) => openTeacher(tid),
        onNavigate: (view) => setView(view),
        onBooked: async () => { await loadDashboard(); },
        showToast,
      });
    }
  }

  function getRecentTeacherIds() {
    try {
      return JSON.parse(localStorage.getItem('campusspace.recentTeachers') || '[]');
    } catch (error) {
      console.warn('Could not read recently viewed teachers:', error);
      return [];
    }
  }

  async function openTeacher(id) {
    const teacher = teacherById(id);
    if (!teacher) return;
    selectedTeacherId = id;
    try {
      localStorage.setItem('campusspace.recentTeachers', JSON.stringify([id, ...getRecentTeacherIds().filter((recentId) => recentId !== id)].slice(0, 5)));
    } catch (error) {
      console.warn('Could not save recently viewed teachers:', error);
    }
    teacherSlotsState.teacherId = id;
    teacherSlotsState.loading = true;
    teacherSlotsState.slots = [];
    teacherSlotsState.error = '';
    activeView = 'teachers';
    render();
    page.focus();
    try {
      const slotRes = await requestJson(`/api/student/faculty/${encodeURIComponent(id)}/slots`);
      if (teacherSlotsState.teacherId === id) {
        teacherSlotsState.slots = Array.isArray(slotRes.slots) ? slotRes.slots : [];
        teacherSlotsState.loading = false;
        if (selectedTeacherId === id && activeView === 'teachers') render();
      }
    } catch (err) {
      if (teacherSlotsState.teacherId === id) {
        teacherSlotsState.error = err.message || 'Could not load consultation slots.';
        teacherSlotsState.loading = false;
        if (selectedTeacherId === id && activeView === 'teachers') render();
      }
    }
  }

  function setView(view) {
    if (!views[view]) return;
    activeView = view;
    selectedTeacherId = null;
    if (view === 'teachers') searchTerm = '';
    render();
    closeMenu();
    page.focus();
  }

  function closeMenu() {
    document.getElementById('sidebar').classList.remove('is-open');
    document.getElementById('backdrop').hidden = true;
    document.getElementById('menu-button').setAttribute('aria-expanded', 'false');
  }

  async function loadDashboard() {
    try {
      data = await requestJson('/api/student/dashboard');
      loginScreen.hidden = true;
      appShell.hidden = false;
      render();
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        showLogin(error.status === 403 ? 'This account does not have student portal access.' : '');
      } else {
        showLogin('CampusSpace could not load data from the server. Please try again in a moment.');
        console.error('Unable to load student dashboard:', error);
      }
    }
  }

  async function refreshLiveNotifications() {
    const previousIds = new Set((data?.notifications || []).map((item) => item.id));
    const result = await requestJson('/api/student/notifications');
    if (!data) return;
    data.notifications = result.notifications || [];
    updateHeader();
    if (activeView === 'notifications' || activeView === 'dashboard') render();

    const newest = data.notifications.find((item) => !previousIds.has(item.id));
    if (newest) showToast(newest.title || 'New campus notification');
  }

  async function completeStudentLogin(result) {
    if (result.role !== 'student') {
      await requestJson('/api/logout', { method: 'POST' });
      throw new Error('Please sign in with a student account.');
    }
    const next = new URLSearchParams(window.location.search).get('next');
    if (['find-classroom.html', 'find-teacher.html', 'computer-labs.html', 'find-resource.html'].includes(next)) {
      window.location.assign(next);
      return;
    }
    await loadDashboard();
    if (window.CampusLive?.subscribe) {
      window.CampusLive.subscribe('notification', (payload) => {
        if (payload?.source === 'poll') {
          refreshLiveNotifications().catch((error) => console.error('Unable to refresh student notifications:', error));
          return;
        }
        if (data && payload?.notification) {
          data.notifications = [payload.notification, ...(data.notifications || []).filter((n) => n.id !== payload.notification.id)];
          updateHeader();
          if (activeView === 'notifications' || activeView === 'dashboard') render();
          showToast(payload.notification.title || 'New campus notification');
        }
      });
    }
  }

  document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const msgEl = document.getElementById('login-message');
    button.disabled = true;
    msgEl.classList.remove('is-success');
    msgEl.textContent = '';
    try {
      const credentials = Object.fromEntries(new FormData(form));
      const result = await requestJson('/api/login', { method: 'POST', body: JSON.stringify(credentials) });
      form.reset();
      await completeStudentLogin(result);
    } catch (error) {
      msgEl.textContent = error.message || 'Sign in failed. Check your campus email and password.';
    } finally {
      button.disabled = false;
    }
  });

  if (typeof window.initEmailPasswordAuth === 'function') {
    authUi = window.initEmailPasswordAuth({
      portal: 'student',
      onSuccess: async (result) => {
        await completeStudentLogin(result);
      },
    });
  }

  document.getElementById('logout-button').addEventListener('click', async () => {
    try {
      window.CampusLive?.disconnect();
      await requestJson('/api/logout', { method: 'POST' });
      data = null;
      showLogin('You have been logged out.');
    } catch (error) {
      showToast(error.message || 'Could not log out. Please try again.');
    }
  });

  document.querySelector('.navigation').addEventListener('click', (event) => {
    const item = event.target.closest('[data-view]');
    if (item) setView(item.dataset.view);
  });

  page.addEventListener('click', async (event) => {
    const nav = event.target.closest('[data-go]');
    if (nav) return setView(nav.dataset.go);
    const teacher = event.target.closest('[data-teacher]');
    if (teacher) return openTeacher(teacher.dataset.teacher);
    const checkinPairBtn = event.target.closest('[data-checkin-booking]');
    if (checkinPairBtn) {
      const [kind, bookingId] = String(checkinPairBtn.dataset.checkinBooking || '').split(':');
      checkinPairBtn.disabled = true;
      try {
        const res = await requestJson('/api/bookings/check-in', {
          method: 'POST',
          body: JSON.stringify({ kind, bookingId }),
        });
        const list = kind === 'lab' ? data.requests : data.classroomReservations;
        const found = (list || []).find((x) => x.id === bookingId);
        if (found) found.checkedInAt = new Date().toISOString();
        showToast(res.message || 'Checked in.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not check in yet.');
        checkinPairBtn.disabled = false;
      }
      return;
    }

    const claimWaitBtn = event.target.closest('[data-claim-waitlist]');
    if (claimWaitBtn) {
      claimWaitBtn.disabled = true;
      try {
        const res = await requestJson(`/api/student/waitlist/${encodeURIComponent(claimWaitBtn.dataset.claimWaitlist)}/claim`, { method: 'POST' });
        showToast(res.message || 'Priority waitlist slot claimed!');
        await loadDashboard();
      } catch (err) {
        showToast(err.message || 'Could not claim waitlist slot.');
        claimWaitBtn.disabled = false;
      }
      return;
    }

    const declineWaitBtn = event.target.closest('[data-decline-waitlist]');
    if (declineWaitBtn) {
      declineWaitBtn.disabled = true;
      try {
        const res = await requestJson(`/api/student/waitlist/${encodeURIComponent(declineWaitBtn.dataset.declineWaitlist)}/decline`, { method: 'POST' });
        data.waitlist = (data.waitlist || []).filter((w) => w.id !== declineWaitBtn.dataset.declineWaitlist);
        showToast(res.message || 'Priority hold declined.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not decline hold.');
        declineWaitBtn.disabled = false;
      }
      return;
    }

    const leaveWaitBtn = event.target.closest('[data-leave-waitlist]');
    if (leaveWaitBtn) {
      leaveWaitBtn.disabled = true;
      try {
        await requestJson(`/api/student/waitlist/${encodeURIComponent(leaveWaitBtn.dataset.leaveWaitlist)}`, { method: 'DELETE' });
        data.waitlist = (data.waitlist || []).filter((w) => w.id !== leaveWaitBtn.dataset.leaveWaitlist);
        showToast('Removed from waitlist.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not update waitlist.');
        leaveWaitBtn.disabled = false;
      }
      return;
    }

    const cancelEventBtn = event.target.closest('[data-cancel-event]');
    if (cancelEventBtn) {
      cancelEventBtn.disabled = true;
      try {
        await requestJson(`/api/event-requests/${encodeURIComponent(cancelEventBtn.dataset.cancelEvent)}`, { method: 'DELETE' });
        data.eventRequests = (data.eventRequests || []).filter((e) => e.id !== cancelEventBtn.dataset.cancelEvent);
        showToast('Event request cancelled.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not cancel event.');
        cancelEventBtn.disabled = false;
      }
      return;
    }

    const smartChip = event.target.closest('.smart-ask-example[data-smart-prompt]');
    if (smartChip) {
      const prompt = smartChip.dataset.smartPrompt || '';
      const input = document.getElementById('global-search');
      if (input) input.value = prompt;
      searchTerm = prompt;
      runStudentSmartAsk(prompt);
      return;
    }

    const previewRecBtn = event.target.closest('#student-recurring-preview-btn');
    if (previewRecBtn) {
      const form = document.getElementById('student-recurring-form');
      const root = document.getElementById('student-recurring-preview-root');
      if (!form || !root) return;
      previewRecBtn.disabled = true;
      root.innerHTML = '<p class="muted">Checking every week against timetables, blackouts, maintenance, and reservations…</p>';
      try {
        const res = await requestJson('/api/student/recurring-bookings/preview', {
          method: 'POST',
          body: JSON.stringify(getRecurringPayload(form)),
        });
        root.innerHTML = `
          <p style="margin:0 0 6px;font-weight:700;">Preview for ${escapeHtml(res.target?.resourceLabel)}: ${res.availableCount} free, ${res.conflictCount} conflict(s)</p>
          <div class="recurring-preview-grid">${(res.schedule || []).map((item) => `
            <div class="recurring-preview-item ${item.status === 'available' ? 'is-ok' : 'is-conflict'}">
              <strong>${item.status === 'available' ? '✓' : '✕'} ${escapeHtml(item.date)} (${escapeHtml(item.weekday)})</strong>
              <span>${escapeHtml(item.reason)}</span>
            </div>`).join('')}</div>`;
      } catch (err) {
        root.innerHTML = `<p class="message--error">${escapeHtml(err.message || 'Could not preview recurring schedule.')}</p>`;
      } finally {
        previewRecBtn.disabled = false;
      }
      return;
    }

    const cancelSeriesBtn = event.target.closest('[data-cancel-series]');
    if (cancelSeriesBtn) {
      if (!window.confirm('Cancel all upcoming occurrences in this recurring series?')) return;
      cancelSeriesBtn.disabled = true;
      try {
        const res = await requestJson(`/api/student/recurring-bookings/${encodeURIComponent(cancelSeriesBtn.dataset.cancelSeries)}`, { method: 'DELETE' });
        showToast(res.message || 'Recurring series cancelled.');
        await loadDashboard();
      } catch (err) {
        showToast(err.message || 'Could not cancel recurring series.');
        cancelSeriesBtn.disabled = false;
      }
      return;
    }

    if (event.target.closest('[data-action="open-qr-scanner"]')) {
      openStudentQrScanner();
      return;
    }

    if (event.target.closest('[data-action="close-qr-scanner"]')) {
      stopStudentQrScanner();
      const panel = document.getElementById('student-qr-scanner-panel');
      if (panel) panel.hidden = true;
      return;
    }

    if (event.target.closest('[data-action="enable-push"]')) {
      const perm = await window.CampusLive?.enableBrowserNotifications();
      const msg = perm?.granted
        ? (perm.webPush ? 'Desktop & Web Push alerts enabled!' : 'Desktop alerts enabled!')
        : `Notification permission: ${perm?.status || 'unavailable'}`;
      showToast(msg);
      return;
    }

    if (event.target.closest('[data-action="logout-all"]')) {
      if (!window.confirm('Sign out across all browsers and devices?')) return;
      try {
        window.CampusLive?.disconnect();
        await requestJson('/api/auth/logout-all', { method: 'POST' });
        data = null;
        showLogin('All active sessions have been signed out.');
      } catch (err) {
        showToast(err.message || 'Could not sign out other sessions.');
      }
      return;
    }

    if (event.target.closest('[data-action="back-teachers"]')) {
      selectedTeacherId = null;
      render();
      return;
    }

    const pickSlotBtn = event.target.closest('[data-pick-slot]');
    if (pickSlotBtn) {
      const form = document.getElementById('student-appointment-form');
      if (form) {
        form.elements.availabilityId.value = pickSlotBtn.dataset.pickSlot || '';
        form.elements.date.value = pickSlotBtn.dataset.slotDate || '';
        form.elements.startTime.value = pickSlotBtn.dataset.slotStart || '';
        form.elements.endTime.value = pickSlotBtn.dataset.slotEnd || '';
        form.elements.purpose?.focus();
      }
      return;
    }

    const exportMasterBtn = event.target.closest('[data-export-master-tt]');
    if (exportMasterBtn) {
      const entries = getFilteredMasterEntries();
      if (entries.length) {
        const slug = (masterTimetableState.classFilter && masterTimetableState.classFilter !== '__all__' ? masterTimetableState.classFilter : 'master-timetable')
          .toLowerCase().replace(/[^a-z0-9]+/g, '-');
        window.CampusCalendar?.downloadWeeklyTimetable(entries, `${slug}.ics`);
        showToast('Weekly timetable exported (.ics).');
      }
      return;
    }

    const exportTtBtn = event.target.closest('[data-export-teacher-tt]');
    if (exportTtBtn) {
      const tid = exportTtBtn.dataset.exportTeacherTt;
      const teacher = teacherById(tid);
      const entries = (data.timetable || []).filter((e) =>
        typeof window.entryMatchesTimetableTeacher === 'function' ? window.entryMatchesTimetableTeacher(e, tid) : e.teacherId === tid
      ).map((e) => ({
        ...e,
        teacherName: e.teacherNames || teacher?.fullName || '',
      }));
      if (entries.length) {
        window.CampusCalendar?.downloadWeeklyTimetable(entries, `${(teacher?.fullName || 'faculty').toLowerCase().replace(/\s+/g, '-')}-timetable.ics`);
        showToast('Weekly timetable exported (.ics).');
      }
      return;
    }

    const icsRoomBtn = event.target.closest('[data-ics-room]');
    if (icsRoomBtn) {
      const item = (data.classroomReservations || []).find((r) => r.id === icsRoomBtn.dataset.icsRoom);
      if (item) {
        window.CampusCalendar?.downloadEvent({
          uid: `room-${item.id}@campusspace`,
          title: `Classroom Reservation: ${item.roomName || item.roomNumber || 'Room'}`,
          location: [item.building, item.roomName || item.roomNumber].filter(Boolean).join(' · '),
          date: item.date,
          startTime: item.startTime,
          endTime: item.endTime,
        }, `classroom-${item.date}.ics`);
      }
      return;
    }

    const icsLabBtn = event.target.closest('[data-ics-lab]');
    if (icsLabBtn) {
      const item = (data.requests || []).find((r) => r.id === icsLabBtn.dataset.icsLab);
      if (item && item.startTime && item.endTime) {
        window.CampusCalendar?.downloadEvent({
          uid: `lab-${item.id}@campusspace`,
          title: `Lab Slot: ${item.labName || 'Computer Lab'}`,
          description: item.purpose || '',
          location: [item.labName, item.computerName].filter(Boolean).join(' · '),
          date: item.date,
          startTime: item.startTime,
          endTime: item.endTime,
        }, `lab-${item.date}.ics`);
      }
      return;
    }

    const icsApptBtn = event.target.closest('[data-ics-appt]');
    if (icsApptBtn) {
      const item = (data.appointments || []).find((a) => a.id === icsApptBtn.dataset.icsAppt);
      if (item) {
        window.CampusCalendar?.downloadEvent({
          uid: `appt-${item.id}@campusspace`,
          title: `Office-Hour Meeting: ${item.teacherName || 'Faculty'}`,
          description: item.purpose || '',
          location: item.location || 'Faculty Office',
          date: item.date,
          startTime: item.startTime,
          endTime: item.endTime,
        }, `appointment-${item.date}.ics`);
      }
      return;
    }

    const cancelApptBtn = event.target.closest('[data-cancel-appt]');
    if (cancelApptBtn) {
      if (!window.confirm('Cancel this consultation appointment?')) return;
      cancelApptBtn.disabled = true;
      try {
        await requestJson(`/api/student/appointments/${encodeURIComponent(cancelApptBtn.dataset.cancelAppt)}`, { method: 'DELETE' });
        const item = (data.appointments || []).find((a) => a.id === cancelApptBtn.dataset.cancelAppt);
        if (item) { item.status = 'cancelled'; item.active = false; }
        showToast('Consultation appointment cancelled.');
        render();
      } catch (error) {
        showToast(error.message || 'Could not cancel appointment.');
        cancelApptBtn.disabled = false;
      }
      return;
    }
    const cancelRoomBtn = event.target.closest('[data-cancel-room]');
    if (cancelRoomBtn) {
      if (!window.confirm('Cancel this classroom reservation?')) return;
      cancelRoomBtn.disabled = true;
      try {
        await requestJson(`/api/student/classroom-reservations/${encodeURIComponent(cancelRoomBtn.dataset.cancelRoom)}`, { method: 'DELETE' });
        const item = (data.classroomReservations || []).find((r) => r.id === cancelRoomBtn.dataset.cancelRoom);
        if (item) { item.status = 'cancelled'; item.active = false; }
        showToast('Classroom reservation cancelled.');
        render();
      } catch (error) {
        showToast(error.message || 'Could not cancel reservation.');
        cancelRoomBtn.disabled = false;
      }
      return;
    }

    const cancelLabBtn = event.target.closest('[data-cancel-lab]');
    if (cancelLabBtn) {
      if (!window.confirm('Cancel this lab booking/request?')) return;
      cancelLabBtn.disabled = true;
      try {
        await requestJson(`/api/student/computer-lab-bookings/${encodeURIComponent(cancelLabBtn.dataset.cancelLab)}`, { method: 'DELETE' });
        const item = (data.requests || []).find((r) => r.id === cancelLabBtn.dataset.cancelLab);
        if (item) { item.status = 'cancelled'; item.active = false; }
        showToast('Lab booking cancelled.');
        render();
      } catch (error) {
        showToast(error.message || 'Could not cancel lab booking.');
        cancelLabBtn.disabled = false;
      }
      return;
    }

    const delNotif = event.target.closest('[data-delete-notif]');
    if (delNotif) {
      try {
        await requestJson(`/api/student/notifications/${encodeURIComponent(delNotif.dataset.deleteNotif)}`, { method: 'DELETE' });
        data.notifications = data.notifications.filter((item) => item.id !== delNotif.dataset.deleteNotif);
        showToast('Notification deleted.');
        render();
      } catch (error) {
        showToast(error.message || 'Could not delete notification.');
      }
      return;
    }

    const mark = event.target.closest('[data-read]');
    if (mark) {
      try {
        await requestJson(`/api/student/notifications/${encodeURIComponent(mark.dataset.read)}`, {
          method: 'PATCH', body: JSON.stringify({ read: true })
        });
        const notification = data.notifications.find((item) => item.id === mark.dataset.read);
        if (notification) notification.read = true;
        render();
      } catch (error) {
        showToast(error.message || 'Could not update notification.');
      }
      return;
    }
    if (event.target.closest('[data-action="mark-all-read"]')) {
      try {
        await requestJson('/api/student/notifications/read-all', { method: 'PATCH' });
        data.notifications.forEach((item) => { item.read = true; });
        render();
      } catch (error) {
        showToast(error.message || 'Could not update notifications.');
      }
    }
  });

  page.addEventListener('keydown', (event) => {
    const teacher = event.target.closest('[data-teacher][role="button"]');
    if (teacher && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openTeacher(teacher.dataset.teacher);
    }
  });

  page.addEventListener('input', (event) => {
    if (event.target.id === 'teacher-search') {
      const position = event.target.selectionStart;
      searchTerm = event.target.value;
      render();
      const input = document.getElementById('teacher-search');
      input.focus();
      input.setSelectionRange(position, position);
    }
  });

  page.addEventListener('change', (event) => {
    if (event.target.id === 'master-tt-class') {
      masterTimetableState.classFilter = event.target.value;
      render();
      return;
    }
    if (event.target.id === 'master-tt-teacher') {
      masterTimetableState.teacherId = event.target.value;
      render();
      return;
    }
    if (event.target.id === 'master-tt-room') {
      masterTimetableState.classroomId = event.target.value;
      render();
      return;
    }
    if (event.target.id === 'master-tt-mode') {
      masterTimetableState.mode = event.target.value;
      render();
      return;
    }
    if (event.target.closest('#student-recurring-form') && ['resourceKind', 'labId'].includes(event.target.name)) {
      syncRecurringResourceFields();
    }
  });

  page.addEventListener('submit', async (event) => {
    if (event.target.id === 'global-search-form') {
      event.preventDefault();
      searchTerm = document.getElementById('global-search').value.trim();
      if (!searchTerm) return;
      runStudentSmartAsk(searchTerm);
      return;
    }
    if (event.target.id === 'student-recurring-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const res = await requestJson('/api/student/recurring-bookings', {
          method: 'POST',
          body: JSON.stringify(getRecurringPayload(form)),
        });
        showToast(res.message || 'Recurring booking series confirmed!');
        await loadDashboard();
      } catch (err) {
        showToast(err.message || 'Could not book recurring series.');
        submit.disabled = false;
      }
      return;
    }
    if (event.target.id === 'lab-request-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      const values = Object.fromEntries(new FormData(form));
      try {
        const created = await requestJson('/api/student/lab-requests', { method: 'POST', body: JSON.stringify(values) });
        data.requests.unshift(created);
        showToast('Your lab request has been sent.');
        setView('requests');
      } catch (error) {
        showToast(error.message || 'Could not send your lab request.');
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'student-appointment-form') {
      event.preventDefault();
      if (!selectedTeacherId) return;
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      const values = Object.fromEntries(new FormData(form));
      values.teacherId = selectedTeacherId;
      try {
        const created = await requestJson('/api/student/appointments', { method: 'POST', body: JSON.stringify(values) });
        if (!Array.isArray(data.appointments)) data.appointments = [];
        if (created.appointment) data.appointments.unshift(created.appointment);
        showToast(created.message || 'Consultation request sent.');
        setView('requests');
      } catch (error) {
        showToast(error.message || 'Could not submit appointment request.');
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'student-profile-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const res = await requestJson('/api/student/profile', {
          method: 'PATCH',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        data.profile = { ...data.profile, ...(res.profile || {}) };
        showToast(res.message || 'Profile saved.');
        render();
      } catch (error) {
        showToast(error.message || 'Could not update profile.');
      } finally {
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'student-event-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const res = await requestJson('/api/event-requests', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        if (!Array.isArray(data.eventRequests)) data.eventRequests = [];
        if (res.event) data.eventRequests.unshift(res.event);
        showToast(res.message || 'Event booking request submitted.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not submit event request.');
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'student-issue-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const res = await requestJson('/api/issues', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        if (!Array.isArray(data.issues)) data.issues = [];
        if (res.issue) data.issues.unshift(res.issue);
        showToast(res.message || 'Issue ticket submitted.');
        render();
      } catch (err) {
        showToast(err.message || 'Could not submit issue.');
        submit.disabled = false;
      }
      return;
    }

    if (event.target.id === 'student-qr-manual-form') {
      event.preventDefault();
      const raw = String(new FormData(event.target).get('qrUrl') || '').trim();
      if (!handleScannedQrTarget(raw)) {
        showToast('Enter a valid CampusSpace room QR link (room.html?id=...).');
      }
      return;
    }

    if (event.target.id === 'student-password-form') {
      event.preventDefault();
      const form = event.target;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const res = await requestJson('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(new FormData(form))),
        });
        data.profile.hasPassword = true;
        form.reset();
        showToast(res.message || 'Password updated successfully.');
        render();
      } catch (error) {
        showToast(error.message || 'Could not update password.');
        submit.disabled = false;
      }
    }
  });

  document.getElementById('menu-button').addEventListener('click', () => {
    const sidebar = document.getElementById('sidebar');
    const open = !sidebar.classList.contains('is-open');
    sidebar.classList.toggle('is-open', open);
    document.getElementById('backdrop').hidden = !open;
    document.getElementById('menu-button').setAttribute('aria-expanded', String(open));
  });
  document.getElementById('backdrop').addEventListener('click', closeMenu);

  let qrStream = null;
  let qrScanRaf = null;

  function stopStudentQrScanner() {
    if (qrScanRaf) {
      window.cancelAnimationFrame(qrScanRaf);
      qrScanRaf = null;
    }
    if (qrStream) {
      qrStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
      qrStream = null;
    }
    const videoEl = document.getElementById('student-qr-video');
    if (videoEl) {
      videoEl.srcObject = null;
      videoEl.hidden = true;
    }
  }

  function handleScannedQrTarget(rawValue) {
    const clean = String(rawValue || '').trim();
    if (!clean) return false;
    try {
      const parsed = new URL(clean, window.location.origin);
      if (parsed.origin !== window.location.origin) return false;
      if (!/room\.html$/i.test(parsed.pathname)) return false;
      const roomId = parsed.searchParams.get('id') || parsed.searchParams.get('classroomId') || parsed.searchParams.get('labId');
      if (!roomId) return false;
      stopStudentQrScanner();
      window.location.assign(`${parsed.pathname}${parsed.search}`);
      return true;
    } catch {
      return false;
    }
  }

  async function openStudentQrScanner() {
    const panel = document.getElementById('student-qr-scanner-panel');
    const statusEl = document.getElementById('student-qr-scan-status');
    const videoEl = document.getElementById('student-qr-video');
    if (!panel) return;
    panel.hidden = false;
    stopStudentQrScanner();

    if (!navigator.mediaDevices?.getUserMedia || typeof window.BarcodeDetector !== 'function') {
      if (statusEl) {
        statusEl.textContent = 'Camera QR detection is unavailable in this browser—paste the room QR link below to verify check-in.';
      }
      return;
    }
    try {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      qrStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (videoEl) {
        videoEl.srcObject = qrStream;
        videoEl.hidden = false;
        await videoEl.play();
      }
      if (statusEl) statusEl.textContent = 'Point your camera at the room QR poster…';
      const scanFrame = async () => {
        if (!qrStream || !videoEl || videoEl.hidden) return;
        try {
          const codes = await detector.detect(videoEl);
          for (const code of codes) {
            if (code?.rawValue && handleScannedQrTarget(code.rawValue)) {
              return;
            }
          }
        } catch (_) {}
        qrScanRaf = window.requestAnimationFrame(scanFrame);
      };
      qrScanRaf = window.requestAnimationFrame(scanFrame);
    } catch {
      if (statusEl) {
        statusEl.textContent = 'Camera access was denied or unavailable—paste the room QR link below instead.';
      }
    }
  }

  window.addEventListener('campusspace:clock-minute', () => {
    if (!data || !['dashboard', 'timetable', 'teachers', 'availability', 'classrooms'].includes(activeView)) return;
    const focused = document.activeElement;
    if (focused && page.contains(focused) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName)) return;
    render();
  });

  loadDashboard();
})();
