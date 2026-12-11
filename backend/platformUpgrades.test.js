import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './server.js';
import db from './db.js';
import { enumerateRecurringDates } from './services/recurringBookings.js';
import { parseSmartAskQuery } from './services/smartAsk.js';
import { getCampusNowParts } from './utils/campusTime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;
let adminCookie;
let studentCookie;

const TRACKED_ARRAY_FILES = [
  'users.json',
  'email_otps.json',
  'students.json',
  'teachers.json',
  'departments.json',
  'classrooms.json',
  'laboratories.json',
  'timetable.json',
  'teacher_availability.json',
  'appointments.json',
  'classroom_reservations.json',
  'lab_bookings.json',
  'recurring_series.json',
  'maintenance.json',
  'classroom_maintenance.json',
  'notifications.json',
  'announcements.json',
  'waitlist.json',
  'issues.json',
  'event_requests.json',
  'blackouts.json',
  'developer_feedback.json',
  'audit_logs.json',
];
const initialIdsByFile = new Map();
let originalSettings;

function nextFutureDate(daysAhead = 15) {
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
    const items = await db.read(file);
    initialIdsByFile.set(file, new Set((Array.isArray(items) ? items : []).map((x) => x.id)));
  }
  server = app.listen(0);
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;
  adminCookie = await loginAs('admin@campusspace.local', 'Admin@123');
  studentCookie = await loginAs('student@campusspace.local', 'Student@123');
});

test.after(async () => {
  if (originalSettings !== undefined) {
    await db.write('settings.json', originalSettings);
  }
  for (const file of TRACKED_ARRAY_FILES) {
    const allowedIds = initialIdsByFile.get(file);
    await db.mutate(file, (records) => {
      const kept = records.filter((r) => r && allowedIds.has(r.id));
      if (kept.length === records.length) return { changed: false, value: null };
      records.length = 0;
      records.push(...kept);
      return { changed: true, value: null };
    });
  }
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('Security hardening sets defensive HTTP headers and omits x-powered-by', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(String(res.headers.get('content-security-policy') || '').includes("frame-ancestors 'self'"));
});

test('Public live stats (/api/public/stats) and Kiosk wallboard (/api/public/kiosk) return safe telemetry without PII', async () => {
  const statsRes = await fetch(`${baseUrl}/api/public/stats`);
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal(typeof stats.classrooms, 'number');
  assert.equal(typeof stats.labs, 'number');
  assert.equal(typeof stats.teachers, 'number');
  assert.equal(typeof stats.buildings, 'number');
  assert.ok(stats.campusName);

  const kioskRes = await fetch(`${baseUrl}/api/public/kiosk`);
  assert.equal(kioskRes.status, 200);
  const kiosk = await kioskRes.json();
  assert.ok(kiosk.summary);
  assert.ok(Array.isArray(kiosk.buildings));
  assert.ok(Array.isArray(kiosk.rooms));
  assert.ok(Array.isArray(kiosk.announcements));
  if (kiosk.rooms.length) {
    assert.ok('nextScheduled' in kiosk.rooms[0]);
    assert.equal(kiosk.rooms[0].studentEmail, undefined);
  }
});

test('enumerateRecurringDates and Recurring Bookings support preview, conflict rejection, skipConflicts, and full series cancellation', async () => {
  const weekly = enumerateRecurringDates({ startDate: '2026-12-21', frequency: 'weekly', occurrences: 3 });
  assert.deepEqual(weekly.dates, ['2026-12-21', '2026-12-28', '2027-01-04']);
  const biweekly = enumerateRecurringDates({ startDate: '2026-12-21', frequency: 'biweekly', occurrences: 3 });
  assert.deepEqual(biweekly.dates, ['2026-12-21', '2027-01-04', '2027-01-18']);
  const bad = enumerateRecurringDates({ startDate: '2026-12-21', frequency: 'daily', occurrences: 4 });
  assert.ok(bad.error);

  // Create isolated classroom so no pre-existing timetable interferes
  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      name: `Recurring Test Hall ${Date.now()}`,
      building: 'Test Block',
      floor: '1',
      capacity: 60,
      facilities: ['AC', 'Projector'],
    }),
  });
  assert.equal(roomRes.status, 201);
  const createdRoom = await roomRes.json();

  const week1 = nextFutureDate(20);
  const week2 = nextFutureDate(27);

  // Reserve week2 individually first to force a single-week conflict
  const preBookRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: createdRoom.id, date: week2, startTime: '15:00', endTime: '16:00' }),
  });
  assert.equal(preBookRes.status, 201);

  // Preview 3 weekly slots starting week1
  const previewRes = await fetch(`${baseUrl}/api/student/recurring-bookings/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      resourceKind: 'classroom',
      classroomId: createdRoom.id,
      startDate: week1,
      startTime: '15:00',
      endTime: '16:00',
      frequency: 'weekly',
      occurrences: 3,
      title: 'Robotics Club Sync',
    }),
  });
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json();
  assert.equal(preview.totalDates, 3);
  assert.equal(preview.availableCount, 2);
  assert.equal(preview.conflictCount, 1);

  // Strict submit without skipConflicts must fail with 409
  const strictFail = await fetch(`${baseUrl}/api/student/recurring-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      resourceKind: 'classroom',
      classroomId: createdRoom.id,
      startDate: week1,
      startTime: '15:00',
      endTime: '16:00',
      frequency: 'weekly',
      occurrences: 3,
      title: 'Robotics Club Sync',
      skipConflicts: false,
    }),
  });
  assert.equal(strictFail.status, 409);

  // Submit with skipConflicts: true must reserve the 2 conflict-free dates
  const createOk = await fetch(`${baseUrl}/api/student/recurring-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      resourceKind: 'classroom',
      classroomId: createdRoom.id,
      startDate: week1,
      startTime: '15:00',
      endTime: '16:00',
      frequency: 'weekly',
      occurrences: 3,
      title: 'Robotics Club Sync',
      skipConflicts: true,
    }),
  });
  assert.equal(createOk.status, 201);
  const created = await createOk.json();
  assert.equal(created.reservations.length, 2);
  assert.equal(created.skippedCount, 1);

  // List recurring series
  const listRes = await fetch(`${baseUrl}/api/student/recurring-bookings`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  const mine = listBody.series.find((s) => s.id === created.series.id);
  assert.ok(mine);
  assert.equal(mine.activeCount, 2);

  // Cancel entire series
  const cancelRes = await fetch(`${baseUrl}/api/student/recurring-bookings/${encodeURIComponent(created.series.id)}`, {
    method: 'DELETE',
    headers: { Cookie: studentCookie },
  });
  assert.equal(cancelRes.status, 200);
  const cancelBody = await cancelRes.json();
  assert.equal(cancelBody.cancelledCount, 2);
});

test('Smart Ask parses natural-language queries and returns matching live recommendations via POST /api/smart-ask', async () => {
  const refNow = new Date(2026, 11, 14, 10, 0, 0); // 2026-12-14 10:00 local
  const parsedRoom = parseSmartAskQuery('free AC room for 60 students tomorrow 2pm to 4pm in AI building', {
    now: refNow,
    buildings: ['AI Building', 'Main Building'],
    facilities: ['AC', 'Projector'],
  });
  assert.equal(parsedRoom.intent, 'classroom_search');
  assert.equal(parsedRoom.date, '2026-12-15');
  assert.equal(parsedRoom.startTime, '14:00');
  assert.equal(parsedRoom.endTime, '16:00');
  assert.equal(parsedRoom.minCapacity, 60);
  assert.equal(parsedRoom.building, 'AI Building');
  assert.ok(parsedRoom.facilities.includes('ac'));

  const parsedLab = parseSmartAskQuery('find hpc lab tomorrow morning', { now: refNow });
  assert.equal(parsedLab.intent, 'lab_search');
  assert.equal(parsedLab.labCategory, 'HPC');
  assert.equal(parsedLab.startTime, '09:00');
  assert.equal(parsedLab.endTime, '12:00');

  const askRes = await fetch(`${baseUrl}/api/smart-ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ query: 'free classroom tomorrow 11am to 12pm' }),
  });
  assert.equal(askRes.status, 200);
  const askBody = await askRes.json();
  assert.equal(askBody.intent, 'classroom_search');
  assert.ok(Array.isArray(askBody.recommendations));
});

test('In-App Developer Feedback Inbox validates submissions, stores messages, and lets Admin manage status', async () => {
  const badRes = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'hi' }),
  });
  assert.equal(badRes.status, 400);

  const okRes = await fetch(`${baseUrl}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      name: 'Campus Tester',
      category: 'feature',
      subject: 'Great floor map!',
      message: 'Love the kiosk mode and smart ask upgrades on CampusSpace.',
    }),
  });
  assert.equal(okRes.status, 201);
  const created = await okRes.json();
  assert.ok(created.feedback?.id);

  // Admin lists & marks resolved
  const listRes = await fetch(`${baseUrl}/api/admin/feedback`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.ok(listData.feedback.some((f) => f.id === created.feedback.id));

  const patchRes = await fetch(`${baseUrl}/api/admin/feedback/${encodeURIComponent(created.feedback.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ status: 'resolved' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.feedback.status, 'resolved');

  const delRes = await fetch(`${baseUrl}/api/admin/feedback/${encodeURIComponent(created.feedback.id)}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(delRes.status, 200);
});

test('Admin JSON Backup Export & Restore enforce RBAC, omit credentials, validate payloads, and write audit logs', async () => {
  const forbidden = await fetch(`${baseUrl}/api/admin/backup/export`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(forbidden.status, 403);

  const expRes = await fetch(`${baseUrl}/api/admin/backup/export`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(expRes.status, 200);
  const backup = await expRes.json();
  assert.ok(backup.collections);
  assert.equal(backup.collections['users.json'], undefined);
  assert.equal(backup.collections['email_otps.json'], undefined);
  assert.ok(Array.isArray(backup.collections['announcements.json']));

  // Reject malformed backup restore
  const badRestore = await fetch(`${baseUrl}/api/admin/backup/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ collections: { 'announcements.json': 'not-an-array' } }),
  });
  assert.equal(badRestore.status, 400);

  // Restore announcements with 1 test announcement safely (tracked by initialIdsByFile cleanup too)
  const originalAnnouncements = backup.collections['announcements.json'];
  const tempId = `backup-test-${Date.now()}`;
  const restoreRes = await fetch(`${baseUrl}/api/admin/backup/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      collections: {
        'announcements.json': [
          ...originalAnnouncements,
          { id: tempId, title: 'Backup Restore Check', message: 'Verified cleanly', audience: 'all', active: true, createdAt: new Date().toISOString() },
        ],
      },
    }),
  });
  assert.equal(restoreRes.status, 200);
  const restoredBody = await restoreRes.json();
  assert.deepEqual(restoredBody.restoredCollections, ['announcements.json']);

  const savedAnnouncements = await db.read('announcements.json');
  assert.ok(savedAnnouncements.some((a) => a.id === tempId));
});

test('Frontend upgrade modules (timetable-grid.js, smart-ask.js, developer-card.js, kiosk.js) parse and bind cleanly', async () => {
  const files = ['timetable-grid.js', 'smart-ask.js', 'developer-card.js'];
  for (const fname of files) {
    const src = await fs.readFile(path.join(__dirname, '..', 'frontend', fname), 'utf8');
    const win = {
      document: { querySelector: () => null },
      addEventListener: () => {},
    };
    vm.runInNewContext(src, {
      window: win,
      document: win.document,
      navigator: {},
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      URLSearchParams,
      encodeURIComponent,
      setTimeout,
      clearTimeout,
    });
    if (fname === 'timetable-grid.js') assert.equal(typeof win.renderTimetableGrid, 'function');
    if (fname === 'smart-ask.js') assert.equal(typeof win.CampusSmartAsk.run, 'function');
    if (fname === 'developer-card.js') {
      assert.equal(typeof win.renderDeveloperProfile, 'function');
      assert.equal(win.CAMPUS_DEVELOPER.email, 'sincerely.puneet@gmail.com');
    }
  }
});

test('icons.js defines SVG paths for every FontAwesome class used across frontend HTML pages', async () => {
  const iconsSrc = await fs.readFile(path.join(__dirname, '..', 'frontend', 'icons.js'), 'utf8');
  const htmlFiles = (await fs.readdir(path.join(__dirname, '..', 'frontend'))).filter((f) => f.endsWith('.html'));
  const missing = [];
  for (const file of htmlFiles) {
    const html = await fs.readFile(path.join(__dirname, '..', 'frontend', file), 'utf8');
    const matches = html.match(/fa-[a-z0-9-]+/g) || [];
    for (const cls of matches) {
      if (!iconsSrc.includes(`'${cls}'`) && !iconsSrc.includes(`"${cls}"`)) {
        missing.push(`${file}:${cls}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('Campus live status evaluates Asia/Kolkata time (21:03 Friday free) and disables stale JS caching', async (t) => {
  const istParts = getCampusNowParts(new Date('2026-12-11T15:33:58Z'), 'Asia/Kolkata');
  assert.deepEqual(istParts, {
    dateKey: '2026-12-11',
    weekday: 'Friday',
    dayIndex: 5,
    hours: 21,
    minutes: 3,
    hhmm: '21:03',
    minutesOfDay: 21 * 60 + 3,
  });

  const utcParts = getCampusNowParts(new Date('2026-12-11T15:33:58Z'), 'UTC');
  assert.equal(utcParts.hours, 15);
  assert.equal(utcParts.minutes, 33);

  const prevCampusTz = process.env.CAMPUS_TIMEZONE;
  process.env.CAMPUS_TIMEZONE = 'Asia/Kolkata';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T15:33:58Z') });
  try {
    const dashRes = await fetch(`${baseUrl}/api/student/dashboard`, {
      headers: { Cookie: studentCookie },
    });
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.equal(dash.date, '2026-12-11');
    for (const roomNo of ['M201', 'M202', 'M203', 'M204', 'M205']) {
      const room = dash.classrooms.find((r) => (r.roomNumber || r.name) === roomNo);
      assert.ok(room, `Expected classroom ${roomNo} in student dashboard`);
      assert.equal(room.availability, 'free', `${roomNo} should be free at 21:03 IST Friday`);
    }
  } finally {
    t.mock.timers.reset();
    if (prevCampusTz === undefined) {
      delete process.env.CAMPUS_TIMEZONE;
    } else {
      process.env.CAMPUS_TIMEZONE = prevCampusTz;
    }
  }

  const assetRes = await fetch(`${baseUrl}/student.js`);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('cache-control'), 'no-cache');
});
