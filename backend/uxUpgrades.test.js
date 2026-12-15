import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './server.js';
import db from './db.js';

let server;
let baseUrl;
let adminCookie;
let studentCookie;
let studentUserId;

const TRACKED_ARRAY_FILES = [
  'users.json', 'students.json', 'teachers.json', 'departments.json', 'classrooms.json',
  'laboratories.json', 'timetable.json', 'appointments.json', 'classroom_reservations.json',
  'lab_bookings.json', 'maintenance.json', 'classroom_maintenance.json', 'notifications.json',
  'announcements.json', 'waitlist.json', 'issues.json', 'event_requests.json', 'blackouts.json',
  'audit_logs.json', 'settings.json',
];
const initialIdsByFile = new Map();
let originalSettings;

function campusTodayKey() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function istNowMinutes() {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return hour * 60 + minute;
}

function hhmm(totalMinutes) {
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
}

function nextFutureDate(daysAhead = 10) {
  const date = new Date(Date.now() + daysAhead * 86400000);
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

async function loginAs(email, password) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  return res.headers.get('set-cookie');
}

test.before(async () => {
  originalSettings = await db.read('settings.json');
  for (const file of TRACKED_ARRAY_FILES) {
    const items = await db.read(file).catch(() => []);
    initialIdsByFile.set(file, new Set((Array.isArray(items) ? items : []).map((x) => x && x.id).filter(Boolean)));
  }
  server = app.listen(0);
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;
  adminCookie = await loginAs('admin@campusspace.local', 'Admin@123');
  studentCookie = await loginAs('student@campusspace.local', 'Student@123');
  const users = await db.read('users.json');
  studentUserId = (users || []).find((u) => u && u.email === 'student@campusspace.local')?.id;
  assert.ok(studentUserId, 'Seeded student user must exist');
});

test.after(async () => {
  if (originalSettings !== undefined) {
    await db.write('settings.json', originalSettings).catch(() => {});
  }
  for (const file of TRACKED_ARRAY_FILES) {
    if (file === 'settings.json') continue;
    const allowedIds = initialIdsByFile.get(file);
    if (!allowedIds) continue;
    await db.mutate(file, (records) => {
      const kept = (records || []).filter((r) => r && allowedIds.has(r.id));
      if (kept.length === (records || []).length) return { changed: false, value: null };
      records.length = 0;
      records.push(...kept);
      return { changed: true, value: null };
    }).catch(() => {});
  }
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('room.html lifecycle: no-show countdown fields, 1-tap check-in, extend +30, release early frees the room', async () => {
  const classrooms = await db.read('classrooms.json');
  const room = (classrooms || []).find((c) => c && c.active !== false);
  assert.ok(room, 'Seeded classroom required');

  const today = campusTodayKey();
  const startMin = Math.max(0, istNowMinutes() - 5);
  const endMin = Math.min(23 * 60 + 59, startMin + 60);
  const booking = await db.add('classroom_reservations.json', {
    classroomId: room.id,
    studentId: studentUserId,
    date: today,
    startTime: hhmm(startMin),
    endTime: hhmm(endMin),
    status: 'confirmed',
    active: true,
    createdAt: new Date().toISOString(),
  });

  const statusRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room.id)}/status`, { headers: { Cookie: studentCookie } });
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json();
  const eligible = (statusBody.myEligibleBookings || []).find((b) => b.id === booking.id);
  assert.ok(eligible, 'My booking must be check-in eligible today');
  assert.ok(eligible.noShowExpiresAt, 'Eligible booking must expose noShowExpiresAt for the MM:SS countdown');
  assert.ok(Number.isFinite(eligible.expiresInSeconds) && eligible.expiresInSeconds >= 0, 'expiresInSeconds must be present');

  const checkInRes = await fetch(`${baseUrl}/api/bookings/check-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ kind: 'classroom', bookingId: booking.id }),
  });
  assert.equal(checkInRes.status, 200, await checkInRes.clone().text());

  const activeRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room.id)}/status`, { headers: { Cookie: studentCookie } });
  const activeBody = await activeRes.json();
  const activeMine = (activeBody.myActiveBookings || []).find((b) => b.id === booking.id);
  assert.ok(activeMine, 'Checked-in booking must surface in myActiveBookings for extend/release');
  assert.equal(activeMine.canExtend, true);

  const extendRes = await fetch(`${baseUrl}/api/bookings/${encodeURIComponent(booking.id)}/extend`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ kind: 'classroom', minutes: 30 }),
  });
  assert.equal(extendRes.status, 200, await extendRes.clone().text());
  const extendBody = await extendRes.json();
  assert.equal(extendBody.booking.endTime, hhmm(endMin + 30));
  assert.equal(Number(extendBody.booking.extensionCount), 1);

  const releaseRes = await fetch(`${baseUrl}/api/bookings/${encodeURIComponent(booking.id)}/release`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ kind: 'classroom' }),
  });
  assert.equal(releaseRes.status, 200, await releaseRes.clone().text());
  const stored = await db.getById('classroom_reservations.json', booking.id);
  assert.equal(stored.status, 'released');
  assert.equal(stored.active, false);
  assert.equal(stored.releasedReason, 'early_release');
});

test('open equipment issue auto-blocks the LPC seat and rejects booking that PC', async () => {
  const labs = await db.read('laboratories.json');
  const lab = (labs || []).find((l) => l && l.active !== false && (l.category || l.type) === 'LPC' && (l.computers || []).some((c) => c && c.active !== false));
  assert.ok(lab, 'Seeded LPC lab with computers required');
  const computer = (lab.computers || []).find((c) => c && c.active !== false);

  const issue = await db.add('issues.json', {
    resourceKind: 'computer',
    resourceId: lab.id,
    computerId: computer.id,
    category: 'equipment',
    severity: 'high',
    title: 'Dead PSU — does not power on',
    description: 'Workstation failed POST.',
    status: 'open',
    reporterUserId: studentUserId,
    reporterEmail: 'student@campusspace.local',
    active: true,
    createdAt: new Date().toISOString(),
  });
  assert.ok(issue.id);

  const date = nextFutureDate(3);
  const listRes = await fetch(`${baseUrl}/api/student/computer-labs?date=${date}&startTime=10:00&endTime=11:00`, { headers: { Cookie: studentCookie } });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  const foundLab = (listBody.labs || []).find((l) => l.id === lab.id);
  const foundPc = (foundLab?.computers || []).find((c) => c.id === computer.id);
  assert.equal(foundPc?.availability, 'broken');
  assert.equal(foundPc?.blockedByIssue?.issueId, issue.id);

  const bookRes = await fetch(`${baseUrl}/api/student/computer-lab-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ labId: lab.id, computerId: computer.id, date, startTime: '10:00', endTime: '11:00' }),
  });
  assert.equal(bookRes.status, 409);
  const bookBody = await bookRes.json();
  assert.match(bookBody.message, /equipment issue/i);
});

test('one-click building Exam Mode blocks bookings, notifies affected students and shows on kiosk feed', async () => {
  const classrooms = await db.read('classrooms.json');
  const rooms = (classrooms || []).filter((c) => c && c.active !== false && c.building);
  assert.ok(rooms.length, 'Seeded classrooms with buildings required');
  const building = rooms[0].building;
  const roomInBuilding = rooms.find((r) => r.building === building);

  const today = campusTodayKey();
  const startMin = Math.min(20 * 60, istNowMinutes() + 120);
  const futureBooking = await db.add('classroom_reservations.json', {
    classroomId: roomInBuilding.id,
    studentId: studentUserId,
    date: today,
    startTime: hhmm(startMin),
    endTime: hhmm(startMin + 60),
    status: 'confirmed',
    active: true,
    createdAt: new Date().toISOString(),
  });

  const modeRes = await fetch(`${baseUrl}/api/admin/building-modes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ building, mode: 'exam', startDate: today, endDate: today, title: 'End-Semester Exams' }),
  });
  assert.equal(modeRes.status, 201, await modeRes.clone().text());
  const modeBody = await modeRes.json();
  assert.equal(modeBody.blackout.building, building);
  assert.ok(modeBody.notifiedCount >= 1, 'Affected student booking must be notified');
  assert.ok((modeBody.affectedBookings || []).includes(futureBooking.id));

  const kioskRes = await fetch(`${baseUrl}/api/public/kiosk`);
  assert.equal(kioskRes.status, 200);
  const kioskBody = await kioskRes.json();
  assert.ok((kioskBody.buildingModes || []).some((m) => m.building === building && m.mode === 'exam'), 'Kiosk feed must carry the building exam notice');

  const attemptRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      classroomId: roomInBuilding.id,
      date: today,
      startTime: hhmm(startMin + 120),
      endTime: hhmm(startMin + 180),
      minCapacity: 1,
    }),
  });
  assert.equal(attemptRes.status, 409);
  const attemptBody = await attemptRes.json();
  assert.match(attemptBody.message, /blocked/i);
});

test('admin reports expose building-by-hour heatmap, bottlenecks and underused rooms', async () => {
  const res = await fetch(`${baseUrl}/api/admin/reports`, { headers: { Cookie: adminCookie } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.buildingHourlyHeatmap) && body.buildingHourlyHeatmap.length >= 1);
  const firstRow = body.buildingHourlyHeatmap[0];
  assert.equal(firstRow.hours.length, 12);
  assert.ok('peakHour' in firstRow && 'peakCount' in firstRow);
  assert.ok(Array.isArray(body.bottlenecks));
  assert.ok(Array.isArray(body.underusedClassrooms));
});

test('live .ics calendar subscription feed issues a token and serves bookings without session auth', async () => {
  const infoRes = await fetch(`${baseUrl}/api/student/calendar-feed`, { headers: { Cookie: studentCookie } });
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.ok(info.feedUrl.includes('feed.ics'));
  assert.ok(info.token);

  const classrooms = await db.read('classrooms.json');
  const room = (classrooms || []).find((c) => c && c.active !== false);
  const date = nextFutureDate(5);
  const booking = await db.add('classroom_reservations.json', {
    classroomId: room.id,
    studentId: studentUserId,
    date,
    startTime: '09:00',
    endTime: '10:00',
    status: 'confirmed',
    active: true,
    createdAt: new Date().toISOString(),
  });

  const feedRes = await fetch(`${baseUrl}${info.feedPath}`);
  assert.equal(feedRes.status, 200);
  assert.match(feedRes.headers.get('content-type') || '', /text\/calendar/);
  const ics = await feedRes.text();
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes(`${booking.id}@campusspace`), 'Feed must contain the student booking as a stable UID event');

  const badRes = await fetch(`${baseUrl}/api/calendar/feed.ics?token=forged.token`);
  assert.equal(badRes.status, 401);
});

test('static UX upgrades: landing quick links, shared nav, offline fallback, noindex auth pages', async () => {
  const landing = await (await fetch(`${baseUrl}/`)).text();
  assert.ok(landing.includes('quick-links-bar'), 'Landing must render the quick-access tools bar');
  assert.ok(landing.includes('Free Classrooms'));
  assert.ok(landing.includes('Live Kiosk Board'));

  const finder = await (await fetch(`${baseUrl}/find-classroom.html`)).text();
  assert.ok(finder.includes('shared-nav.js'), 'Finder pages must load the unified shared nav');

  const offline = await fetch(`${baseUrl}/offline.html`);
  assert.equal(offline.status, 200);
  assert.ok((await offline.text()).includes('offline'));

  const sw = await (await fetch(`${baseUrl}/sw.js`)).text();
  assert.ok(sw.includes('/offline.html'), 'Service worker must precache + fall back to offline.html');

  for (const page of ['/student.html', '/teachers.html', '/timetable.html']) {
    const html = await (await fetch(`${baseUrl}${page}`)).text();
    assert.ok(html.includes('noindex,nofollow'), `${page} must be noindex,nofollow`);
  }
});
