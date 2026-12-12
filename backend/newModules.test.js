import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './server.js';
import db from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;
let adminCookie;
let studentCookie;

const TRACKED_ARRAY_FILES = [
  'users.json',
  'students.json',
  'teachers.json',
  'departments.json',
  'classrooms.json',
  'laboratories.json',
  'timetable.json',
  'teacher_availability.json',
  'classroom_reservations.json',
  'lab_bookings.json',
  'notifications.json',
  'announcements.json',
];
const initialIdsByFile = new Map();
let originalSettings;

function nextFutureDate(daysAhead = 5) {
  const date = new Date(Date.now() + daysAhead * 86400000);
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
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

  const [adminRes, studentRes] = await Promise.all([
    fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123' }),
    }),
    fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Module Student', email: `mod.student.${Date.now()}@mitsgwl.ac.in`, password: 'Student@123' }),
    }),
  ]);
  adminCookie = adminRes.headers.get('set-cookie');
  studentCookie = studentRes.headers.get('set-cookie');
});

test.after(async () => {
  for (const file of TRACKED_ARRAY_FILES) {
    const allowedIds = initialIdsByFile.get(file);
    await db.mutate(file, (records) => {
      const kept = records.filter((item) => item && allowedIds.has(item.id));
      if (kept.length === records.length) return { changed: false, value: 0 };
      records.splice(0, records.length, ...kept);
      return { changed: true, value: 1 };
    });
  }
  await db.write('settings.json', originalSettings);
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('Settings API validates operating hours, diagnostics, and enforces student booking policies', async () => {
  const getRes = await fetch(`${baseUrl}/api/admin/settings`, { headers: { Cookie: adminCookie } });
  assert.equal(getRes.status, 200);
  const initial = await getRes.json();
  assert.ok(['local-json', 'vercel-tmp-json', 'supabase'].includes(initial.diagnostics.storage.mode));

  const badRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      operatingHours: { startTime: '18:00', endTime: '09:00', enforceOperatingHours: true },
    }),
  });
  assert.equal(badRes.status, 400);

  // Create an isolated student and classroom so quota assertions are independent of existing bookings
  const ts = Date.now();
  const policyStudentEmail = `policy.student.${ts}@mitsgwl.ac.in`;
  const stuRes = await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'Policy Student', email: policyStudentEmail, password: 'PolicyPass@1' }),
  });
  assert.equal(stuRes.status, 201);

  const stuLogin = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: policyStudentEmail, password: 'PolicyPass@1' }),
  });
  assert.equal(stuLogin.status, 200);
  const policyCookie = stuLogin.headers.get('set-cookie');

  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `PolicyRoom-${ts}`, building: 'PolicyBlock', capacity: 30 }),
  });
  assert.equal(roomRes.status, 201);
  const room = await roomRes.json();

  try {
    // Enable operating hours 09:00-17:00 and quota max 1
    const saveRes = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        operatingHours: { startTime: '09:00', endTime: '17:00', enforceOperatingHours: true },
        reservations: { allowStudentClassrooms: true, allowStudentLabs: true, enforceBookingQuota: true, maxActiveBookingsPerStudent: 1 },
      }),
    });
    assert.equal(saveRes.status, 200);

    const date = nextFutureDate(6);
    const outsideHours = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: policyCookie },
      body: JSON.stringify({ classroomId: room.id, date, startTime: '07:00', endTime: '08:00' }),
    });
    assert.equal(outsideHours.status, 400);

    const validBooking = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: policyCookie },
      body: JSON.stringify({ classroomId: room.id, date, startTime: '10:00', endTime: '11:00' }),
    });
    assert.equal(validBooking.status, 201);

    const secondBooking = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: policyCookie },
      body: JSON.stringify({ classroomId: room.id, date, startTime: '12:00', endTime: '13:00' }),
    });
    assert.equal(secondBooking.status, 409);
  } finally {
    await db.write('settings.json', originalSettings);
  }
});

test('Faculty Portal manages confirmed availability slots, timetable view, and notifications', async () => {
  const ts = Date.now();
  const teacherEmail = `prof.${ts}@mitsgwalior.in`;
  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `FacRoom-${ts}`, building: 'FacultyBlock', capacity: 45 }),
  });
  const room = await roomRes.json();

  const teacherRes = await fetch(`${baseUrl}/api/admin/teachers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      fullName: `Prof Test ${ts}`,
      email: teacherEmail,
      departmentId: 'dept-1',
      designation: 'Assistant Professor',
      password: 'TeacherPass@123',
    }),
  });
  assert.equal(teacherRes.status, 201);
  const { teacher } = await teacherRes.json();

  const date = nextFutureDate(7);
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));

  const ttRes = await fetch(`${baseUrl}/api/admin/timetable`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      teacherId: teacher.id,
      subjectName: 'Algorithms',
      subjectCode: `CS${ts % 1000}`,
      departmentId: 'dept-1',
      classOrSemester: 'Sem 4',
      section: 'A',
      day: weekday,
      startTime: '10:00',
      endTime: '11:00',
      building: 'FacultyBlock',
      classroomNumber: room.name,
      classroomId: room.id,
    }),
  });
  assert.equal(ttRes.status, 201);

  const loginRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: teacherEmail, password: 'TeacherPass@123' }),
  });
  assert.equal(loginRes.status, 200);
  const teacherCookie = loginRes.headers.get('set-cookie');

  const dashRes = await fetch(`${baseUrl}/api/teacher/dashboard`, { headers: { Cookie: teacherCookie } });
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();
  assert.equal(dash.timetable.length, 1);
  assert.ok(dash.notifications.some((n) => n.type === 'schedule_change'));

  // Overlapping with scheduled class is rejected with 409
  const clashAvail = await fetch(`${baseUrl}/api/teacher/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
    body: JSON.stringify({ date, startTime: '10:30', endTime: '11:30' }),
  });
  assert.equal(clashAvail.status, 409);

  // Non-overlapping confirmed slot succeeds
  const okAvail = await fetch(`${baseUrl}/api/teacher/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
    body: JSON.stringify({ date, startTime: '14:00', endTime: '15:00', location: 'Cabin 12' }),
  });
  assert.equal(okAvail.status, 201);
  const { slot } = await okAvail.json();

  // Duplicate overlapping availability fails
  const dupAvail = await fetch(`${baseUrl}/api/teacher/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
    body: JSON.stringify({ date, startTime: '14:30', endTime: '15:30' }),
  });
  assert.equal(dupAvail.status, 409);

  // Student sees confirmed Available slot
  const studentAvailCheck = await fetch(`${baseUrl}/api/student/faculty/${teacher.id}/availability`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ date, day: weekday, startTime: '14:00', endTime: '15:00' }),
  });
  assert.equal(studentAvailCheck.status, 200);
  const availPayload = await studentAvailCheck.json();
  assert.equal(availPayload.status, 'Available');

  // Remove availability slot
  const delAvail = await fetch(`${baseUrl}/api/teacher/availability/${slot.id}`, {
    method: 'DELETE',
    headers: { Cookie: teacherCookie },
  });
  assert.equal(delAvail.status, 200);

  // Mark teacher notifications read
  const markAllRes = await fetch(`${baseUrl}/api/teacher/notifications/read-all`, {
    method: 'PATCH',
    headers: { Cookie: teacherCookie },
  });
  assert.equal(markAllRes.status, 200);
});

test('Student self-service cancellations free classroom & LPC slots immediately', async () => {
  const ts = Date.now();
  const date = nextFutureDate(8);

  const roomRes = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `CancelRoom-${ts}`, building: 'CancelBlock', capacity: 40 }),
  });
  const room = await roomRes.json();

  const bookRoom = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: room.id, date, startTime: '11:00', endTime: '12:00' }),
  });
  assert.equal(bookRoom.status, 201);
  const reservation = await bookRoom.json();

  const listRoomsRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, { headers: { Cookie: studentCookie } });
  assert.equal(listRoomsRes.status, 200);
  const listRooms = await listRoomsRes.json();
  assert.ok(listRooms.reservations.some((r) => r.id === reservation.id));

  const cancelRoomRes = await fetch(`${baseUrl}/api/student/classroom-reservations/${reservation.id}`, {
    method: 'DELETE',
    headers: { Cookie: studentCookie },
  });
  assert.equal(cancelRoomRes.status, 200);

  // Re-booking same slot now succeeds
  const rebookRes = await fetch(`${baseUrl}/api/student/classroom-reservations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ classroomId: room.id, date, startTime: '11:00', endTime: '12:00' }),
  });
  assert.equal(rebookRes.status, 201);

  // LPC booking + cancellation
  const labRes = await fetch(`${baseUrl}/api/admin/computer-labs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `CancelLab-${ts}`, category: 'LPC', building: 'LabBlock', room: 'L1' }),
  });
  const { lab } = await labRes.json();
  const pcRes = await fetch(`${baseUrl}/api/admin/computer-labs/${lab.id}/computers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: 'PC-Cancel-1' }),
  });
  const { lab: updatedLab } = await pcRes.json();
  const pcId = updatedLab.computers[0].id;

  const bookPcRes = await fetch(`${baseUrl}/api/student/computer-lab-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ labId: lab.id, computerId: pcId, date, startTime: '13:00', endTime: '14:00' }),
  });
  assert.equal(bookPcRes.status, 201);
  const { booking } = await bookPcRes.json();

  const cancelPcRes = await fetch(`${baseUrl}/api/student/computer-lab-bookings/${booking.id}`, {
    method: 'DELETE',
    headers: { Cookie: studentCookie },
  });
  assert.equal(cancelPcRes.status, 200);

  const rebookPcRes = await fetch(`${baseUrl}/api/student/computer-lab-bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ labId: lab.id, computerId: pcId, date, startTime: '13:00', endTime: '14:00' }),
  });
  assert.equal(rebookPcRes.status, 201);
});

test('Admin Students, Announcements, Reports, Bulk CSV Import, Live Room Status, Password Rotation & QR SVG', async () => {
  const ts = Date.now();
  const newStudentEmail = `new.student.${ts}@mitsgwl.ac.in`;
  const createStu = await fetch(`${baseUrl}/api/admin/students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: 'New Student', email: newStudentEmail, department: 'CSE', password: 'InitialPass@1' }),
  });
  assert.equal(createStu.status, 201);

  // Rotate password for created student & log in
  const stuLogin = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: newStudentEmail, password: 'InitialPass@1' }),
  });
  assert.equal(stuLogin.status, 200);
  const newStuCookie = stuLogin.headers.get('set-cookie');

  const rotRes = await fetch(`${baseUrl}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: newStuCookie },
    body: JSON.stringify({ currentPassword: 'InitialPass@1', newPassword: 'RotatedPass@2' }),
  });
  assert.equal(rotRes.status, 200);

  const reLogin = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: newStudentEmail, password: 'RotatedPass@2' }),
  });
  assert.equal(reLogin.status, 200);

  // Publish announcement -> both students see unread; marking read on new student leaves default student unread
  const annRes = await fetch(`${baseUrl}/api/admin/announcements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ title: `Notice-${ts}`, message: 'Campus maintenance test notice', audience: 'students', priority: 'important' }),
  });
  assert.equal(annRes.status, 201);

  await fetch(`${baseUrl}/api/student/notifications/read-all`, { method: 'PATCH', headers: { Cookie: newStuCookie } });
  const defaultStuNotifs = await (await fetch(`${baseUrl}/api/student/notifications`, { headers: { Cookie: studentCookie } })).json();
  assert.ok(defaultStuNotifs.notifications.some((n) => n.title.includes(`Notice-${ts}`) && !n.read));

  // Bulk timetable CSV import dryRun & commit
  const impTeacherEmail = `csv.prof.${ts}@mitsgwalior.in`;
  await fetch(`${baseUrl}/api/admin/teachers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ fullName: `CSV Prof ${ts}`, email: impTeacherEmail, departmentId: 'dept-1', designation: 'Professor' }),
  });
  const impRoom = await (await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: `CSV-${ts}`, building: 'CSVBlock', capacity: 50 }),
  })).json();

  const csvText = [
    'teacherEmail,subjectName,subjectCode,department,classOrSemester,section,day,startTime,endTime,building,floor,roomNumber',
    `${impTeacherEmail},Databases,CS302,Computer Science,Sem 5,A,Friday,09:00,10:00,CSVBlock,1,${impRoom.roomNumber}`,
    `${impTeacherEmail},Networks,CS303,Computer Science,Sem 5,B,Friday,09:30,10:30,CSVBlock,1,${impRoom.roomNumber}`,
    `missing@nobody.local,Ghost,CS999,Computer Science,Sem 1,A,Friday,11:00,12:00,CSVBlock,1,${impRoom.roomNumber}`,
  ].join('\n');

  const dryRes = await fetch(`${baseUrl}/api/admin/timetable/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ csvText, dryRun: true }),
  });
  assert.equal(dryRes.status, 200);
  const dry = await dryRes.json();
  assert.equal(dry.validCount, 1);
  assert.equal(dry.conflictCount, 1);
  assert.equal(dry.errorCount, 1);

  const commitRes = await fetch(`${baseUrl}/api/admin/timetable/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ csvText, dryRun: false }),
  });
  assert.equal(commitRes.status, 201);
  const committed = await commitRes.json();
  assert.equal(committed.importedCount, 1);

  // Live room status & Reports
  const roomStatusRes = await fetch(`${baseUrl}/api/rooms/${impRoom.id}/status`);
  assert.equal(roomStatusRes.status, 200);
  const roomStatus = await roomStatusRes.json();
  assert.equal(roomStatus.kind, 'classroom');
  assert.equal(roomStatus.resource.id, impRoom.id);

  const reportsRes = await fetch(`${baseUrl}/api/admin/reports`, { headers: { Cookie: adminCookie } });
  assert.equal(reportsRes.status, 200);
  const report = await reportsRes.json();
  assert.ok(typeof report.totals.totalBookings === 'number');
  assert.ok(Array.isArray(report.mostUsedClassrooms));
  assert.ok(Array.isArray(report.teacherSummary));
  assert.ok(Array.isArray(report.labUtilization));

  // Verify zero-dependency QR SVG encoder
  const qrSource = await fs.readFile(path.join(__dirname, '..', 'frontend', 'qr-svg.js'), 'utf8');
  const sandbox = { globalThis: {}, TextEncoder, Buffer };
  vm.runInNewContext(qrSource, sandbox);
  const svg = sandbox.globalThis.__CampusQrTest.generateSvg(`https://campus-cnt.vercel.app/room.html?id=${impRoom.id}`, 220);
  assert.ok(svg.startsWith('<svg') && svg.includes('viewBox="0 0 ') && svg.includes('</svg>'));
  const matrix = sandbox.globalThis.__CampusQrTest.encodeMatrix(`https://campus-cnt.vercel.app/room.html?id=${impRoom.id}`);
  assert.ok(matrix.length >= 29);
  assert.equal(matrix[0][0], 1);
  assert.equal(matrix[0][6], 1);
  assert.equal(matrix[6][0], 1);
});
