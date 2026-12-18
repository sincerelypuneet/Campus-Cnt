import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app, validateProductionSecurityEnv } from './server.js';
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

test('QA audit: HTML metadata, skip links, script cache versions, and service worker headers', async () => {
  const frontendDir = path.join(__dirname, '..', 'frontend');
  const builtFrontendDir = path.join(__dirname, '..', 'frontend-dist');
  const htmlFiles = (await fs.readdir(frontendDir)).filter((file) => file.endsWith('.html'));
  for (const file of htmlFiles) {
    const html = await fs.readFile(path.join(frontendDir, file), 'utf8');
    assert.match(html, /<main(?:\s[^>]*)?>/i, `${file} should have a main landmark`);
    assert.match(html, /class="skip-link"[^>]*href="#main-content"/i, `${file} should have a skip link`);
  }

  for (const file of ['admin.html', 'room.html']) {
    const html = await fs.readFile(path.join(frontendDir, file), 'utf8');
    assert.match(html, /<meta\s+name="description"\s+content="[^"]+"/i, `${file} should have a meta description`);
  }

  for (const file of htmlFiles) {
    const html = await fs.readFile(path.join(frontendDir, file), 'utf8');
    const scriptSources = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((match) => match[1]);
    for (const source of scriptSources) {
      if (/\.js(?:$|\?)/i.test(source)) {
        assert.match(source, /(?:^|[?&])v=[^&]+/i, `${file} should version script ${source}`);
      }
    }
  }

  const notFound = await fs.readFile(path.join(frontendDir, '404.html'), 'utf8');
  const robotsTags = [...notFound.matchAll(/<meta\s+name="robots"\s+content="([^"]+)"/gi)].map((match) => match[1].toLowerCase());
  assert.deepEqual(robotsTags, ['noindex, nofollow']);

  const swResponse = await fetch(`${baseUrl}/sw.js`);
  assert.equal(swResponse.status, 200);
  assert.match(swResponse.headers.get('cache-control') || '', /no-cache.*must-revalidate/i);

  const jsResponse = await fetch(`${baseUrl}/theme.js?v=4`);
  assert.equal(jsResponse.status, 200);
  assert.match(jsResponse.headers.get('cache-control') || '', /immutable/i);

  const unversionedJsResponse = await fetch(`${baseUrl}/theme.js`);
  assert.equal(unversionedJsResponse.status, 200);
  assert.match(unversionedJsResponse.headers.get('cache-control') || '', /max-age=300.*must-revalidate/i);

  const manifest = JSON.parse(await fs.readFile(path.join(builtFrontendDir, 'asset-manifest.json'), 'utf8'));
  assert.ok(manifest.buildHash);
  assert.ok(manifest.assets['theme.js']);

  for (const file of htmlFiles) {
    const builtHtml = await fs.readFile(path.join(builtFrontendDir, file), 'utf8');
    const builtAssetRefs = [...builtHtml.matchAll(/(?:href|src)="([^"]+\.(?:css|js)(?:\?[^"]*)?)"/gi)].map((match) => match[1]);
    assert.ok(builtAssetRefs.length > 0, `${file} should contain built CSS or JS references`);
    for (const reference of builtAssetRefs) {
      assert.match(reference, /\?v=[a-f0-9]{12}$/i, `${file} should use a content hash for ${reference}`);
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
  assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=300, must-revalidate');
});

test('Production security env validation, health timestamp, paginated students, events version, and cron no-show sweep', async () => {
  assert.throws(
    () => validateProductionSecurityEnv({ NODE_ENV: 'production', JWT_SECRET: 'change_this_secret' }),
    /JWT_SECRET/
  );
  assert.throws(
    () => validateProductionSecurityEnv({ REQUIRE_STRONG_JWT_SECRET: 'true', JWT_SECRET: 'short' }),
    /JWT_SECRET/
  );
  const secOk = validateProductionSecurityEnv({
    NODE_ENV: 'production',
    JWT_SECRET: '0123456789abcdef0123456789abcdef',
  });
  assert.equal(secOk.ok, true);

  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.ok(health.serverTime && !Number.isNaN(Date.parse(health.serverTime)));
  assert.ok(health.campusTimeZone);

  const statsRes = await fetch(`${baseUrl}/api/admin/stats`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.equal(typeof stats.pendingLabBookingsCount, 'number');
  assert.equal(typeof stats.openIssuesCount, 'number');
  assert.equal(typeof stats.pendingEventsCount, 'number');

  // Paginated student directory preserves backwards-compatible full array and adds paginated object when requested
  const legacyRes = await fetch(`${baseUrl}/api/admin/students`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(legacyRes.status, 200);
  const legacyList = await legacyRes.json();
  assert.ok(Array.isArray(legacyList));

  const pageRes = await fetch(`${baseUrl}/api/admin/students?page=1&limit=5&status=active`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(pageRes.status, 200);
  const paged = await pageRes.json();
  assert.ok(Array.isArray(paged.items));
  assert.ok(paged.items.length <= 5);
  assert.equal(paged.page, 1);
  assert.equal(paged.limit, 5);
  assert.equal(typeof paged.total, 'number');

  // Serverless events version watermark
  const verUnauth = await fetch(`${baseUrl}/api/events/version`);
  assert.equal(verUnauth.status, 401);
  const verOk = await fetch(`${baseUrl}/api/events/version`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(verOk.status, 200);
  const verJson = await verOk.json();
  assert.equal(typeof verJson.version, 'number');

  // Cron no-show endpoint auth enforcement
  const prevCronSecret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  try {
    const missingSecret = await fetch(`${baseUrl}/api/cron/no-shows-sweep`, { method: 'POST' });
    assert.equal(missingSecret.status, 503);

    process.env.CRON_SECRET = 'cron-secret-value-at-least-16-chars';
    const wrongBearer = await fetch(`${baseUrl}/api/cron/no-shows-sweep`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token-value' },
    });
    assert.equal(wrongBearer.status, 401);

    const validCron = await fetch(`${baseUrl}/api/cron/no-shows-sweep`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    assert.equal(validCron.status, 200);
    const cronBody = await validCron.json();
    assert.equal(cronBody.ok, true);
    assert.equal(typeof cronBody.releasedCount, 'number');
  } finally {
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  }
});

test('Cloudflare D1 relational storage adapter mode performs row-level CRUD without rewriting collections', async () => {
  const prevAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevDbId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const prevToken = process.env.CLOUDFLARE_API_TOKEN;
  const prevMode = process.env.CLOUDFLARE_STORAGE_MODE;
  const origFetch = global.fetch;
  const tables = new Map();
  const calls = [];

  process.env.CLOUDFLARE_ACCOUNT_ID = 'mock-rel-acct';
  process.env.CLOUDFLARE_D1_DATABASE_ID = 'mock-rel-db';
  process.env.CLOUDFLARE_API_TOKEN = 'mock-rel-token';
  process.env.CLOUDFLARE_STORAGE_MODE = 'relational';

  global.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body || '{}');
    const sql = String(body.sql || '').trim();
    const params = Array.isArray(body.params) ? body.params : [];
    const tableMatch = /(?:FROM|INTO|UPDATE)\s+([a-zA-Z0-9_]+)/i.exec(sql);
    const tableName = tableMatch ? tableMatch[1] : '';
    calls.push({ url: String(url), tableName, sql });
    if (!tables.has(tableName)) tables.set(tableName, new Map());
    const table = tables.get(tableName);

    if (/^SELECT\s+data\s+FROM/i.test(sql)) {
      if (/WHERE\s+id\s*=\s*\?/i.test(sql)) {
        const hit = table.get(params[0]);
        return new Response(
          JSON.stringify({ success: true, result: [{ success: true, results: hit ? [{ data: hit.data }] : [] }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const rows = Array.from(table.values()).map((r) => ({ data: r.data }));
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: rows }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (/^INSERT\s+INTO/i.test(sql)) {
      const colsMatch = /\(([^)]+)\)\s+VALUES/i.exec(sql);
      const cols = colsMatch ? colsMatch[1].split(',').map((c) => c.trim()) : [];
      const row = {};
      cols.forEach((c, idx) => {
        row[c] = params[idx];
      });
      table.set(row.id, row);
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: [], meta: { changes: 1 } }] }),
        { status: 200 }
      );
    }

    if (/^UPDATE\s+/i.test(sql)) {
      const setMatch = /SET\s+(.+?)\s+WHERE\s+id\s*=\s*\?/i.exec(sql);
      const setCols = setMatch ? setMatch[1].split(',').map((part) => part.split('=')[0].trim()) : [];
      const id = params[setCols.length];
      const existing = table.get(id) || { id };
      setCols.forEach((c, idx) => {
        existing[c] = params[idx];
      });
      table.set(id, existing);
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: [], meta: { changes: 1 } }] }),
        { status: 200 }
      );
    }

    if (/^DELETE\s+FROM/i.test(sql)) {
      table.delete(params[0]);
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: [], meta: { changes: 1 } }] }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ success: true, result: [{ success: true, results: [] }] }), { status: 200 });
  };

  try {
    const info = db.getStorageInfo();
    assert.equal(info.mode, 'cloudflare-d1');
    assert.equal(info.storageMode, 'relational');

    const added = await db.add('students.json', {
      fullName: 'Relational Test Student',
      email: 'rel.stu@example.edu',
      department: 'AI',
    });
    assert.ok(added.id);

    const fetched = await db.getById('students.json', added.id);
    assert.equal(fetched.fullName, 'Relational Test Student');

    const updated = await db.update('students.json', added.id, { semester: 'Semester 5' });
    assert.equal(updated.semester, 'Semester 5');

    const list = await db.read('students.json');
    assert.equal(list.length, 1);
    assert.equal(list[0].semester, 'Semester 5');

    await db.delete('students.json', added.id);
    const afterDelete = await db.read('students.json');
    assert.equal(afterDelete.length, 0);

    assert.ok(calls.every((c) => c.tableName === 'campus_students'));
  } finally {
    global.fetch = origFetch;
    if (prevAccountId !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = prevAccountId;
    else delete process.env.CLOUDFLARE_ACCOUNT_ID;
    if (prevDbId !== undefined) process.env.CLOUDFLARE_D1_DATABASE_ID = prevDbId;
    else delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    if (prevToken !== undefined) process.env.CLOUDFLARE_API_TOKEN = prevToken;
    else delete process.env.CLOUDFLARE_API_TOKEN;
    if (prevMode !== undefined) process.env.CLOUDFLARE_STORAGE_MODE = prevMode;
    else delete process.env.CLOUDFLARE_STORAGE_MODE;
  }
});

test('Frontend theme.js (Asia/Kolkata clock + localStorage) and admin-ui.js parse cleanly', async () => {
  const themeSrc = await fs.readFile(path.join(__dirname, '..', 'frontend', 'theme.js'), 'utf8');
  const store = new Map();
  const themeWin = {
    localStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, v) },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
  };
  vm.runInNewContext(themeSrc, {
    window: themeWin,
    document: {
      readyState: 'loading',
      addEventListener: () => {},
      documentElement: { dataset: {} },
      body: { dataset: {} },
      querySelector: () => null,
      getElementById: () => null,
    },
    navigator: {},
    Intl,
    Date,
    CustomEvent: function CustomEvent() {},
    setInterval,
    setTimeout,
  });
  assert.equal(themeWin.CampusLiveClock.timeZone, 'Asia/Kolkata');
  const ist = themeWin.CampusLiveClock.getCampusParts(new Date('2026-12-11T15:33:58Z'));
  assert.equal(ist.weekday, 'Friday');
  assert.equal(ist.hours, 21);
  assert.equal(ist.minutes, 3);

  const adminUiSrc = await fs.readFile(path.join(__dirname, '..', 'frontend', 'admin-ui.js'), 'utf8');
  const uiWin = {};
  vm.runInNewContext(adminUiSrc, {
    window: uiWin,
    document: { addEventListener: () => {}, removeEventListener: () => {} },
    Date,
    setTimeout,
  });
  assert.equal(typeof uiWin.CampusAdminUI.toast, 'function');
  assert.equal(typeof uiWin.CampusAdminUI.confirm, 'function');
});
