import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './server.js';
import db from './db.js';

let server;
let baseUrl;
let adminCookie;
let studentCookie;

const createdDepartmentIds = [];
const createdClassroomIds = [];
let testStudentEmail;

test.before(async () => {
  server = app.listen(0);
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;

  testStudentEmail = `res.student.${Date.now()}@mitsgwl.ac.in`;
  const [adminRes, studentRes] = await Promise.all([
    fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123' }),
    }),
    fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Admin Resources Student', email: testStudentEmail, password: 'Student@123' }),
    }),
  ]);
  adminCookie = adminRes.headers.get('set-cookie');
  studentCookie = studentRes.headers.get('set-cookie');
});

test.after(async () => {
  for (const id of createdDepartmentIds) {
    await db.delete('departments.json', id);
  }
  for (const id of createdClassroomIds) {
    await db.delete('classrooms.json', id);
  }
  if (testStudentEmail) {
    await db.mutate('users.json', (users) => {
      const idx = users.findIndex((u) => u && u.email === testStudentEmail);
      if (idx === -1) return { changed: false, value: null };
      users.splice(idx, 1);
      return { changed: true, value: null };
    });
    await db.mutate('students.json', (students) => {
      const idx = students.findIndex((s) => s && s.email === testStudentEmail);
      if (idx === -1) return { changed: false, value: null };
      students.splice(idx, 1);
      return { changed: true, value: null };
    });
  }
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('POST /api/admin/departments requires admin role, validates input, and prevents duplicates', async () => {
  const forbidden = await fetch(`${baseUrl}/api/admin/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ name: 'Robotics' }),
  });
  assert.equal(forbidden.status, 403);

  const invalid = await fetch(`${baseUrl}/api/admin/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: '   ' }),
  });
  assert.equal(invalid.status, 400);

  const uniqueName = `Artificial Intelligence ${Date.now()}`;
  const created = await fetch(`${baseUrl}/api/admin/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: uniqueName }),
  });
  assert.equal(created.status, 201);
  const dept = await created.json();
  createdDepartmentIds.push(dept.id);
  assert.equal(dept.name, uniqueName);
  assert.ok(dept.code);

  const duplicate = await fetch(`${baseUrl}/api/admin/departments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: uniqueName.toLowerCase() }),
  });
  assert.equal(duplicate.status, 409);
});

test('POST /api/admin/classrooms requires admin role, validates capacity, and prevents duplicate rooms', async () => {
  const forbidden = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ name: 'Room 101', building: 'Main', capacity: 30 }),
  });
  assert.equal(forbidden.status, 403);

  const badCap = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ name: 'Room 101', building: 'Main', capacity: -5 }),
  });
  assert.equal(badCap.status, 400);

  const roomName = `Room T-${Date.now()}`;
  const created = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      name: roomName,
      building: 'Academic Block',
      floor: '2',
      capacity: 55,
      roomType: 'Lecture Hall',
      facilities: 'Projector, Smart Board',
    }),
  });
  assert.equal(created.status, 201);
  const room = await created.json();
  createdClassroomIds.push(room.id);
  assert.equal(room.name, roomName);
  assert.equal(room.roomNumber, roomName);
  assert.equal(room.seatingCapacity, 55);
  assert.deepEqual(room.facilities, ['Projector', 'Smart Board']);

  const duplicate = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      name: roomName.toLowerCase(),
      building: 'academic block',
      capacity: 55,
    }),
  });
  assert.equal(duplicate.status, 409);
});

test('PUT and DELETE /api/admin/classrooms/:id update, deactivate, and restore classrooms cleanly', async () => {
  const ts = Date.now();
  const res1 = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      name: `Lecture Hall ${ts}`,
      roomNumber: `LH-${ts}`,
      building: 'Test Block',
      floor: '1',
      capacity: 60,
      roomType: 'Lecture Hall',
      facilities: 'Projector, AC',
    }),
  });
  assert.equal(res1.status, 201);
  const room1 = await res1.json();
  createdClassroomIds.push(room1.id);
  assert.equal(room1.name, `Lecture Hall ${ts}`);
  assert.equal(room1.roomNumber, `LH-${ts}`);

  const res2 = await fetch(`${baseUrl}/api/admin/classrooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      name: `Room B-${ts}`,
      building: 'Test Block',
      capacity: 40,
    }),
  });
  assert.equal(res2.status, 201);
  const room2 = await res2.json();
  createdClassroomIds.push(room2.id);

  // Student cannot edit or deactivate classrooms
  const forbiddenPut = await fetch(`${baseUrl}/api/admin/classrooms/${room1.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: studentCookie },
    body: JSON.stringify({ capacity: 90 }),
  });
  assert.equal(forbiddenPut.status, 403);

  // Duplicate roomNumber + building conflict on update returns 409
  const conflictPut = await fetch(`${baseUrl}/api/admin/classrooms/${room1.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ roomNumber: `Room B-${ts}`, building: 'test block' }),
  });
  assert.equal(conflictPut.status, 409);

  // Valid update
  const updatedRes = await fetch(`${baseUrl}/api/admin/classrooms/${room1.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      name: `Updated Hall ${ts}`,
      roomNumber: `LH-${ts}`,
      building: 'Test Block',
      floor: '2',
      capacity: 75,
      roomType: 'Seminar Hall',
      facilities: 'Projector, Smart Board, AC',
    }),
  });
  assert.equal(updatedRes.status, 200);
  const updated = await updatedRes.json();
  assert.equal(updated.name, `Updated Hall ${ts}`);
  assert.equal(updated.capacity, 75);
  assert.equal(updated.floorNumber, 2);
  assert.deepEqual(updated.facilities, ['Projector', 'Smart Board', 'AC']);

  // Deactivate excludes room from free-classrooms and stats active count
  const delRes = await fetch(`${baseUrl}/api/admin/classrooms/${room1.id}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(delRes.status, 200);

  const studentRoomsRes = await fetch(`${baseUrl}/api/student/free-classrooms`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentRoomsRes.status, 200);
  const studentRooms = await studentRoomsRes.json();
  assert.equal(studentRooms.some((r) => r.id === room1.id), false);

  // Restore deactivated classroom
  const restoreRes = await fetch(`${baseUrl}/api/admin/classrooms/${room1.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ active: true }),
  });
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assert.equal(restored.active, true);
});
