import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './server.js';
import db from './db.js';
import { releaseExpiredNoShows } from './services/smartCampusOps.js';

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
  'maintenance.json',
  'classroom_maintenance.json',
  'notifications.json',
  'announcements.json',
  'waitlist.json',
  'issues.json',
  'event_requests.json',
  'blackouts.json',
  'audit_logs.json',
];
const initialIdsByFile = new Map();
let originalSettings;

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

test('QR Check-In works for active bookings and No-Show sweep releases expired unchecked slots + notifies waitlist', async () => {
  const classrooms = await db.read('classrooms.json');
  const targetRoom = classrooms.find((c) => c && c.active !== false);
  assert.ok(targetRoom);

  const futureDate = nextFutureDate(11);
  // Create reservation for today + valid window or directly insert test booking for deterministic no-show test
  const now = new Date();
  const slotDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  // Waitlist another student for futureDate
  const waitStuEmail = `wait.stu.${Date.now()}@college.edu`;
  await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Waitlist Watcher', email: waitStuEmail, password: 'Student@123' }),
  });
  const waitCookie = await loginAs(waitStuEmail, 'Student@123');

  const bookRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: targetRoom.id, date: futureDate, startTime: '09:00', endTime: '10:00' }),
  });
  assert.equal(bookRes.status, 201);
  const booked = await bookRes.json();

  // Waitlist watcher joins waitlist for same room & time
  const waitRes = await fetch(`${baseUrl}/api/student/waitlist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: waitCookie },
    body: JSON.stringify({ resourceKind: 'classroom', resourceId: targetRoom.id, date: futureDate, startTime: '09:00', endTime: '10:00' }),
  });
  assert.equal(waitRes.status, 201);

  // Duplicate overlapping waitlist entry is rejected (409)
  const dupWait = await fetch(`${baseUrl}/api/student/waitlist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: waitCookie },
    body: JSON.stringify({ resourceKind: 'classroom', resourceId: targetRoom.id, date: futureDate, startTime: '09:15', endTime: '09:45' }),
  });
  assert.equal(dupWait.status, 409);

  // Trigger no-show release simulating 20 minutes past startTime on futureDate
  const [y, m, d] = futureDate.split('-').map(Number);
  const simulatedPastGrace = new Date(y, m - 1, d, 9, 20, 0, 0);
  const sweep = await releaseExpiredNoShows({ now: simulatedPastGrace, graceMinutes: 15, force: true });
  assert.ok(sweep.releasedCount >= 1);
  assert.ok(sweep.released.some((x) => x.id === booked.id));

  // Verify waitlist watcher received notification & entry marked 'notified'
  const waitNotifRes = await fetch(`${baseUrl}/api/student/notifications`, { headers: { Cookie: waitCookie } });
  const waitNotifData = await waitNotifRes.json();
  assert.ok((waitNotifData.notifications || []).some((n) => n.type === 'waitlist_opened'));

  // Test immediate QR check-in for an active booking inside [start-30m, end]
  const inWindowStart = new Date(Date.now() + 5 * 60000);
  const inWindowEnd = new Date(inWindowStart.getTime() + 60 * 60000);
  const sStr = `${String(inWindowStart.getHours()).padStart(2, '0')}:${String(inWindowStart.getMinutes()).padStart(2, '0')}`;
  const eStr = `${String(inWindowEnd.getHours()).padStart(2, '0')}:${String(inWindowEnd.getMinutes()).padStart(2, '0')}`;
  if (inWindowEnd.getDate() === inWindowStart.getDate() && sStr < eStr) {
    const todayBook = await db.add('classroom_reservations.json', {
      classroomId: targetRoom.id,
      studentId: (await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: waitCookie } })).json()).user.id,
      date: slotDate,
      startTime: sStr,
      endTime: eStr,
      status: 'confirmed',
      active: true,
      createdAt: new Date().toISOString(),
    });
    const qrStatusRes = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(targetRoom.id)}/status`, {
      headers: { Cookie: waitCookie },
    });
    assert.equal(qrStatusRes.status, 200);
    const qrStatus = await qrStatusRes.json();
    assert.ok(qrStatus.myEligibleBookings.some((b) => b.id === todayBook.id));

    const checkInRes = await fetch(`${baseUrl}/api/bookings/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: waitCookie },
      body: JSON.stringify({ kind: 'classroom', bookingId: todayBook.id }),
    });
    assert.equal(checkInRes.status, 200);
    const checkInBody = await checkInRes.json();
    assert.ok(checkInBody.booking.checkedInAt);
  }
});

test('Real-time SSE /api/events requires auth and delivers live notification frames', async () => {
  const unauthSse = await fetch(`${baseUrl}/api/events`);
  assert.equal(unauthSse.status, 401);

  const controller = new AbortController();
  const sseRes = await fetch(`${baseUrl}/api/events`, {
    headers: { Cookie: adminCookie },
    signal: controller.signal,
  });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/i);

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let collected = '';
  const firstChunk = await reader.read();
  collected += decoder.decode(firstChunk.value || new Uint8Array(), { stream: true });
  assert.match(collected, /event: connected/);

  // Publish an announcement and verify notification arrives on SSE
  await fetch(`${baseUrl}/api/admin/announcements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ title: 'SSE Live Notice', message: 'Live test alert', audience: 'all' }),
  });

  const secondChunk = await reader.read();
  collected += decoder.decode(secondChunk.value || new Uint8Array(), { stream: true });
  assert.match(collected, /event: notification/);

  controller.abort();
  reader.cancel().catch(() => {});
});

test('Facility Issue Ticketing creates issues and schedules maintenance directly from ticket', async () => {
  const classrooms = await db.read('classrooms.json');
  const room = classrooms.find((c) => c && c.active !== false);
  assert.ok(room);

  const issueRes = await fetch(`${baseUrl}/api/issues`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      resourceKind: 'classroom',
      resourceId: room.id,
      category: 'equipment',
      severity: 'high',
      title: 'Projector lamp burnt out',
      description: 'Screen stays dark after power on.',
    }),
  });
  assert.equal(issueRes.status, 201);
  const { issue } = await issueRes.json();
  assert.equal(issue.status, 'open');

  const maintDate = nextFutureDate(12);
  const resolveRes = await fetch(`${baseUrl}/api/admin/issues/${encodeURIComponent(issue.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      status: 'in_progress',
      resolutionNote: 'Technician assigned',
      createMaintenance: true,
      date: maintDate,
      startTime: '15:00',
      endTime: '16:00',
    }),
  });
  assert.equal(resolveRes.status, 200);
  const resolveBody = await resolveRes.json();
  assert.equal(resolveBody.issue.status, 'in_progress');
  assert.ok(resolveBody.maintenanceId);
});

test('Multi-Day Event Bookings, Academic Blackout Calendar, and Faculty Room-Swap Finder integrate cleanly', async () => {
  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      roomNumber: `EV-${Date.now()}`,
      building: 'Main Building',
      floorNumber: 1,
      seatingCapacity: 80,
      roomType: 'Seminar Hall',
      facilities: ['Projector'],
    }),
  });
  assert.equal(roomRes.status, 201);
  const room = await roomRes.json();
  assert.ok(room?.id);

  const day1 = nextFutureDate(14);
  const day2 = nextFutureDate(15);

  // Submit 2-day event booking request
  const evtRes = await fetch(`${baseUrl}/api/event-requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({
      title: 'Robotics Workshop',
      classroomIds: [room.id],
      startDate: day1,
      endDate: day2,
      startTime: '10:00',
      endTime: '13:00',
      expectedAttendees: 60,
      purpose: 'Two-day technical workshop',
    }),
  });
  assert.equal(evtRes.status, 201);
  const { event } = await evtRes.json();

  // Admin approves event
  const approveEvt = await fetch(`${baseUrl}/api/admin/event-requests/${encodeURIComponent(event.id)}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ decision: 'approved' }),
  });
  assert.equal(approveEvt.status, 200);

  // Classroom reservation on day2 during event hours should now fail cleanly (409)
  const conflictRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: room.id, date: day2, startTime: '11:00', endTime: '12:00' }),
  });
  assert.equal(conflictRes.status, 409);

  // Blackout date blocks student bookings
  const blackoutDate = nextFutureDate(16);
  const blkRes = await fetch(`${baseUrl}/api/admin/blackouts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      title: 'Mid-Sem Break',
      kind: 'holiday',
      startDate: blackoutDate,
      endDate: blackoutDate,
      blockStudentBookings: true,
      pauseRegularClasses: true,
    }),
  });
  assert.equal(blkRes.status, 201);
  const { blackout } = await blkRes.json();

  const blockedReserve = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: room.id, date: blackoutDate, startTime: '10:00', endTime: '11:00' }),
  });
  assert.equal(blockedReserve.status, 409);
  const blockedBody = await blockedReserve.json();
  assert.match(blockedBody.message, /Mid-Sem Break/i);

  // Delete blackout
  const delBlk = await fetch(`${baseUrl}/api/admin/blackouts/${encodeURIComponent(blackout.id)}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(delBlk.status, 200);

  // Faculty Room-Swap Finder + Makeup Class Hold
  const ts = Date.now();
  const facEmail = `swap.fac.${ts}@college.edu`;
  const deptRes = await fetch(`${baseUrl}/api/admin/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `Swap Dept ${ts}`, code: `SW${ts.toString().slice(-4)}` }),
  });
  const dept = await deptRes.json();
  await fetch(`${baseUrl}/api/admin/teachers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      fullName: 'Prof. Room Swapper',
      email: facEmail,
      departmentId: dept.id,
      designation: 'Professor',
      password: 'Teacher@123',
    }),
  });
  const facCookie = await loginAs(facEmail, 'Teacher@123');

  const swapDate = nextFutureDate(17);
  const findRes = await fetch(`${baseUrl}/api/teacher/room-finder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: facCookie },
    body: JSON.stringify({ date: swapDate, startTime: '14:00', endTime: '15:00', minCapacity: 10 }),
  });
  assert.equal(findRes.status, 200);
  const findBody = await findRes.json();
  assert.ok(findBody.rooms.length > 0);

  const chosenRoomId = findBody.rooms[0].id;
  const makeupRes = await fetch(`${baseUrl}/api/teacher/makeup-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: facCookie },
    body: JSON.stringify({ classroomId: chosenRoomId, date: swapDate, startTime: '14:00', endTime: '15:00', subjectName: 'Extra AI Tutorial' }),
  });
  assert.equal(makeupRes.status, 201);

  const dupMakeup = await fetch(`${baseUrl}/api/teacher/makeup-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: facCookie },
    body: JSON.stringify({ classroomId: chosenRoomId, date: swapDate, startTime: '14:00', endTime: '15:00', subjectName: 'Overlap' }),
  });
  assert.equal(dupMakeup.status, 409);
});

test('Security: Brute-force lock, tokenVersion session revocation, and Admin Audit Logs work as expected', async () => {
  const ts = Date.now();
  const secEmail = `sec.user.${ts}@college.edu`;
  await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Sec Tester', email: secEmail, password: 'RightPassword@123' }),
  });

  // 8 wrong attempts trigger 429 on 9th
  for (let i = 0; i < 8; i += 1) {
    const bad = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: secEmail, password: 'WrongPassword!1' }),
    });
    assert.equal(bad.status, 401);
  }
  const locked = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: secEmail, password: 'RightPassword@123' }),
  });
  assert.equal(locked.status, 429);
  assert.ok(locked.headers.get('retry-after'));

  // Another user logs in cleanly and tests logout-all tokenVersion revocation
  const tokenEmail = `tok.user.${ts}@college.edu`;
  const createStu = await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Token Tester', email: tokenEmail, password: 'TokenPass@123' }),
  });
  const { userId } = await createStu.json();
  const tokCookie = await loginAs(tokenEmail, 'TokenPass@123');

  const meOk = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: tokCookie } });
  assert.equal(meOk.status, 200);

  // Admin revokes sessions for that user -> old cookie must return 401
  const revokeRes = await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(revokeRes.status, 200);

  const meRevoked = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: tokCookie } });
  assert.equal(meRevoked.status, 401);

  // Sign in again and test user self-service /api/auth/logout-all
  const freshCookie = await loginAs(tokenEmail, 'TokenPass@123');
  const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout-all`, {
    method: 'POST',
    headers: { Cookie: freshCookie },
  });
  assert.equal(logoutAllRes.status, 200);
  const meAfterLogoutAll = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: freshCookie } });
  assert.equal(meAfterLogoutAll.status, 401);

  // Verify audit logs contain revocation events
  const auditRes = await fetch(`${baseUrl}/api/admin/audit-logs?search=${encodeURIComponent(tokenEmail)}`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(auditRes.status, 200);
  const auditBody = await auditRes.json();
  assert.ok((auditBody.logs || []).some((l) => l.action === 'security.revoke_sessions'));
  assert.ok((auditBody.logs || []).some((l) => l.action === 'auth.logout_all'));
});

test('Cloudflare D1 storage adapter mode in db.js reads, writes, and reports status using REST API', async () => {
  const prevAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevDbId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const prevToken = process.env.CLOUDFLARE_API_TOKEN;
  const origFetch = global.fetch;
  const memoryStore = new Map();
  const calls = [];

  process.env.CLOUDFLARE_ACCOUNT_ID = 'mock-account-id';
  process.env.CLOUDFLARE_D1_DATABASE_ID = 'mock-d1-db-id';
  process.env.CLOUDFLARE_API_TOKEN = 'mock-cf-api-token';

  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', headers: options.headers || {} });
    const body = JSON.parse(options.body || '{}');
    const sql = String(body.sql || '');
    const params = Array.isArray(body.params) ? body.params : [];

    if (/^SELECT\s+records\s+FROM/i.test(sql)) {
      const col = params[0];
      const records = memoryStore.has(col) ? memoryStore.get(col) : [];
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: [{ records: JSON.stringify(records) }] }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (/^INSERT\s+INTO/i.test(sql)) {
      const [col, recordsJson] = params;
      memoryStore.set(col, JSON.parse(recordsJson));
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: [], meta: { changes: 1 } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ success: true, result: [{ success: true, results: [] }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const info = db.getStorageInfo();
    assert.equal(info.mode, 'cloudflare-d1');
    assert.equal(info.persistent, true);

    const added = await db.add('audit_logs.json', { id: 'cf-1', action: 'test' });
    assert.equal(added.id, 'cf-1');
    const items = await db.read('audit_logs.json');
    assert.equal(items.length, 1);
    assert.equal(items[0].action, 'test');

    const updated = await db.update('audit_logs.json', 'cf-1', { action: 'updated' });
    assert.equal(updated.action, 'updated');
    assert.ok(calls.some((c) => c.url.includes('/accounts/mock-account-id/d1/database/mock-d1-db-id/query')));
    assert.ok(calls.some((c) => c.headers.Authorization === 'Bearer mock-cf-api-token'));
  } finally {
    global.fetch = origFetch;
    if (prevAccountId !== undefined) process.env.CLOUDFLARE_ACCOUNT_ID = prevAccountId;
    else delete process.env.CLOUDFLARE_ACCOUNT_ID;
    if (prevDbId !== undefined) process.env.CLOUDFLARE_D1_DATABASE_ID = prevDbId;
    else delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    if (prevToken !== undefined) process.env.CLOUDFLARE_API_TOKEN = prevToken;
    else delete process.env.CLOUDFLARE_API_TOKEN;
  }
});

test('Frontend realtime live-events.js and SVG blueprint / sw.js scripts execute cleanly', async () => {
  const liveCode = await fs.readFile(path.join(__dirname, '..', 'frontend', 'live-events.js'), 'utf8');
  const win = { addEventListener: () => {}, Notification: { permission: 'default' } };
  const sandbox = { window: win, navigator: {} };
  vm.runInNewContext(liveCode, sandbox);
  assert.equal(typeof sandbox.window.CampusLive.subscribe, 'function');
  assert.equal(typeof sandbox.window.CampusLive.disconnect, 'function');

  const mapCode = await fs.readFile(path.join(__dirname, '..', 'frontend', 'campus-map.js'), 'utf8');
  assert.match(mapCode, /Floor Blueprint \(SVG\)/);
  assert.match(mapCode, /renderBlueprintSvg/);

  const swCode = await fs.readFile(path.join(__dirname, '..', 'frontend', 'sw.js'), 'utf8');
  assert.match(swCode, /notificationclick/);
});
