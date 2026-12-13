import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from './server.js';
import db from './db.js';
import { getSmtpConfig } from './services/emailOtpAuth.js';
import {
  isValidEmail,
  normalizeEmail,
  validatePasswordStrength,
} from './services/emailPasswordAuth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;

const createdUserIds = [];
const createdStudentIds = [];
const testedEmails = new Set();

function trackEmail(email) {
  testedEmails.add(email.toLowerCase());
  return email;
}

async function cleanupTestData() {
  await db.mutate('users.json', (users) => {
    const before = users.length;
    for (let i = users.length - 1; i >= 0; i -= 1) {
      const u = users[i];
      if (u && (createdUserIds.includes(u.id) || testedEmails.has(String(u.email || '').toLowerCase()))) {
        users.splice(i, 1);
      }
    }
    return { changed: users.length !== before, value: null };
  });

  await db.mutate('students.json', (students) => {
    const before = students.length;
    for (let i = students.length - 1; i >= 0; i -= 1) {
      const s = students[i];
      if (
        s &&
        (createdStudentIds.includes(s.id) ||
          (testedEmails.has(String(s.email || '').toLowerCase()) && s.email !== 'student@campusspace.local'))
      ) {
        students.splice(i, 1);
      }
    }
    return { changed: students.length !== before, value: null };
  });
}

test.before(async () => {
  server = app.listen(0);
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;
});

test.after(async () => {
  await cleanupTestData();
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('email, password validation, and SMTP configuration helpers behave as expected', () => {
  assert.equal(normalizeEmail('  Student@CampusSpace.Local '), 'student@campusspace.local');
  assert.equal(isValidEmail('student@campusspace.local'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail(''), false);

  assert.equal(validatePasswordStrength('Secret@123'), null);
  assert.match(validatePasswordStrength('short'), /8 and 128/);
  assert.match(validatePasswordStrength('x'.repeat(129)), /8 and 128/);

  const missing = getSmtpConfig({});
  assert.equal(missing.configured, false);

  const hostCfg = getSmtpConfig({
    SMTP_HOST: 'smtp.example.edu',
    SMTP_PORT: '465',
    SMTP_USER: 'mailer@example.edu',
    SMTP_PASS: 'secret',
  });
  assert.equal(hostCfg.configured, true);
  assert.equal(hostCfg.secure, true);
});

test('Legacy Email OTP login endpoints are disabled and return 404', async () => {
  const reqRes = await fetch(`${baseUrl}/api/auth/email-otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@campusspace.local', portal: 'student' }),
  });
  assert.equal(reqRes.status, 404);

  const verifyRes = await fetch(`${baseUrl}/api/auth/email-otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@campusspace.local', code: '123456', portal: 'student' }),
  });
  assert.equal(verifyRes.status, 404);
});

test('POST /api/auth/register validates input, creates student account with password, and logs in cleanly', async () => {
  const badEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Bad Email', email: 'not-an-email', password: 'Password@123' }),
  });
  assert.equal(badEmailRes.status, 400);

  const shortPwdRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Short Pass', email: 'short.pass@college.edu', password: '123' }),
  });
  assert.equal(shortPwdRes.status, 400);

  const email = trackEmail(`new.pwd.student.${Date.now()}@college.edu`);
  // Attempt privilege escalation with role: 'admin' — server must force 'student'
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Riya Verma',
      email: `  ${email.toUpperCase()} `,
      password: 'Password@123',
      role: 'admin',
    }),
  });
  assert.equal(regRes.status, 201);
  const regBody = await regRes.json();
  assert.equal(regBody.role, 'student');
  assert.equal(regBody.email, email);
  assert.equal(regBody.created, true);

  const cookie = regRes.headers.get('set-cookie');
  assert.ok(cookie && cookie.includes('token='));

  // Session cookie works immediately for student endpoints, never admin endpoints
  const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.user.role, 'student');
  assert.equal(meBody.user.email, email);

  const adminRes = await fetch(`${baseUrl}/api/admin/stats`, { headers: { Cookie: cookie } });
  assert.equal(adminRes.status, 403);

  const dashRes = await fetch(`${baseUrl}/api/student/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(dashRes.status, 200);
  const dashBody = await dashRes.json();
  assert.equal(dashBody.profile.email, email);
  assert.equal(dashBody.profile.fullName, 'Riya Verma');
  assert.equal(dashBody.profile.hasPassword, true);

  // Verify stored user uses bcrypt hash, never plaintext
  const users = await db.read('users.json');
  const storedUser = users.find((u) => u && u.email === email);
  assert.ok(storedUser);
  assert.equal(storedUser.password, undefined);
  assert.ok(storedUser.passwordHash && storedUser.passwordHash !== 'Password@123');
  assert.equal(storedUser.authMethod, 'password');

  // Sign in via /api/login with email + password
  const loginRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.toUpperCase(), password: 'Password@123' }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.role, 'student');
  assert.equal(loginBody.email, email);

  // Wrong password is rejected
  const wrongPwdRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'WrongPassword@123' }),
  });
  assert.equal(wrongPwdRes.status, 401);
});

test('POST /api/auth/register blocks duplicate emails, concurrent signups, and deactivated accounts', async () => {
  // Cannot overwrite existing admin or student accounts
  const existingAdminReg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Fake Admin', email: 'admin@campusspace.local', password: 'Password@123' }),
  });
  assert.equal(existingAdminReg.status, 409);

  // Concurrent signups for the same email: only ONE succeeds
  const raceEmail = trackEmail(`race.pwd.${Date.now()}@college.edu`);
  const [resA, resB] = await Promise.all([
    fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: raceEmail, password: 'Password@123' }),
    }),
    fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: raceEmail, password: 'Password@123' }),
    }),
  ]);
  const statuses = [resA.status, resB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);

  // Deactivated student profile cannot self-register
  const deactivatedEmail = trackEmail(`deactivated.stu.${Date.now()}@college.edu`);
  const deactivatedStudent = await db.add('students.json', {
    fullName: 'Deactivated Student',
    email: deactivatedEmail,
    active: false,
    createdAt: new Date().toISOString(),
  });
  createdStudentIds.push(deactivatedStudent.id);

  const deactivatedRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Deactivated Student', email: deactivatedEmail, password: 'Password@123' }),
  });
  assert.equal(deactivatedRes.status, 403);
});

test('Frontend login pages and auth script use email + password flow without Email OTP login', async () => {
  for (const scriptFile of ['email-password-auth.js', 'login.js', 'login-student.js', 'student.js']) {
    const code = await fs.readFile(path.join(__dirname, '..', 'frontend', scriptFile), 'utf8');
    new vm.Script(code, { filename: scriptFile });
  }

  const loginHtml = await fs.readFile(path.join(__dirname, '..', 'frontend', 'login.html'), 'utf8');
  assert.match(loginHtml, /email-password-auth\.js/);
  assert.doesNotMatch(loginHtml, /email-otp-login\.js|tab-email-otp|email-otp-form/);
  assert.match(loginHtml, /id="login-form"/);
  assert.match(loginHtml, /id="password-reset-form"/);

  for (const studentPage of ['login-student.html', 'student.html']) {
    const html = await fs.readFile(path.join(__dirname, '..', 'frontend', studentPage), 'utf8');
    assert.match(html, /email-password-auth\.js/);
    assert.doesNotMatch(html, /email-otp-login\.js|tab-email-otp|email-otp-form/);
    assert.match(html, /id="login-form"/);
    assert.match(html, /id="register-form"/);
    assert.match(html, /id="tab-register"/);
    assert.match(html, /id="password-reset-form"/);
  }
});
