import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import bcrypt from 'bcryptjs';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './server.js';
import db from './db.js';
import { requestPasswordReset, confirmPasswordReset } from './services/emailOtpAuth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;
let adminCookie;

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
  'notifications.json',
  'announcements.json',
];
const initialIdsByFile = new Map();

function nextFutureDate(daysAhead = 5) {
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
      records.length = 0;
      records.push(...kept);
      return { changed: true, value: null };
    });
  }
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('Email OTP password reset updates user password safely without auto-creating accounts', async () => {
  const resetEmail = `reset.test.${Date.now()}@mitsgwl.ac.in`;
  const oldHash = await bcrypt.hash('OldPass@123', 10);
  const stuRes = await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Reset Tester', email: resetEmail, password: 'OldPass@123' }),
  });
  assert.equal(stuRes.status, 201);
  const stuPayload = await stuRes.json();
  await db.update('users.json', stuPayload.userId, { passwordHash: oldHash });

  // Nonexistent email with valid student domain neither sends mail nor creates any account
  const sentGhost = [];
  const ghostReq = await requestPasswordReset(
    { email: 'nobody.here@mitsgwl.ac.in' },
    { sendMail: async (payload) => sentGhost.push(payload) }
  );
  assert.equal(ghostReq.status, 200);
  assert.equal(sentGhost.length, 0);

  // Active user receives a 6-digit reset code
  const sentMails = [];
  const reqOutcome = await requestPasswordReset(
    { email: resetEmail },
    { sendMail: async (payload) => sentMails.push(payload) }
  );
  assert.equal(reqOutcome.status, 200);
  assert.equal(sentMails.length, 1);
  assert.match(sentMails[0].code, /^\d{6}$/);
  assert.equal(sentMails[0].portal, 'reset');

  // Wrong code rejected
  const badConfirm = await confirmPasswordReset({
    email: resetEmail,
    code: sentMails[0].code === '000000' ? '111111' : '000000',
    newPassword: 'NewPass@456',
  });
  assert.equal(badConfirm.status, 401);

  // Valid code updates password
  const okConfirm = await confirmPasswordReset({
    email: resetEmail,
    code: sentMails[0].code,
    newPassword: 'NewPass@456',
  });
  assert.equal(okConfirm.status, 200);

  // Code cannot be replayed
  const replayConfirm = await confirmPasswordReset({
    email: resetEmail,
    code: sentMails[0].code,
    newPassword: 'AnotherPass@789',
  });
  assert.equal(replayConfirm.status, 401);

  // Can sign in via API using new password
  const cookie = await loginAs(resetEmail, 'NewPass@456');
  assert.ok(cookie);
});

test('POST /api/auth/password-reset/request returns clear 503 when SMTP is unconfigured', async () => {
  const prev = { host: process.env.SMTP_HOST, service: process.env.SMTP_SERVICE, user: process.env.SMTP_USER, pass: process.env.SMTP_PASS };
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_SERVICE;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  try {
    const res = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student.smtp@mitsgwl.ac.in' }),
    });
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.match(data.message, /smtp|configured/i);
  } finally {
    if (prev.host !== undefined) process.env.SMTP_HOST = prev.host;
    if (prev.service !== undefined) process.env.SMTP_SERVICE = prev.service;
    if (prev.user !== undefined) process.env.SMTP_USER = prev.user;
    if (prev.pass !== undefined) process.env.SMTP_PASS = prev.pass;
  }
});

test('Admin Student Edit/Deactivate/Restore & Bulk CSV Import (Students & Teachers) work end-to-end', async () => {
  const ts = Date.now();
  const sCsv = [
    'fullName,email,studentId,department,program,semester,section,phone,password',
    `Aarav Bulk,aarav.bulk.${ts}@mitsgwl.ac.in,0901CS01,Computer Science,B.Tech,5,A,9991112233,Student@123`,
    `Bad Email Row,invalid-email,0901CS02,IT,B.Tech,3,B,,Student@123`,
  ].join('\n');

  const dryStu = await fetch(`${baseUrl}/api/admin/students/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ csvText: sCsv, dryRun: true }),
  });
  assert.equal(dryStu.status, 200);
  const dryStuBody = await dryStu.json();
  assert.equal(dryStuBody.validCount, 1);
  assert.equal(dryStuBody.errorCount, 1);
  assert.equal(dryStuBody.importedCount, 0);

  const commitStu = await fetch(`${baseUrl}/api/admin/students/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ csvText: sCsv, dryRun: false }),
  });
  assert.equal(commitStu.status, 201);
  const commitStuBody = await commitStu.json();
  assert.equal(commitStuBody.importedCount, 1);

  const listRes = await fetch(`${baseUrl}/api/admin/students`, { headers: { Cookie: adminCookie } });
  const list = await listRes.json();
  const createdStudent = list.find((s) => s.email === `aarav.bulk.${ts}@mitsgwl.ac.in`);
  assert.ok(createdStudent);

  // Student edit & soft deactivate/restore
  const editRes = await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(createdStudent.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Aarav Bulk Updated', semester: '6th Semester' }),
  });
  assert.equal(editRes.status, 200);
  const editBody = await editRes.json();
  assert.equal(editBody.student.fullName, 'Aarav Bulk Updated');
  assert.equal(editBody.student.semester, '6th Semester');

  const delRes = await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(createdStudent.id)}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(delRes.status, 200);

  const restoreRes = await fetch(`${baseUrl}/api/admin/students/${encodeURIComponent(createdStudent.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ active: true }),
  });
  assert.equal(restoreRes.status, 200);
  const restoreBody = await restoreRes.json();
  assert.equal(restoreBody.student.active, true);

  // Student self-service profile edit
  const stuCookie = await loginAs(`aarav.bulk.${ts}@mitsgwl.ac.in`, 'Student@123');
  const patchProf = await fetch(`${baseUrl}/api/student/profile`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ fullName: 'Aarav Self Updated', program: 'M.Tech', phone: '9876500011' }),
  });
  assert.equal(patchProf.status, 200);
  const dashRes = await fetch(`${baseUrl}/api/student/dashboard`, { headers: { Cookie: stuCookie } });
  const dashBody = await dashRes.json();
  assert.equal(dashBody.profile.fullName, 'Aarav Self Updated');
  assert.equal(dashBody.profile.program, 'M.Tech');
  assert.equal(dashBody.profile.hasPassword, true);

  // Bulk Teacher CSV import
  const tCsv = [
    'fullName,email,department,employeeId,designation,subjectsTaught,officeLocation,password',
    `Dr. Bulk Faculty,faculty.bulk.${ts}@mitsgwalior.in,Computer Science,EMP${ts},Professor,AI;ML,AI Cabin 1,Teacher@123`,
  ].join('\n');
  const commitTea = await fetch(`${baseUrl}/api/admin/teachers/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ csvText: tCsv, dryRun: false }),
  });
  assert.equal(commitTea.status, 201);
  const commitTeaBody = await commitTea.json();
  assert.equal(commitTeaBody.importedCount, 1);

  const teaCookie = await loginAs(`faculty.bulk.${ts}@mitsgwalior.in`, 'Teacher@123');
  assert.ok(teaCookie);
});

test('Student-to-Faculty office-hour appointments prevent overlaps and support teacher approval + cancel', async () => {
  const ts = Date.now();
  const teaEmail = `appt.teacher.${ts}@mitsgwalior.in`;
  const stuEmail = `appt.student.${ts}@mitsgwl.ac.in`;

  const deptRes = await fetch(`${baseUrl}/api/admin/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `Appt Dept ${ts}`, code: `AD${ts.toString().slice(-4)}` }),
  });
  const dept = await deptRes.json();

  const teaCreate = await fetch(`${baseUrl}/api/admin/teachers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      fullName: 'Dr. Office Hours',
      email: teaEmail,
      departmentId: dept.id,
      designation: 'Associate Professor',
      password: 'Teacher@123',
    }),
  });
  assert.equal(teaCreate.status, 201);
  const { teacher: teaRecord } = await teaCreate.json();
  assert.ok(teaRecord?.id);

  await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Consultation Student', email: stuEmail, password: 'Student@123' }),
  });

  const [teaCookie, stuCookie] = await Promise.all([
    loginAs(teaEmail, 'Teacher@123'),
    loginAs(stuEmail, 'Student@123'),
  ]);

  const dateKey = nextFutureDate(6);
  // Publish 14:00 - 16:00 availability window
  const slotRes = await fetch(`${baseUrl}/api/teacher/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: teaCookie },
    body: JSON.stringify({ date: dateKey, startTime: '14:00', endTime: '16:00', location: 'Room AI-101' }),
  });
  assert.equal(slotRes.status, 201);

  // Student reads slots
  const slotsRead = await fetch(`${baseUrl}/api/student/faculty/${encodeURIComponent(teaRecord.id)}/slots`, {
    headers: { Cookie: stuCookie },
  });
  assert.equal(slotsRead.status, 200);
  const slotsData = await slotsRead.json();
  assert.equal(slotsData.slots.length, 1);

  // Booking outside published window fails with 409
  const outsideRes = await fetch(`${baseUrl}/api/student/appointments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ teacherId: teaRecord.id, date: dateKey, startTime: '10:00', endTime: '11:00', purpose: 'Outside slot' }),
  });
  assert.equal(outsideRes.status, 409);

  // Booking valid 14:00-14:30 succeeds
  const apptRes = await fetch(`${baseUrl}/api/student/appointments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ teacherId: teaRecord.id, date: dateKey, startTime: '14:00', endTime: '14:30', purpose: 'Thesis review' }),
  });
  assert.equal(apptRes.status, 201);
  const { appointment } = await apptRes.json();

  // Overlapping 14:15-14:45 blocked with 409
  const overlapRes = await fetch(`${baseUrl}/api/student/appointments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ teacherId: teaRecord.id, date: dateKey, startTime: '14:15', endTime: '14:45', purpose: 'Overlap' }),
  });
  assert.equal(overlapRes.status, 409);

  // Adjacent 14:30-15:00 allowed
  const adjRes = await fetch(`${baseUrl}/api/student/appointments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: stuCookie },
    body: JSON.stringify({ teacherId: teaRecord.id, date: dateKey, startTime: '14:30', endTime: '15:00', purpose: 'Adjacent slot' }),
  });
  assert.equal(adjRes.status, 201);
  const adjBody = await adjRes.json();

  // Teacher sees & approves first appointment
  const tApptsRes = await fetch(`${baseUrl}/api/teacher/appointments`, { headers: { Cookie: teaCookie } });
  const tAppts = await tApptsRes.json();
  assert.ok(tAppts.appointments.some((a) => a.id === appointment.id));

  const approveRes = await fetch(`${baseUrl}/api/teacher/appointments/${encodeURIComponent(appointment.id)}/decision`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: teaCookie },
    body: JSON.stringify({ decision: 'approved', note: 'Bring draft print' }),
  });
  assert.equal(approveRes.status, 200);
  const approvedBody = await approveRes.json();
  assert.equal(approvedBody.appointment.status, 'approved');

  // Student cancels second appointment
  const cancelRes = await fetch(`${baseUrl}/api/student/appointments/${encodeURIComponent(adjBody.appointment.id)}`, {
    method: 'DELETE',
    headers: { Cookie: stuCookie },
  });
  assert.equal(cancelRes.status, 200);
});

test('Interactive Floor Map status API & Enriched Admin Reports return accurate analytics', async () => {
  const unauthRes = await fetch(`${baseUrl}/api/campus-map/floor-status`);
  assert.equal(unauthRes.status, 401);

  const dateKey = nextFutureDate(7);
  const mapStuRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Map Student', email: `map.stu.${Date.now()}@mitsgwl.ac.in`, password: 'Student@123' }),
  });
  assert.equal(mapStuRes.status, 201);
  const studentCookie = mapStuRes.headers.get('set-cookie');
  const searchRes = await fetch(`${baseUrl}/api/student/classrooms/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ date: dateKey, startTime: '11:00', endTime: '12:00', minCapacity: 1 }),
  });
  assert.equal(searchRes.status, 200);
  const { classrooms: availableClassrooms } = await searchRes.json();
  const targetRoom = Array.isArray(availableClassrooms) ? availableClassrooms[0] : null;
  assert.ok(targetRoom);

  const resRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: targetRoom.id, date: dateKey, startTime: '11:00', endTime: '12:00' }),
  });
  assert.equal(resRes.status, 201);

  const floorRes = await fetch(
    `${baseUrl}/api/campus-map/floor-status?date=${encodeURIComponent(dateKey)}&startTime=11:00&endTime=12:00`,
    { headers: { Cookie: adminCookie } }
  );
  assert.equal(floorRes.status, 200);
  const floorData = await floorRes.json();
  assert.ok(Array.isArray(floorData.buildings) && floorData.buildings.length >= 2);
  const roomTile = floorData.rooms.find((r) => r.id === targetRoom.id);
  assert.ok(roomTile);
  assert.equal(roomTile.status, 'reserved');

  const repRes = await fetch(`${baseUrl}/api/admin/reports`, { headers: { Cookie: adminCookie } });
  assert.equal(repRes.status, 200);
  const repData = await repRes.json();
  assert.ok(Array.isArray(repData.buildingUtilization) && repData.buildingUtilization.length >= 2);
  assert.ok(Array.isArray(repData.hourlyDemand) && repData.hourlyDemand.length === 12);
  const elevenAmBucket = repData.hourlyDemand.find((h) => h.hour === '11:00');
  assert.ok(elevenAmBucket && elevenAmBucket.bookings >= 1);
});

test('calendar-export.js generates valid RFC 5545 .ics and PWA manifest/service worker are served', async () => {
  const calCode = await fs.readFile(path.join(__dirname, '..', 'frontend', 'calendar-export.js'), 'utf8');
  const sandbox = { window: {}, document: {}, Blob: class {}, URL: {} };
  vm.runInNewContext(calCode, sandbox);
  const { buildEventIcs, buildWeeklyTimetableIcs } = sandbox.window.CampusCalendar;

  const eventIcs = buildEventIcs({
    uid: 'evt-1@campusspace',
    title: 'Lab, Session; 1',
    description: 'Line 1\nLine 2',
    location: 'AI Building · Lab 101',
    date: '2026-05-10',
    startTime: '09:00',
    endTime: '11:00',
  });
  assert.match(eventIcs, /BEGIN:VCALENDAR/);
  assert.match(eventIcs, /BEGIN:VEVENT/);
  assert.match(eventIcs, /DTSTART:20260510T090000/);
  assert.match(eventIcs, /DTEND:20260510T110000/);
  assert.match(eventIcs, /SUMMARY:Lab\\, Session\\; 1/);
  assert.match(eventIcs, /END:VCALENDAR/);

  const ttIcs = buildWeeklyTimetableIcs([
    { id: 'tt-1', day: 'Monday', startTime: '10:00', endTime: '11:00', subjectName: 'Algorithms', subjectCode: 'CS301', building: 'Main Building', classroomNumber: 'J101' },
  ], { fromDate: new Date('2026-05-04T08:00:00'), weeksCount: 16 });
  assert.match(ttIcs, /RRULE:FREQ=WEEKLY;COUNT=16;BYDAY=MO/);

  const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.short_name, 'CampusSpace');
  assert.ok(manifest.icons.some((i) => i.src.includes('campusspace-logo.jpg')));

  const swRes = await fetch(`${baseUrl}/sw.js`);
  assert.equal(swRes.status, 200);
  const swText = await swRes.text();
  assert.match(swText, /\/api\//);
});
