// frontend/calendar-export.js — RFC 5545 .ics calendar export helper
(() => {
  const WEEKDAY_MAP = {
    Monday: { rrule: 'MO', dayIndex: 1 },
    Tuesday: { rrule: 'TU', dayIndex: 2 },
    Wednesday: { rrule: 'WE', dayIndex: 3 },
    Thursday: { rrule: 'TH', dayIndex: 4 },
    Friday: { rrule: 'FR', dayIndex: 5 },
    Saturday: { rrule: 'SA', dayIndex: 6 },
    Sunday: { rrule: 'SU', dayIndex: 0 },
  };

  function escapeIcsText(value) {
    return String(value ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function toUtcStamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return (
      `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
      `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
    );
  }

  function formatLocalIcsDateTime(dateKey, timeStr) {
    const cleanDate = String(dateKey || '').replace(/-/g, '');
    const match = /^(\d{1,2}):(\d{2})/.exec(String(timeStr || '').trim());
    if (!/^\d{8}$/.test(cleanDate) || !match) return null;
    const hh = String(match[1]).padStart(2, '0');
    const mm = String(match[2]).padStart(2, '0');
    return `${cleanDate}T${hh}${mm}00`;
  }

  function nextDateKeyForWeekday(dayName, fromDate = new Date()) {
    const spec = WEEKDAY_MAP[String(dayName || '').trim()];
    if (!spec) return null;
    const base = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
    const delta = (spec.dayIndex - base.getDay() + 7) % 7;
    base.setDate(base.getDate() + delta);
    const yyyy = base.getFullYear();
    const mm = String(base.getMonth() + 1).padStart(2, '0');
    const dd = String(base.getDate()).padStart(2, '0');
    return { dateKey: `${yyyy}-${mm}-${dd}`, rruleDay: spec.rrule };
  }

  function buildVEventLines({
    uid,
    title,
    description = '',
    location = '',
    date,
    startTime,
    endTime,
    rrule = '',
    stamp = toUtcStamp(),
  }) {
    const dtStart = formatLocalIcsDateTime(date, startTime);
    const dtEnd = formatLocalIcsDateTime(date, endTime);
    if (!dtStart || !dtEnd) return [];
    const lines = [
      'BEGIN:VEVENT',
      `UID:${escapeIcsText(uid || `${dtStart}-${Math.random().toString(36).slice(2)}@campusspace`)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${escapeIcsText(title || 'CampusSpace Event')}`,
    ];
    if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
    if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    if (rrule) lines.push(`RRULE:${rrule}`);
    lines.push('END:VEVENT');
    return lines;
  }

  function wrapCalendar(eventLines = []) {
    if (!eventLines.length) return '';
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//CampusSpace MITS Gwalior//Smart Campus Calendar//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      ...eventLines,
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  }

  function buildEventIcs(event) {
    const lines = buildVEventLines(event || {});
    return wrapCalendar(lines);
  }

  function buildWeeklyTimetableIcs(entries = [], { fromDate = new Date(), weeksCount = 16 } = {}) {
    const stamp = toUtcStamp();
    const allLines = [];
    (Array.isArray(entries) ? entries : []).forEach((entry, index) => {
      if (!entry) return;
      const next = nextDateKeyForWeekday(entry.day, fromDate);
      if (!next) return;
      const roomText = [entry.building, entry.classroomNumber || entry.classroomName].filter(Boolean).join(' · ');
      const subjectTitle = [entry.subjectName || 'Class', entry.subjectCode ? `(${entry.subjectCode})` : ''].filter(Boolean).join(' ');
      const details = [
        entry.teacherName ? `Faculty: ${entry.teacherName}` : '',
        entry.classOrSemester ? `Class: ${entry.classOrSemester}${entry.section ? ` (${entry.section})` : ''}` : '',
      ].filter(Boolean).join('\n');

      const lines = buildVEventLines({
        uid: `tt-${entry.id || index}@campusspace`,
        title: subjectTitle,
        description: details,
        location: roomText,
        date: next.dateKey,
        startTime: entry.startTime,
        endTime: entry.endTime,
        rrule: `FREQ=WEEKLY;COUNT=${weeksCount};BYDAY=${next.rruleDay}`,
        stamp,
      });
      allLines.push(...lines);
    });
    return wrapCalendar(allLines);
  }

  function downloadIcs(filename, content) {
    if (!content) return false;
    const safeName = String(filename || 'campusspace-event.ics').replace(/[^a-z0-9._-]+/gi, '-');
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName.endsWith('.ics') ? safeName : `${safeName}.ics`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  function downloadEvent(event, filename) {
    return downloadIcs(filename || `${event?.title || 'campusspace-booking'}.ics`, buildEventIcs(event));
  }

  function downloadWeeklyTimetable(entries, filename = 'campusspace-timetable.ics') {
    const content = buildWeeklyTimetableIcs(entries);
    if (!content) return false;
    return downloadIcs(filename, content);
  }

  async function fetchSubscriptionInfo() {
    const res = await fetch('/api/student/calendar-feed', { credentials: 'same-origin' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || 'Could not load calendar subscription.');
    return body;
  }

  async function renderSubscriptionPanel(container) {
    if (!container) return null;
    try {
      const info = await fetchSubscriptionInfo();
      const url = info.feedUrl || info.feedPath || '';
      container.innerHTML = `<div style="margin-top:14px;padding:12px;border:1px solid #e7ebf2;border-radius:10px;">
        <strong>Live calendar subscription</strong>
        <p style="margin:6px 0;color:#697286;font-size:12px;">Subscribe once in Google/Apple Calendar — bookings, lab approvals and timetable overrides sync automatically.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input type="text" readonly value="${String(url).replace(/"/g, '&quot;')}" style="flex:1;min-width:220px;padding:8px;border:1px solid #dfe4ed;border-radius:8px;font-size:12px;" aria-label="Calendar subscription URL" />
          <button type="button" class="button button--quiet" data-cal-copy>Copy link</button>
          <a class="button button--quiet" href="${String(url).replace(/"/g, '&quot;')}" target="_blank" rel="noopener">Open feed</a>
        </div>
      </div>`;
      container.querySelector('[data-cal-copy]')?.addEventListener('click', async (event) => {
        try { await navigator.clipboard.writeText(url); event.target.textContent = '✓ Copied'; } catch (_) { event.target.textContent = 'Copy failed'; }
      });
      return info;
    } catch (_) {
      container.innerHTML = '';
      return null;
    }
  }

  window.CampusCalendar = {
    buildEventIcs,
    buildWeeklyTimetableIcs,
    downloadIcs,
    downloadEvent,
    downloadWeeklyTimetable,
    fetchSubscriptionInfo,
    renderSubscriptionPanel,
  };
})();
