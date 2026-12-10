import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { app } from './server.js';
import db from './db.js';
import {
  getSmtpConfig,
  isValidEmail,
  requestEmailOtp,
  verifyEmailOtp,
} from './services/emailOtpAuth.js';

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
  await db.mutate('email_otps.json', (records) => {
    const before = records.length;
    for (let i = records.length - 1; i >= 0; i -= 1) {
      if (records[i] && testedEmails.has(String(records[i].email || '').toLowerCase())) {
        records.splice(i, 1);
      }
    }
    return { changed: records.length !== before, value: null };
  });

  await db.mutate('users.json', (users) => {
    const before = users.length;
    for (let i = users.length - 1; i >= 0; i -= 1) {
      const u = users[i];
      if (u && (createdUserIds.includes(u.id) || (u.authMethod === 'email_otp' && testedEmails.has(String(u.email || '').toLowerCase())))) {
        users.splice(i, 1);
      }
    }
    return { changed: users.length !== before, value: null };
  });

  await db.mutate('students.json', (students) => {
    const before = students.length;
    for (let i = students.length - 1; i >= 0; i -= 1) {
      const s = students[i];
      if (s && (createdStudentIds.includes(s.id) || (testedEmails.has(String(s.email || '').toLowerCase()) && s.email !== 'student@campusspace.local'))) {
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

test('email validation and SMTP configuration helpers behave as expected', () => {
  assert.equal(isValidEmail('student@campusspace.local'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail(''), false);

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

  const serviceCfg = getSmtpConfig({
    SMTP_SERVICE: 'gmail',
    SMTP_USER: 'mailer@gmail.com',
    SMTP_PASS: 'app-pass',
  });
  assert.equal(serviceCfg.configured, true);
  assert.equal(serviceCfg.service, 'gmail');
});

test('POST /api/auth/email-otp/request validates input and reports missing SMTP cleanly', async () => {
  const badEmailRes = await fetch(`${baseUrl}/api/auth/email-otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'invalid-email', portal: 'student' }),
  });
  assert.equal(badEmailRes.status, 400);

  const badPortalRes = await fetch(`${baseUrl}/api/auth/email-otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@campusspace.local', portal: 'superuser' }),
  });
  assert.equal(badPortalRes.status, 400);

  // If SMTP is not set in environment, endpoint returns 503 and never leaks OTPs
  if (!getSmtpConfig(process.env).configured) {
    const noSmtpRes = await fetch(`${baseUrl}/api/auth/email-otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student@campusspace.local', portal: 'student' }),
    });
    assert.equal(noSmtpRes.status, 503);
    const body = await noSmtpRes.json();
    assert.match(body.message, /SMTP|not configured/i);
  }
});

test('Email OTP auto-creates a student account for any valid new email and issues working HTTP session cookie', async () => {
  const email = trackEmail(`new.otp.student.${Date.now()}@college.edu`);
  const transport = nodemailer.createTransport({ jsonTransport: true });
  let capturedCode = null;
  let capturedRecipient = null;

  const reqOutcome = await requestEmailOtp(
    { email, portal: 'student' },
    {
      sendMail: async ({ to, code, portal }) => {
        const info = await transport.sendMail({
          from: 'CampusSpace <no-reply@campusspace.local>',
          to,
          subject: `Your CampusSpace sign-in code: ${code}`,
          text: `Code for ${portal}: ${code}`,
        });
        const parsed = JSON.parse(info.message);
        capturedRecipient = parsed.to[0].address;
        const match = /(\d{6})/.exec(parsed.text);
        capturedCode = match ? match[1] : null;
      },
    }
  );

  assert.equal(reqOutcome.status, 200);
  assert.equal(capturedRecipient, email);
  assert.match(capturedCode, /^\d{6}$/);

  // Verify plaintext code is NOT stored in email_otps.json
  const storedOtps = await db.read('email_otps.json');
  const stored = storedOtps.find((item) => item.email === email && item.portal === 'student');
  assert.ok(stored);
  assert.equal(stored.code, undefined);
  assert.ok(stored.codeHash && stored.codeHash !== capturedCode);

  // Resend within cooldown is rejected with 429
  const cooldownOutcome = await requestEmailOtp(
    { email, portal: 'student' },
    { sendMail: async () => {} }
  );
  assert.equal(cooldownOutcome.status, 429);

  // Wrong code is rejected with 401
  const wrongCode = capturedCode === '000000' ? '111111' : '000000';
  const wrongRes = await fetch(`${baseUrl}/api/auth/email-otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code: wrongCode, portal: 'student' }),
  });
  assert.equal(wrongRes.status, 401);

  // Concurrent verify requests: only ONE succeeds, the second fails (single-use)
  const [resA, resB] = await Promise.all([
    fetch(`${baseUrl}/api/auth/email-otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: capturedCode, portal: 'student' }),
    }),
    fetch(`${baseUrl}/api/auth/email-otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: capturedCode, portal: 'student' }),
    }),
  ]);

  const statuses = [resA.status, resB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 401]);

  const successRes = resA.status === 200 ? resA : resB;
  const successBody = await successRes.json();
  assert.equal(successBody.role, 'student');
  assert.equal(successBody.email, email);
  assert.equal(successBody.created, true);

  const cookie = successRes.headers.get('set-cookie');
  assert.ok(cookie && cookie.includes('token='));

  // Session cookie authenticates /api/auth/me and /api/student/dashboard
  const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.email, email);
  assert.equal(meData.user.role, 'student');

  const dashRes = await fetch(`${baseUrl}/api/student/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(dashRes.status, 200);
  const dashData = await dashRes.json();
  assert.equal(dashData.profile.email, email);
  assert.equal(dashData.profile.fullName, 'New Otp Student');

  // Password login with an OTP-only user safely returns 401 without crashing
  const pwdAttempt = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'AnyPassword123' }),
  });
  assert.equal(pwdAttempt.status, 401);
});

test('Email OTP enforces portal role boundaries and blocks unknown or deactivated accounts on admin portal', async () => {
  const unknownEmail = trackEmail(`unknown.admin.${Date.now()}@college.edu`);
  const unknownAdminRes = await requestEmailOtp(
    { email: unknownEmail, portal: 'admin' },
    { sendMail: async () => {} }
  );
  assert.equal(unknownAdminRes.status, 403);

  // Student account cannot use admin portal OTP
  trackEmail('student@campusspace.local');
  const studentOnAdmin = await requestEmailOtp(
    { email: 'student@campusspace.local', portal: 'admin' },
    { sendMail: async () => {} }
  );
  assert.equal(studentOnAdmin.status, 403);

  // Admin account cannot use student portal OTP
  trackEmail('admin@campusspace.local');
  const adminOnStudent = await requestEmailOtp(
    { email: 'admin@campusspace.local', portal: 'student' },
    { sendMail: async () => {} }
  );
  assert.equal(adminOnStudent.status, 403);

  // Registered admin succeeds on admin portal
  let adminCode = null;
  const adminReq = await requestEmailOtp(
    { email: 'admin@campusspace.local', portal: 'admin' },
    { sendMail: async ({ code }) => { adminCode = code; }, now: () => 1_700_000_000_000 }
  );
  assert.equal(adminReq.status, 200);
  const adminVerify = await verifyEmailOtp(
    { email: 'admin@campusspace.local', code: adminCode, portal: 'admin' },
    { now: () => 1_700_000_060_000 }
  );
  assert.equal(adminVerify.status, 200);
  assert.equal(adminVerify.user.role, 'admin');

  // Deactivated user is rejected
  const inactiveEmail = trackEmail(`inactive.otp.${Date.now()}@college.edu`);
  const inactiveUser = await db.add('users.json', {
    email: inactiveEmail,
    role: 'student',
    active: false,
    createdAt: new Date().toISOString(),
  });
  createdUserIds.push(inactiveUser.id);
  const inactiveReq = await requestEmailOtp(
    { email: inactiveEmail, portal: 'student' },
    { sendMail: async () => {} }
  );
  assert.equal(inactiveReq.status, 403);
});

test('Email OTP expires after TTL and locks out after 5 failed attempts', async () => {
  const email = trackEmail(`expiry.otp.${Date.now()}@college.edu`);
  let code = null;
  const startMs = 1_800_000_000_000;

  const reqOutcome = await requestEmailOtp(
    { email, portal: 'student' },
    { sendMail: async (mail) => { code = mail.code; }, now: () => startMs }
  );
  assert.equal(reqOutcome.status, 200);

  // Expired after 11 minutes
  const expiredVerify = await verifyEmailOtp(
    { email, code, portal: 'student' },
    { now: () => startMs + 11 * 60 * 1000 }
  );
  assert.equal(expiredVerify.status, 401);

  // Request a fresh OTP after cooldown
  const req2 = await requestEmailOtp(
    { email, portal: 'student' },
    { sendMail: async (mail) => { code = mail.code; }, now: () => startMs + 12 * 60 * 1000 }
  );
  assert.equal(req2.status, 200);

  const wrongCode = code === '999999' ? '888888' : '999999';
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await verifyEmailOtp(
      { email, code: wrongCode, portal: 'student' },
      { now: () => startMs + 12 * 60 * 1000 + attempt * 1000 }
    );
    assert.equal(res.status, 401);
  }

  // 5th wrong attempt triggers lockout (429) and invalidates challenge
  const fifth = await verifyEmailOtp(
    { email, code: wrongCode, portal: 'student' },
    { now: () => startMs + 12 * 60 * 1000 + 5000 }
  );
  assert.equal(fifth.status, 429);

  // Correct code afterwards is no longer valid
  const afterLockout = await verifyEmailOtp(
    { email, code, portal: 'student' },
    { now: () => startMs + 12 * 60 * 1000 + 6000 }
  );
  assert.equal(afterLockout.status, 401);
});
