import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './server.js';
import db from './db.js';
import { campusDateTimeMs } from './utils/campusTime.js';
import {
  checkInBooking,
  createRoomQrToken,
  notifyWaitlistForFreedSlot,
  processExpiredWaitlistHolds,
  releaseExpiredNoShows,
  verifyRoomQrToken,
} from './services/smartCampusOps.js';
import {
  encryptWebPushPayload,
  getOrCreateVapidKeys,
  sendWebPushForNotification,
} from './services/webPushService.js';
import { executeSmartAsk, parseSmartAskQuery } from './services/smartAsk.js';
import {
  checkAccountLoginLock,
  clearAccountLoginLock,
  recordFailedLoginAttempt,
} from './services/securityLimits.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;
let adminCookie;
let originalSettings;

const TRACKED_ARRAY_FILES = [
  'users.json',
  'students.json',
  'teachers.json',
  'departments.json',
  'classrooms.json',
  'laboratories.json',
  'timetable.json',
  'timetable_overrides.json',
  'classroom_reservations.json',
  'lab_bookings.json',
  'waitlist.json',
  'notifications.json',
  'push_subscriptions.json',
  'audit_logs.json',
  'security_limits.json',
];
const initialIdsByFile = new Map();

function nextFutureDate(daysAhead = 8) {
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

function decryptRfc8291Aes128Gcm(encryptedBuf, receiverPrivateEcdh, authSecret) {
  const salt = encryptedBuf.subarray(0, 16);
  const idLen = encryptedBuf.readUInt8(20);
  const asPublic = encryptedBuf.subarray(21, 21 + idLen);
  const bodyAndTag = encryptedBuf.subarray(21 + idLen);
  const ciphertext = bodyAndTag.subarray(0, bodyAndTag.length - 16);
  const tag = bodyAndTag.subarray(bodyAndTag.length - 16);

  const shared = receiverPrivateEcdh.computeSecret(asPublic);
  const uaPublic = receiverPrivateEcdh.getPublicKey();
  const authInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, authInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(padded[padded.length - 1], 0x02);
  return JSON.parse(padded.subarray(0, padded.length - 1).toString('utf8'));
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
});

test.after(async () => {
  for (const file of TRACKED_ARRAY_FILES) {
    const allowedIds = initialIdsByFile.get(file);
    await db.mutate(file, (records) => {
      const kept = records.filter((r) => r && allowedIds.has(r.id));
      if (kept.length === records.length) return { changed: false, value: null };
      records.splice(0, records.length, ...kept);
      return { changed: true, value: null };
    });
  }
  await db.write('settings.json', originalSettings);
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('Timezone-safe campusDateTimeMs evaluates Asia/Kolkata check-in & no-show windows identically on UTC hosts', async () => {
  // 2026-12-12 09:00 IST == 2026-12-12 03:30:00Z
  const istStartMs = campusDateTimeMs('2026-12-12', '09:00', 'Asia/Kolkata');
  assert.equal(new Date(istStartMs).toISOString(), '2026-12-12T03:30:00.000Z');

  const rooms = await db.read('classrooms.json');
  const room = rooms.find((r) => r && r.active !== false);
  const booking = await db.add('classroom_reservations.json', {
    classroomId: room.id,
    studentId: 'tz-student-1',
    date: '2026-12-12',
    startTime: '09:00',
    endTime: '10:00',
    status: 'confirmed',
    createdAt: new Date().toISOString(),
  });

  // 08:20 IST (02:50Z) -> too early (window opens 30m before at 08:30 IST)
  const early = await checkInBooking({
    kind: 'classroom',
    bookingId: booking.id,
    actor: { userId: 'tz-student-1', role: 'student' },
    now: new Date('2026-12-12T02:50:00.000Z'),
    timeZone: 'Asia/Kolkata',
  });
  assert.equal(early.status, 409);

  // 08:35 IST (03:05Z) -> allowed
  const ok = await checkInBooking({
    kind: 'classroom',
    bookingId: booking.id,
    actor: { userId: 'tz-student-1', role: 'student' },
    now: new Date('2026-12-12T03:05:00.000Z'),
    timeZone: 'Asia/Kolkata',
  });
  assert.equal(ok.status, 200);

  // Unchecked booking: no-show sweep at 09:05 IST (03:35Z) must NOT release; at 09:20 IST (03:50Z) MUST release
  const unchecked = await db.add('classroom_reservations.json', {
    classroomId: room.id,
    studentId: 'tz-student-2',
    date: '2026-12-12',
    startTime: '09:00',
    endTime: '10:00',
    status: 'confirmed',
    createdAt: new Date().toISOString(),
  });
  const premature = await releaseExpiredNoShows({
    now: new Date('2026-12-12T03:35:00.000Z'),
    graceMinutes: 15,
    force: true,
    timeZone: 'Asia/Kolkata',
  });
  assert.equal(premature.released.some((r) => r.id === unchecked.id), false);

  const due = await releaseExpiredNoShows({
    now: new Date('2026-12-12T03:50:00.000Z'),
    graceMinutes: 15,
    force: true,
    timeZone: 'Asia/Kolkata',
  });
  assert.equal(due.released.some((r) => r.id === unchecked.id), true);
});

test('db.query pushes relational filters and db.rpc runs atomic Cloudflare D1 queries cleanly', async () => {
  const localRooms = await db.query('classrooms.json', { active: true });
  assert.ok(localRooms.length > 0);
  const localRpc = await db.rpc('reserve_classroom_atomic', {});
  assert.equal(localRpc.skipped, true);

  const prevAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const prevDbId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const prevToken = process.env.CLOUDFLARE_API_TOKEN;
  const prevMode = process.env.CLOUDFLARE_STORAGE_MODE;
  const origFetch = global.fetch;
  const seen = [];

  process.env.CLOUDFLARE_ACCOUNT_ID = 'mock-acct';
  process.env.CLOUDFLARE_D1_DATABASE_ID = 'mock-db';
  process.env.CLOUDFLARE_API_TOKEN = 'mock-token';
  process.env.CLOUDFLARE_STORAGE_MODE = 'relational';

  global.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body || '{}');
    seen.push({ url: String(url), sql: String(body.sql || ''), params: body.params || [] });
    if (/INSERT\s+INTO\s+campus_classroom_reservations/i.test(body.sql || '')) {
      return new Response(
        JSON.stringify({ success: true, result: [{ success: true, results: [], meta: { changes: 1 } }] }),
        { status: 200 }
      );
    }
    if (/INSERT\s+INTO\s+campus_rate_limits/i.test(body.sql || '')) {
      return new Response(
        JSON.stringify({
          success: true,
          result: [{ success: true, results: [{ count: 1, reset_at: Date.now() + 60000 }] }],
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        success: true,
        result: [{
          success: true,
          results: [{ data: JSON.stringify({ id: 'res-q1', classroomId: 'room-1', date: '2026-12-25', active: true }) }],
        }],
      }),
      { status: 200 }
    );
  };

  try {
    const queried = await db.query('classroom_reservations.json', { date: '2026-12-25', classroomId: 'room-1', active: true });
    assert.equal(queried.length, 1);
    assert.match(seen[0].sql, /WHERE date = \? AND classroom_id = \? AND active = \?/);
    assert.deepEqual(seen[0].params.slice(0, 3), ['2026-12-25', 'room-1', 1]);

    const rpcRes = await db.rpc('reserve_classroom_atomic', {
      p_id: 'rpc-1',
      p_classroom_id: 'room-1',
      p_student_id: 'stu-1',
      p_date: '2026-12-25',
      p_start_time: '10:00',
      p_end_time: '11:00',
      p_payload: { id: 'rpc-1', status: 'confirmed' },
    });
    assert.equal(rpcRes.ok, true);
    assert.equal(rpcRes.data.inserted, true);

    const rateRes = await db.rpc('consume_rate_limit', { p_bucket_key: 'rl:test', p_window_ms: 60000, p_max: 5 });
    assert.equal(rateRes.ok, true);
    assert.equal(rateRes.data.allowed, true);
    assert.equal(rateRes.data.count, 1);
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

test('FIFO waitlist priority holds protect the first student in queue and cascade on decline/expiry', async () => {
  const ts = Date.now();
  const dateKey = nextFutureDate(10);
  const stuAEmail = `fifo.a.${ts}@college.edu`;
  const stuBEmail = `fifo.b.${ts}@college.edu`;
  const stuCEmail = `fifo.c.${ts}@college.edu`;

  await Promise.all([
    fetch(`${baseUrl}/api/admin/students`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: JSON.stringify({ fullName: 'FIFO A', email: stuAEmail, password: 'Student@123' }) }),
    fetch(`${baseUrl}/api/admin/students`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: JSON.stringify({ fullName: 'FIFO B', email: stuBEmail, password: 'Student@123' }) }),
    fetch(`${baseUrl}/api/admin/students`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: JSON.stringify({ fullName: 'FIFO C', email: stuCEmail, password: 'Student@123' }) }),
  ]);

  const [cookieA, cookieB, cookieC] = await Promise.all([
    loginAs(stuAEmail, 'Student@123'),
    loginAs(stuBEmail, 'Student@123'),
    loginAs(stuCEmail, 'Student@123'),
  ]);

  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `FIFO-${ts}`, building: 'Main Building', floor: '1', capacity: 45 }),
  });
  assert.equal(roomRes.status, 201);
  const room = await roomRes.json();

  // Student A reserves 14:00-15:00
  const bookARes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieA },
    body: JSON.stringify({ classroomId: room.id, date: dateKey, startTime: '14:00', endTime: '15:00' }),
  });
  assert.equal(bookARes.status, 201);
  const bookedA = await bookARes.json();

  // Student B joins waitlist first, then Student C joins 20ms later
  const waitBRes = await fetch(`${baseUrl}/api/student/waitlist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieB },
    body: JSON.stringify({ resourceKind: 'classroom', resourceId: room.id, date: dateKey, startTime: '14:00', endTime: '15:00' }),
  });
  assert.equal(waitBRes.status, 201);
  const { entry: entryB } = await waitBRes.json();

  await new Promise((r) => setTimeout(r, 20));
  const waitCRes = await fetch(`${baseUrl}/api/student/waitlist`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieC },
    body: JSON.stringify({ resourceKind: 'classroom', resourceId: room.id, date: dateKey, startTime: '14:00', endTime: '15:00' }),
  });
  assert.equal(waitCRes.status, 201);
  const { entry: entryC } = await waitCRes.json();

  // Student A cancels -> Student B gets FIFO priority hold; Student C remains waiting
  const cancelARes = await fetch(`${baseUrl}/api/student/classroom-reservations/${encodeURIComponent(bookedA.id)}`, {
    method: 'DELETE',
    headers: { Cookie: cookieA },
  });
  assert.equal(cancelARes.status, 200);

  const listB = await (await fetch(`${baseUrl}/api/student/waitlist`, { headers: { Cookie: cookieB } })).json();
  const listC = await (await fetch(`${baseUrl}/api/student/waitlist`, { headers: { Cookie: cookieC } })).json();
  const bState = listB.waitlist.find((w) => w.id === entryB.id);
  const cState = listC.waitlist.find((w) => w.id === entryC.id);
  assert.equal(bState.status, 'notified');
  assert.ok(bState.holdExpiresAt);
  assert.equal(cState.status, 'waiting');

  // Student C trying to hijack the freed slot directly is blocked with 409 during B's priority hold
  const hijackRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieC },
    body: JSON.stringify({ classroomId: room.id, date: dateKey, startTime: '14:00', endTime: '15:00' }),
  });
  assert.equal(hijackRes.status, 409);

  // Student B declines -> hold immediately cascades to Student C
  const declineRes = await fetch(`${baseUrl}/api/student/waitlist/${encodeURIComponent(entryB.id)}/decline`, {
    method: 'POST',
    headers: { Cookie: cookieB },
  });
  assert.equal(declineRes.status, 200);

  const listCAfter = await (await fetch(`${baseUrl}/api/student/waitlist`, { headers: { Cookie: cookieC } })).json();
  assert.equal(listCAfter.waitlist.find((w) => w.id === entryC.id).status, 'notified');

  // Student C claims slot in one tap -> 201 reservation created and waitlist marked claimed
  const claimRes = await fetch(`${baseUrl}/api/student/waitlist/${encodeURIComponent(entryC.id)}/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieC },
  });
  assert.equal(claimRes.status, 201);
  const claimBody = await claimRes.json();
  assert.equal(claimBody.reservation.classroomId, room.id);

  // Also test expiration cascade via processExpiredWaitlistHolds
  const expBook = await db.add('waitlist.json', {
    resourceKind: 'classroom',
    resourceId: room.id,
    date: dateKey,
    startTime: '16:00',
    endTime: '17:00',
    userId: 'exp-user-1',
    status: 'notified',
    holdExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    active: true,
    createdAt: new Date(Date.now() - 120_000).toISOString(),
  });
  const nextWaiter = await db.add('waitlist.json', {
    resourceKind: 'classroom',
    resourceId: room.id,
    date: dateKey,
    startTime: '16:00',
    endTime: '17:00',
    userId: 'exp-user-2',
    status: 'waiting',
    active: true,
    createdAt: new Date().toISOString(),
  });
  const expiredOut = await processExpiredWaitlistHolds();
  assert.ok(expiredOut.expired.some((e) => e.id === expBook.id));
  const promoted = await db.getById('waitlist.json', nextWaiter.id);
  assert.equal(promoted.status, 'notified');
});

test('Physical QR check-in token verification blocks remote check-in when enabled and validates HMAC tokens', async () => {
  const ts = Date.now();
  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `QR-${ts}`, building: 'AI Building', floor: '2', capacity: 35 }),
  });
  const room = await roomRes.json();

  const stuEmail = `qr.stu.${ts}@college.edu`;
  await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'QR Student', email: stuEmail, password: 'Student@123' }),
  });
  const stuCookie = await loginAs(stuEmail, 'Student@123');
  const me = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: stuCookie } })).json();

  // Student cannot fetch admin QR token endpoint; room status does not leak qrToken to student
  const forbiddenQr = await fetch(`${baseUrl}/api/admin/rooms/${encodeURIComponent(room.id)}/qr`, { headers: { Cookie: stuCookie } });
  assert.equal(forbiddenQr.status, 403);
  const stuRoomStatus = await (await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(room.id)}/status`, { headers: { Cookie: stuCookie } })).json();
  assert.equal(stuRoomStatus.qrToken, undefined);

  // Admin gets valid qrToken
  const adminQrRes = await fetch(`${baseUrl}/api/admin/rooms/${encodeURIComponent(room.id)}/qr`, { headers: { Cookie: adminCookie } });
  assert.equal(adminQrRes.status, 200);
  const { qrToken } = await adminQrRes.json();
  assert.equal(verifyRoomQrToken('classroom', room.id, qrToken), true);
  assert.equal(verifyRoomQrToken('classroom', room.id, '000000000000000000000000'), false);

  // Enable requirePhysicalQrToken
  await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ reservations: { requirePhysicalQrToken: true } }),
  });

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const booking = await db.add('classroom_reservations.json', {
    classroomId: room.id,
    studentId: me.user.id,
    date: today,
    startTime: '00:00',
    endTime: '23:59',
    status: 'confirmed',
    createdAt: now.toISOString(),
  });

  // Missing qrToken -> 403
  const missingQr = await fetch(`${baseUrl}/api/bookings/check-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ kind: 'classroom', bookingId: booking.id }),
  });
  assert.equal(missingQr.status, 403);

  // Forged qrToken -> 403
  const forgedQr = await fetch(`${baseUrl}/api/bookings/check-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ kind: 'classroom', bookingId: booking.id, qrToken: createRoomQrToken('classroom', 'other-room') }),
  });
  assert.equal(forgedQr.status, 403);

  // Authentic qrToken -> 200
  const validQr = await fetch(`${baseUrl}/api/bookings/check-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ kind: 'classroom', bookingId: booking.id, qrToken }),
  });
  assert.equal(validQr.status, 200);
  const validBody = await validQr.json();
  assert.equal(validBody.booking.checkedInVia, 'qr_scan');
});

test('Web Push VAPID configuration, RFC 8291 aes128gcm encryption, and auto-prune on 410 work end-to-end', async () => {
  const stuCookie = await loginAs('student@campusspace.local', 'Student@123');
  const cfgRes = await fetch(`${baseUrl}/api/notifications/push-config`, { headers: { Cookie: stuCookie } });
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.equal(cfg.configured, true);
  assert.ok(cfg.publicKey.length > 30);

  const clientEcdh = crypto.createECDH('prime256v1');
  clientEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const endpoint = `https://push.example.test/sub/${Date.now()}`;

  const subRes = await fetch(`${baseUrl}/api/notifications/push-subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({
      endpoint,
      keys: {
        p256dh: clientEcdh.getPublicKey().toString('base64url'),
        auth: authSecret.toString('base64url'),
      },
    }),
  });
  assert.equal(subRes.status, 201);

  const me = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: stuCookie } })).json();
  const keys = await getOrCreateVapidKeys();
  let capturedRequest = null;

  const pushOutcome = await sendWebPushForNotification(
    {
      userId: me.user.id,
      title: 'Waitlist Ready',
      message: 'Claim your classroom within 10 minutes.',
      type: 'waitlist_opened',
    },
    {
      fetchImpl: async (url, opts) => {
        capturedRequest = { url, opts };
        return new Response(null, { status: 201 });
      },
    }
  );
  assert.equal(pushOutcome.sent, 1);
  assert.equal(capturedRequest.url, endpoint);
  assert.equal(capturedRequest.opts.headers['Content-Encoding'], 'aes128gcm');
  assert.match(capturedRequest.opts.headers.Authorization, /^vapid t=[^,]+, k=/);

  // Verify VAPID ES256 signature with server's public key
  const jwtStr = capturedRequest.opts.headers.Authorization.match(/t=([^,]+)/)[1];
  const [h64, p64, s64] = jwtStr.split('.');
  const rawPub = Buffer.from(keys.publicKey, 'base64url');
  const pubKeyObj = crypto.createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: rawPub.subarray(1, 33).toString('base64url'),
      y: rawPub.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
  const sigValid = crypto.verify(
    'sha256',
    Buffer.from(`${h64}.${p64}`, 'utf8'),
    { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
    Buffer.from(s64, 'base64url')
  );
  assert.equal(sigValid, true);

  // Decrypt RFC 8291 body using receiver ECDH private key
  const decrypted = decryptRfc8291Aes128Gcm(capturedRequest.opts.body, clientEcdh, authSecret);
  assert.equal(decrypted.title, 'Waitlist Ready');
  assert.equal(decrypted.type, 'waitlist_opened');

  // 410 Gone prunes stale subscription automatically
  const pruneOutcome = await sendWebPushForNotification(
    { userId: me.user.id, title: 'Gone Test', message: 'Prune check' },
    { fetchImpl: async () => new Response(null, { status: 410 }) }
  );
  assert.equal(pruneOutcome.pruned, 1);
  const subsAfter = await db.read('push_subscriptions.json');
  assert.equal(subsAfter.some((s) => s.endpoint === endpoint), false);

  // Also test direct encryptWebPushPayload error guard
  assert.throws(() => encryptWebPushPayload({ keys: { p256dh: 'bad', auth: 'bad' } }, {}), /Invalid Web Push/);
});

test('Temporary Timetable Overrides block rooms for exams and free cancelled classes without mutating timetable.json', async () => {
  const ts = Date.now();
  const dateKey = nextFutureDate(13);
  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `OVR-${ts}`, building: 'Main Building', floor: '1', capacity: 50 }),
  });
  const room = await roomRes.json();

  // Exam override 10:00-12:00 blocks student booking & marks room in_class on floor map
  const ovrRes = await fetch(`${baseUrl}/api/admin/timetable-overrides`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      title: 'Mid-Sem DBMS Practical',
      mode: 'exam',
      classroomId: room.id,
      startDate: dateKey,
      endDate: dateKey,
      startTime: '10:00',
      endTime: '12:00',
    }),
  });
  assert.equal(ovrRes.status, 201);
  const { override } = await ovrRes.json();

  const stuCookie = await loginAs('student@campusspace.local', 'Student@123');
  const blockedRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ classroomId: room.id, date: dateKey, startTime: '10:30', endTime: '11:30' }),
  });
  assert.equal(blockedRes.status, 409);

  const floorData = await (await fetch(
    `${baseUrl}/api/campus-map/floor-status?date=${encodeURIComponent(dateKey)}&startTime=10:30&endTime=11:30`,
    { headers: { Cookie: adminCookie } }
  )).json();
  const tile = floorData.rooms.find((r) => r.id === room.id);
  assert.equal(tile.status, 'in_class');
  assert.match(tile.detail, /Exam: Mid-Sem DBMS Practical/i);

  // Removing override restores availability
  const delRes = await fetch(`${baseUrl}/api/admin/timetable-overrides/${encodeURIComponent(override.id)}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(delRes.status, 200);

  const okRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ classroomId: room.id, date: dateKey, startTime: '10:30', endTime: '11:30' }),
  });
  assert.equal(okRes.status, 201);

  // cancel_class override frees a scheduled timetable slot on a specific date
  const ttEntries = await db.read('timetable.json');
  const scheduled = ttEntries.find((e) => e && e.active !== false && e.classroomId && e.day && e.startTime && e.endTime);
  if (scheduled) {
    // Pick next future date matching scheduled.day
    const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const targetDayIdx = weekdays.findIndex((d) => d.toLowerCase() === String(scheduled.day).toLowerCase());
    let cancelDate = nextFutureDate(1);
    for (let d = 1; d <= 14; d += 1) {
      const candidate = nextFutureDate(d);
      const wd = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${candidate}T00:00:00.000Z`));
      if (weekdays.indexOf(wd) === targetDayIdx) {
        cancelDate = candidate;
        break;
      }
    }
    const cancelOvr = await fetch(`${baseUrl}/api/admin/timetable-overrides`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Faculty Seminar Cancelled',
        mode: 'cancel_class',
        classroomId: scheduled.classroomId,
        targetTimetableId: scheduled.id,
        startDate: cancelDate,
        endDate: cancelDate,
        startTime: scheduled.startTime,
        endTime: scheduled.endTime,
      }),
    });
    assert.equal(cancelOvr.status, 201);
    const searchFree = await (await fetch(`${baseUrl}/api/student/classrooms/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
      body: JSON.stringify({ date: cancelDate, startTime: scheduled.startTime, endTime: scheduled.endTime, minCapacity: 1 }),
    })).json();
    assert.ok(searchFree.classrooms.some((r) => r.id === scheduled.classroomId));
  }
});

test('Smart Ask schedule-gap awareness, persistent login lockouts, and updated frontend modules work cleanly', async () => {
  const parsedGap = parseSmartAskQuery('quiet room between my classes tomorrow');
  assert.equal(parsedGap.intent, 'schedule_gap');
  assert.equal(parsedGap.roomTypeHint, 'Quiet Study');

  const gapResult = await executeSmartAsk({
    query: 'free room between my classes tomorrow',
    actor: { role: 'student', userId: 'test-stu', studentId: 'test-stu' },
  });
  assert.equal(gapResult.intent, 'schedule_gap');
  assert.ok(Array.isArray(gapResult.scheduleGaps));

  // Persistent account lockout in security_limits.json
  const lockEmail = `persist.lock.${Date.now()}@college.edu`;
  for (let i = 0; i < 8; i += 1) {
    await recordFailedLoginAttempt(lockEmail);
  }
  const lockedSec = await checkAccountLoginLock(lockEmail);
  assert.ok(lockedSec && lockedSec > 0);
  const storedLimits = await db.read('security_limits.json');
  assert.ok(storedLimits.some((r) => r && r.id === `acct:${lockEmail}` && r.count === 8));
  await clearAccountLoginLock(lockEmail);

  // Verify updated frontend scripts parse cleanly in strict vm syntax check
  for (const file of ['live-events.js', 'room.js', 'classrooms-admin.js', 'admin-extra.js', 'student.js']) {
    const code = await fs.readFile(path.join(__dirname, '..', 'frontend', file), 'utf8');
    new vm.Script(code, { filename: file });
  }
});
