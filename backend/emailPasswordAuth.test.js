import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import bcrypt from 'bcryptjs';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { app } from './server.js';
import db from './db.js';
import { getSmtpConfig, requestPasswordReset, confirmPasswordReset } from './services/emailOtpAuth.js';
import {
  getEmailDomain,
  isAllowedEmailForRole,
  isAllowedFacultyEmail,
  isAllowedStudentEmail,
  isValidEmail,
  normalizeEmail,
  validatePasswordStrength,
} from './services/emailPasswordAuth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let server;
let baseUrl;

const createdUserIds = [];
const createdStudentIds = [];
const createdTeacherIds = [];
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

  await db.mutate('teachers.json', (teachers) => {
    const before = teachers.length;
    for (let i = teachers.length - 1; i >= 0; i -= 1) {
      const t = teachers[i];
      if (t && (createdTeacherIds.includes(t.id) || testedEmails.has(String(t.email || '').toLowerCase()))) {
        teachers.splice(i, 1);
      }
    }
    return { changed: teachers.length !== before, value: null };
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

test('email domain rules, password validation, and SMTP configuration helpers behave as expected', () => {
  assert.equal(normalizeEmail('  Student@MitsGwl.AC.IN '), 'student@mitsgwl.ac.in');
  assert.equal(getEmailDomain('faculty@mitsgwalior.in'), 'mitsgwalior.in');
  assert.equal(isValidEmail('student@mitsgwl.ac.in'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail(''), false);

  assert.equal(isAllowedStudentEmail('student@mitsgwl.ac.in'), true);
  assert.equal(isAllowedStudentEmail('STUDENT@MITSGWL.AC.IN'), true);
  assert.equal(isAllowedStudentEmail('student@gmail.com'), false);
  assert.equal(isAllowedStudentEmail('student@sub.mitsgwl.ac.in'), false);
  assert.equal(isAllowedStudentEmail('faculty@mitsgwalior.in'), false);

  assert.equal(isAllowedFacultyEmail('prof@mitsgwalior.in'), true);
  assert.equal(isAllowedFacultyEmail('prof@mitgwalior.in'), true);
  assert.equal(isAllowedFacultyEmail('prof@gmail.com'), false);
  assert.equal(isAllowedFacultyEmail('prof@mitsgwalior.inv'), false);
  assert.equal(isAllowedFacultyEmail('student@mitsgwl.ac.in'), false);

  assert.equal(isAllowedEmailForRole('admin@campusspace.local', 'admin'), true);
  assert.equal(isAllowedEmailForRole('prof@mitsgwalior.in', 'teacher'), true);
  assert.equal(isAllowedEmailForRole('prof@mitgwalior.in', 'teacher'), true);
  assert.equal(isAllowedEmailForRole('prof@gmail.com', 'teacher'), false);
  assert.equal(isAllowedEmailForRole('stu@mitsgwl.ac.in', 'student'), true);
  assert.equal(isAllowedEmailForRole('stu@campusspace.local', 'student'), false);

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
    body: JSON.stringify({ email: 'student@mitsgwl.ac.in', portal: 'student' }),
  });
  assert.equal(reqRes.status, 404);

  const verifyRes = await fetch(`${baseUrl}/api/auth/email-otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@mitsgwl.ac.in', code: '123456', portal: 'student' }),
  });
  assert.equal(verifyRes.status, 404);
});

test('POST /api/auth/register enforces @mitsgwl.ac.in domain, validates input, creates student account, and signs in', async () => {
  const badEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Bad Email', email: 'not-an-email', password: 'Password@123' }),
  });
  assert.equal(badEmailRes.status, 400);

  // Reject any domain other than @mitsgwl.ac.in
  for (const rejectedEmail of [
    'someone@gmail.com',
    'student@college.edu',
    'student@campusspace.local',
    'prof@mitsgwalior.in',
    'prof@mitgwalior.in',
    'spoof@sub.mitsgwl.ac.in',
  ]) {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Domain Check', email: rejectedEmail, password: 'Password@123' }),
    });
    assert.equal(res.status, 403, `Expected 403 for ${rejectedEmail}`);
  }

  const shortPwdRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: 'Short Pass', email: 'short.pass@mitsgwl.ac.in', password: '123' }),
  });
  assert.equal(shortPwdRes.status, 400);

  const email = trackEmail(`new.pwd.student.${Date.now()}@mitsgwl.ac.in`);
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

  const users = await db.read('users.json');
  const storedUser = users.find((u) => u && u.email === email);
  assert.ok(storedUser);
  assert.equal(storedUser.password, undefined);
  assert.ok(storedUser.passwordHash && storedUser.passwordHash !== 'Password@123');
  assert.equal(storedUser.authMethod, 'password');

  // Sign in via /api/login on student portal works; faculty/admin portal rejects @mitsgwl.ac.in
  const loginRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.toUpperCase(), password: 'Password@123', portal: 'student' }),
  });
  assert.equal(loginRes.status, 200);

  const wrongPortalRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password@123', portal: 'admin' }),
  });
  assert.equal(wrongPortalRes.status, 403);

  const wrongPwdRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'WrongPassword@123', portal: 'student' }),
  });
  assert.equal(wrongPwdRes.status, 401);
});

test('POST /api/login enforces faculty (@mitsgwalior.in / @mitgwalior.in), student (@mitsgwl.ac.in), and admin exception', async () => {
  const ts = Date.now();
  const pwdHash = await bcrypt.hash('Faculty@123', 10);

  const fac1Email = trackEmail(`fac.mits.${ts}@mitsgwalior.in`);
  const fac2Email = trackEmail(`fac.mit.${ts}@mitgwalior.in`);
  const badFacEmail = trackEmail(`fac.gmail.${ts}@gmail.com`);

  for (const [email, prefix] of [
    [fac1Email, 'f1'],
    [fac2Email, 'f2'],
    [badFacEmail, 'f3'],
  ]) {
    const teacher = await db.add('teachers.json', {
      fullName: `Prof ${prefix}`,
      email,
      active: true,
      createdAt: new Date().toISOString(),
    });
    createdTeacherIds.push(teacher.id);
    const user = await db.add('users.json', {
      email,
      passwordHash: pwdHash,
      role: 'teacher',
      teacherId: teacher.id,
      active: true,
      createdAt: new Date().toISOString(),
    });
    createdUserIds.push(user.id);
  }

  // Both @mitsgwalior.in and @mitgwalior.in faculty logins succeed on admin/faculty portal
  for (const facEmail of [fac1Email, fac2Email]) {
    const okRes = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: facEmail, password: 'Faculty@123', portal: 'admin' }),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.role, 'teacher');

    // Rejected on student portal
    const stuPortalRes = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: facEmail, password: 'Faculty@123', portal: 'student' }),
    });
    assert.equal(stuPortalRes.status, 403);
  }

  // Non-allowed faculty domain (@gmail.com) is rejected even with valid passwordHash in DB
  const badFacRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: badFacEmail, password: 'Faculty@123' }),
  });
  assert.equal(badFacRes.status, 403);

  // Legacy student@campusspace.local is rejected under strict @mitsgwl.ac.in rule
  const legacyStuRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@campusspace.local', password: 'Student@123' }),
  });
  assert.equal(legacyStuRes.status, 403);

  // Admin account remains allowed on admin portal, rejected on student portal
  const adminOk = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123', portal: 'admin' }),
  });
  assert.equal(adminOk.status, 200);

  const adminOnStudent = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123', portal: 'student' }),
  });
  assert.equal(adminOnStudent.status, 403);
});

test('POST /api/auth/register blocks duplicate emails, concurrent signups, and deactivated accounts', async () => {
  const raceEmail = trackEmail(`race.pwd.${Date.now()}@mitsgwl.ac.in`);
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

  // Duplicate registration returns 409
  const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: raceEmail, password: 'Password@123' }),
  });
  assert.equal(dupRes.status, 409);

  // Deactivated student profile cannot self-register
  const deactivatedEmail = trackEmail(`deactivated.stu.${Date.now()}@mitsgwl.ac.in`);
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

test('Password reset enforces allowed faculty/student domains while allowing admin', async () => {
  const gmailReset = await requestPasswordReset(
    { email: 'someone@gmail.com' },
    { sendMail: async () => {} }
  );
  assert.equal(gmailReset.status, 403);

  const legacyStuReset = await requestPasswordReset(
    { email: 'student@campusspace.local' },
    { sendMail: async () => {} }
  );
  assert.equal(legacyStuReset.status, 403);

  const wrongPortalReset = await requestPasswordReset(
    { email: 'prof@mitsgwalior.in', portal: 'student' },
    { sendMail: async () => {} }
  );
  assert.equal(wrongPortalReset.status, 403);

  let sentAdminCode = null;
  const adminReset = await requestPasswordReset(
    { email: 'admin@campusspace.local', portal: 'admin' },
    { sendMail: async ({ code }) => { sentAdminCode = code; } }
  );
  assert.equal(adminReset.status, 200);
  assert.match(sentAdminCode, /^\d{6}$/);

  const wrongDomainConfirm = await confirmPasswordReset({
    email: 'someone@gmail.com',
    code: '123456',
    newPassword: 'Password@123',
  });
  assert.equal(wrongDomainConfirm.status, 403);
});

test('Frontend login pages and auth script enforce domain rules without Email OTP login', async () => {
  for (const scriptFile of ['email-password-auth.js', 'login.js', 'login-student.js', 'student.js']) {
    const code = await fs.readFile(path.join(__dirname, '..', 'frontend', scriptFile), 'utf8');
    new vm.Script(code, { filename: scriptFile });
  }

  const authCode = await fs.readFile(path.join(__dirname, '..', 'frontend', 'email-password-auth.js'), 'utf8');
  assert.match(authCode, /mitsgwalior\.in/);
  assert.match(authCode, /mitgwalior\.in/);
  assert.match(authCode, /mitsgwl\.ac\.in/);

  const loginHtml = await fs.readFile(path.join(__dirname, '..', 'frontend', 'login.html'), 'utf8');
  assert.match(loginHtml, /email-password-auth\.js/);
  assert.doesNotMatch(loginHtml, /email-otp-login\.js|tab-email-otp|email-otp-form/);
  assert.match(loginHtml, /id="login-form"/);
  assert.match(loginHtml, /id="password-reset-form"/);
  assert.match(loginHtml, /@mitsgwalior\.in/);

  for (const studentPage of ['login-student.html', 'student.html']) {
    const html = await fs.readFile(path.join(__dirname, '..', 'frontend', studentPage), 'utf8');
    assert.match(html, /email-password-auth\.js/);
    assert.doesNotMatch(html, /email-otp-login\.js|tab-email-otp|email-otp-form/);
    assert.match(html, /id="login-form"/);
    assert.match(html, /id="register-form"/);
    assert.match(html, /id="tab-register"/);
    assert.match(html, /id="password-reset-form"/);
    assert.match(html, /@mitsgwl\.ac\.in/);
  }
});
