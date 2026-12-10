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

test.before(async () => {
  server = app.listen(0);
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;

  const [adminRes, studentRes] = await Promise.all([
    fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123' }),
    }),
    fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@campusspace.local', password: 'Student@123' }),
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
