// backend/services/emailOtpAuth.js

import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import db from '../db.js';
import { isValidEmail, normalizeEmail, validateLoginEmailPolicy } from './emailPasswordAuth.js';

const OTP_FILE = 'email_otps.json';
const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

export { isValidEmail, normalizeEmail };

function generateOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashOtpCode(code, salt) {
  return crypto.createHmac('sha256', salt).update(String(code)).digest('hex');
}

function verifyOtpHash(code, salt, expectedHash) {
  const actualHex = hashOtpCode(code, salt);
  const actual = Buffer.from(actualHex, 'hex');
  const expected = Buffer.from(String(expectedHash || ''), 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function getSmtpConfig(env = process.env) {
  const service = String(env.SMTP_SERVICE || '').trim();
  const host = String(env.SMTP_HOST || '').trim();
  const user = String(env.SMTP_USER || '').trim();
  const pass = String(env.SMTP_PASS || '').trim();
  const port = Number(env.SMTP_PORT) || 587;
  const secure = String(env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
  const from = String(env.SMTP_FROM || '').trim() || (user ? `CampusSpace <${user}>` : 'CampusSpace <no-reply@campusspace.local>');
  const configured = Boolean((host || service) && user && pass);
  return { configured, service, host, port, secure, user, pass, from };
}

export function createMailTransporter(env = process.env) {
  const config = getSmtpConfig(env);
  if (!config.configured) return null;
  const options = config.service
    ? {
        service: config.service,
        auth: { user: config.user, pass: config.pass },
      }
    : {
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: { user: config.user, pass: config.pass },
      };
  return nodemailer.createTransport(options);
}

export async function defaultSendOtpMail({ to, code, expiresMinutes = 10 }, env = process.env) {
  const config = getSmtpConfig(env);
  const transporter = createMailTransporter(env);
  if (!transporter) {
    const error = new Error(
      'Email delivery is not configured on the server yet. Ask an administrator to configure SMTP or reset your password later.'
    );
    error.statusCode = 503;
    throw error;
  }

  const portalLabel = 'Password Reset';
  const subject = `Reset your CampusSpace password: ${code}`;
  const heading = 'Password reset verification code';
  const intro = 'Enter the 6-digit code below to set a new password for your CampusSpace account:';

  const text = [
    `${heading} (${portalLabel}): ${code}`,
    '',
    `This code expires in ${expiresMinutes} minutes.`,
    'If you did not request this code, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #dce7f1;border-radius:14px;background:#f7fbff;color:#162a45;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1.2px;color:#1769aa;text-transform:uppercase;">CampusSpace · ${portalLabel}</p>
      <h2 style="margin:0 0 12px;font-size:20px;">${heading}</h2>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#485d75;">${intro}</p>
      <div style="margin:0 0 18px;padding:14px 18px;border-radius:10px;background:#ffffff;border:1px solid #cfe0f2;text-align:center;font-size:28px;font-weight:800;letter-spacing:6px;color:#1769aa;">
        ${code}
      </div>
      <p style="margin:0;font-size:12px;color:#62748a;">This code expires in ${expiresMinutes} minutes. If you did not request it, you can ignore this email.</p>
    </div>
  `;

  await transporter.sendMail({
    from: config.from,
    to,
    subject,
    text,
    html,
  });
}

async function isStudentRecordDeactivated(user, cleanEmail) {
  const students = await db.read('students.json');
  if (!Array.isArray(students)) return false;
  const student = students.find(
    (s) =>
      s &&
      (s.id === user.studentId ||
        s.userId === user.id ||
        (s.email && s.email.toLowerCase() === cleanEmail))
  );
  return Boolean(student && student.active === false);
}

async function findActiveAccountForReset(cleanEmail) {
  const users = await db.read('users.json');
  if (!Array.isArray(users)) return null;
  const user = users.find((u) => u && typeof u.email === 'string' && u.email.toLowerCase() === cleanEmail);
  if (!user || user.active === false) return null;
  if (user.role === 'student' && (await isStudentRecordDeactivated(user, cleanEmail))) {
    return null;
  }
  return user;
}

async function issueOtpChallenge({ cleanEmail, challengeScope, mailPortal, sendMail, now }) {
  const currentMs = now();
  const existingRecords = await db.read(OTP_FILE);
  if (Array.isArray(existingRecords)) {
    const recent = existingRecords.find(
      (item) =>
        item &&
        item.email === cleanEmail &&
        item.portal === challengeScope &&
        Number(item.expiresAt) > currentMs &&
        currentMs - Number(item.createdAt) < RESEND_COOLDOWN_MS
    );
    if (recent) {
      const waitSeconds = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - (currentMs - Number(recent.createdAt))) / 1000));
      return {
        status: 429,
        body: { message: `Please wait ${waitSeconds}s before requesting another code.` },
      };
    }
  }

  const code = generateOtpCode();
  const salt = crypto.randomBytes(16).toString('hex');
  const codeHash = hashOtpCode(code, salt);

  try {
    await sendMail({
      to: cleanEmail,
      code,
      portal: mailPortal,
      expiresMinutes: Math.round(OTP_TTL_MS / 60000),
    });
  } catch (err) {
    const status = err?.statusCode || 502;
    const message = err?.statusCode === 503
      ? err.message
      : 'Could not send verification email. Check SMTP configuration and try again.';
    return { status, body: { message } };
  }

  await db.mutate(OTP_FILE, (records) => {
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const r = records[i];
      if (!r || Number(r.expiresAt) <= currentMs || (r.email === cleanEmail && r.portal === challengeScope)) {
        records.splice(i, 1);
      }
    }
    records.push({
      id: db.generateId(),
      email: cleanEmail,
      portal: challengeScope,
      salt,
      codeHash,
      attempts: 0,
      createdAt: currentMs,
      expiresAt: currentMs + OTP_TTL_MS,
    });
    return { changed: true, value: null };
  });

  return {
    status: 200,
    body: {
      message: 'A 6-digit verification code has been sent to your email.',
      expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
    },
  };
}

async function consumeOtpChallenge({ cleanEmail, challengeScope, cleanCode, now }) {
  const currentMs = now();
  return db.mutate(OTP_FILE, (records) => {
    let changed = false;
    for (let i = records.length - 1; i >= 0; i -= 1) {
      if (!records[i] || Number(records[i].expiresAt) <= currentMs) {
        records.splice(i, 1);
        changed = true;
      }
    }
    const idx = records.findIndex((r) => r.email === cleanEmail && r.portal === challengeScope);
    if (idx === -1) {
      return { changed, value: { ok: false, status: 401, message: 'Verification code is invalid or expired. Please request a new code.' } };
    }
    const challenge = records[idx];
    if (Number(challenge.attempts || 0) >= MAX_VERIFY_ATTEMPTS) {
      records.splice(idx, 1);
      return { changed: true, value: { ok: false, status: 429, message: 'Too many incorrect attempts. Please request a new verification code.' } };
    }
    if (!verifyOtpHash(cleanCode, challenge.salt, challenge.codeHash)) {
      challenge.attempts = Number(challenge.attempts || 0) + 1;
      if (challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
        records.splice(idx, 1);
        return { changed: true, value: { ok: false, status: 429, message: 'Too many incorrect attempts. Please request a new verification code.' } };
      }
      return { changed: true, value: { ok: false, status: 401, message: 'Invalid verification code.' } };
    }
    records.splice(idx, 1);
    return { changed: true, value: { ok: true } };
  });
}

export async function requestPasswordReset(
  { email, portal },
  { sendMail = defaultSendOtpMail, now = () => Date.now() } = {}
) {
  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) {
    return { status: 400, body: { message: 'Enter a valid email address.' } };
  }

  const users = await db.read('users.json');
  const existingUser = Array.isArray(users)
    ? users.find((u) => u && typeof u.email === 'string' && u.email.toLowerCase() === cleanEmail)
    : null;
  const policy = validateLoginEmailPolicy({ cleanEmail, user: existingUser, portal });
  if (!policy.ok) {
    return { status: policy.status, body: { message: policy.message } };
  }

  if (sendMail === defaultSendOtpMail && !getSmtpConfig().configured) {
    return {
      status: 503,
      body: {
        message: 'Email delivery is not configured on the server yet. Ask an administrator to configure SMTP settings.',
      },
    };
  }

  const activeUser = await findActiveAccountForReset(cleanEmail);
  if (!activeUser) {
    return {
      status: 200,
      body: {
        message: 'If an active account exists for that email, a 6-digit password reset code has been sent.',
      },
    };
  }

  const outcome = await issueOtpChallenge({
    cleanEmail,
    challengeScope: 'reset',
    mailPortal: 'reset',
    sendMail,
    now,
  });
  if (outcome.status === 200) {
    return {
      status: 200,
      body: {
        message: 'If an active account exists for that email, a 6-digit password reset code has been sent.',
        expiresInSeconds: outcome.body.expiresInSeconds,
      },
    };
  }
  return outcome;
}

export async function confirmPasswordReset(
  { email, code, newPassword, portal },
  { now = () => Date.now() } = {}
) {
  const cleanEmail = normalizeEmail(email);
  const cleanCode = typeof code === 'string' || typeof code === 'number' ? String(code).trim() : '';
  if (!isValidEmail(cleanEmail)) {
    return { status: 400, body: { message: 'Enter a valid email address.' } };
  }

  const users = await db.read('users.json');
  const existingUser = Array.isArray(users)
    ? users.find((u) => u && typeof u.email === 'string' && u.email.toLowerCase() === cleanEmail)
    : null;
  const policy = validateLoginEmailPolicy({ cleanEmail, user: existingUser, portal });
  if (!policy.ok) {
    return { status: policy.status, body: { message: policy.message } };
  }

  if (!/^\d{6}$/.test(cleanCode)) {
    return { status: 400, body: { message: 'Enter the 6-digit reset code sent to your email.' } };
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
    return { status: 400, body: { message: 'New password must be between 8 and 128 characters.' } };
  }

  const verification = await consumeOtpChallenge({
    cleanEmail,
    challengeScope: 'reset',
    cleanCode,
    now,
  });
  if (!verification.ok) {
    return { status: verification.status, body: { message: verification.message } };
  }

  const activeUser = await findActiveAccountForReset(cleanEmail);
  if (!activeUser) {
    return { status: 403, body: { message: 'No active account found for that email address.' } };
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await db.update('users.json', activeUser.id, {
    passwordHash,
    tokenVersion: Number(activeUser.tokenVersion || 0) + 1,
    passwordUpdatedAt: new Date().toISOString(),
  });

  return {
    status: 200,
    body: {
      message: 'Password updated successfully. Sign in with your new password.',
      email: cleanEmail,
      role: activeUser.role,
    },
  };
}
