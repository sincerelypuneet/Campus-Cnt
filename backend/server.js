// backend/server.js (updated with admin dashboard APIs)

import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import db from './db.js';
import {
  findAvailableClassrooms,
  isValidDateKey,
  minuteOfDay,
  reservationOverlaps,
} from './services/classroomAvailability.js';
import {
  calculateAvailability,
  currentAvailability,
  formatTime as formatTeacherTime,
  minuteOfDay as teacherMinuteOfDay,
  validDateKey as validTeacherDateKey,
  weekdayForDate,
} from './services/teacherAvailability.js';
import {
  isValidDateKey as isValidComputerLabDate,
  minuteOfDay as computerLabMinuteOfDay,
  overlaps as computerLabOverlaps,
  reservationConflicts,
  reservesComputer,
} from './services/computerLabs.js';
import {
  isComputerUnderMaintenance,
  isLabUnderMaintenance,
  isClassroomUnderMaintenance,
  validateMaintenanceInput,
  getMaintenanceStatus,
  maintenanceConflictsWithReservation,
  maintenanceOverlapsWithExisting,
} from './services/labMaintenance.js';
import {
  validateUnifiedSearch,
  searchUnifiedResources,
} from './services/unifiedSearch.js';
import { getDashboard, createLabRequest } from './controllers/studentController.js';
import { requestPasswordReset, confirmPasswordReset } from './services/emailOtpAuth.js';
import { registerStudentAccount } from './services/emailPasswordAuth.js';
import {
  checkStudentBookingPolicy,
  findActiveBlackoutForDate,
  pushNotification,
  sendActorEmailAlert,
} from './services/policyAndNotifications.js';
import { createExtendedRouter } from './routes/extendedRoutes.js';
import { createOpsRouter } from './routes/opsRoutes.js';
import { createUpgradeRouter } from './routes/upgradeRoutes.js';
import { recordAuditLog } from './services/auditService.js';
import { publishCampusEvent } from './services/eventBus.js';
import {
  expandApprovedEventsToReservations,
  findActiveWaitlistHoldConflict,
  markWaitlistEntriesClaimed,
  releaseExpiredNoShows,
  resolveActor,
} from './services/smartCampusOps.js';
import { applyTimetableOverridesForDate } from './services/timetableOverrides.js';
import {
  checkAccountLoginLock,
  clearAccountLoginLock,
  createRateLimiter,
  recordFailedLoginAttempt,
} from './services/securityLimits.js';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { campusLocalDateKey, defaultCampusTimeZone, getCampusNowParts } from './utils/campusTime.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'change_this_secret';
const JWT_EXPIRES_IN = '2h';
const GOOGLE_OAUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax',
  secure: Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production',
  path: '/api/auth/google',
};

function googleOAuthConfig() {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const redirectUri = String(process.env.GOOGLE_OAUTH_REDIRECT_URI || '').trim();
  return clientId && clientSecret && redirectUri ? { clientId, clientSecret, redirectUri } : null;
}

function googleLoginUrl(portal, error) {
  const page = portal === 'student' ? '/login-student.html' : '/login.html';
  return `${page}?google_error=${encodeURIComponent(error)}`;
}

export function validateProductionSecurityEnv(env = process.env) {
  const jwtSecret = String(env.JWT_SECRET || '').trim();
  const isWeak =
    !jwtSecret ||
    jwtSecret === 'change_this_secret' ||
    jwtSecret.includes('development_secret') ||
    jwtSecret.length < 16;
  const isNodeTestRunner =
    Boolean(env.NODE_TEST_CONTEXT) || process.execArgv.includes('--test');
  const requireStrict =
    env.REQUIRE_STRONG_JWT_SECRET === 'true' ||
    (env.NODE_ENV === 'production' && !env.VERCEL && !isNodeTestRunner);

  if (isWeak && requireStrict && env.ALLOW_WEAK_JWT_SECRET !== 'true') {
    throw new Error('Production startup aborted: set a strong JWT_SECRET (>= 16 characters).');
  }
  if (isWeak && env.VERCEL && !isNodeTestRunner) {
    console.error('[SECURITY] Fallback JWT_SECRET is active on Vercel. Configure JWT_SECRET (>= 32 chars) in Vercel Environment Variables.');
  }
  return { ok: !isWeak, usingDefaultJwtSecret: isWeak };
}

validateProductionSecurityEnv();
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
  secure: Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production',
};

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"
  );
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.cookies?.token || req.headers.authorization?.startsWith('Bearer ')) return next();
  if (req.path.startsWith('/cron/')) return next();

  const host = String(req.get('host') || '').toLowerCase();
  const originHeader = req.get('origin');
  const refererHeader = req.get('referer');
  const sourceHeader = originHeader || refererHeader;
  if (!sourceHeader || !host) return next();
  try {
    const parsed = new URL(sourceHeader);
    if (parsed.host.toLowerCase() !== host) {
      return res.status(403).json({ message: 'Cross-origin state-changing request rejected.' });
    }
  } catch {
    return res.status(403).json({ message: 'Invalid request origin.' });
  }
  return next();
});
app.use(express.static(path.join(__dirname, '..', 'frontend'), {
  setHeaders(res, filePath) {
    if (/\.html$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (/\.((js)|(css)|(jpg)|(jpeg)|(png)|(webp)|(svg)|(ico))$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
}));

/** Health check endpoint */
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'CampusSpace API',
    serverTime: new Date().toISOString(),
    campusTimeZone: defaultCampusTimeZone() || 'Asia/Kolkata',
  });
});

/** Helper: generate JWT */
function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

async function resolveAuthenticatedAccount(req) {
  let token = req.cookies?.token;
  if (!token && typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }
  if (!token) return { errorStatus: 401, errorMessage: 'Authentication required' };
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (!payload || !payload.id) {
      return { errorStatus: 401, errorMessage: 'Invalid or expired token' };
    }
    const users = await db.read('users.json');
    const user = Array.isArray(users) ? users.find((u) => u && u.id === payload.id) : null;
    if (!user || user.active === false) {
      return { errorStatus: 401, errorMessage: 'Account not found or deactivated' };
    }
    if (Number(payload.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
      return { errorStatus: 401, errorMessage: 'Session revoked. Please sign in again.' };
    }
    if (user.role === 'student') {
      const students = await db.read('students.json');
      const student = Array.isArray(students)
        ? students.find(
            (s) =>
              s &&
              (s.id === user.studentId ||
                s.userId === user.id ||
                (s.email && user.email && s.email.toLowerCase() === user.email.toLowerCase()))
          )
        : null;
      if (student && student.active === false) {
        return { errorStatus: 401, errorMessage: 'Account not found or deactivated' };
      }
    }
    return { user: { id: user.id, role: user.role, email: user.email, tokenVersion: Number(user.tokenVersion || 0) } };
  } catch (err) {
    return { errorStatus: 401, errorMessage: 'Invalid or expired token' };
  }
}

async function optionalResolveUser(req) {
  const outcome = await resolveAuthenticatedAccount(req);
  return outcome.user || null;
}

/** Middleware: verify JWT and attach user */
async function authenticate(req, res, next) {
  const outcome = await resolveAuthenticatedAccount(req);
  if (!outcome.user) {
    return res.status(outcome.errorStatus || 401).json({ message: outcome.errorMessage || 'Invalid or expired token' });
  }
  req.user = outcome.user;
  next();
}

/** Middleware: role check */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Unauthenticated' });
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Forbidden: insufficient privileges' });
    }
    next();
  };
}

const handleAsync = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function validateComputerLabTime(input) {
  let { date, startTime, endTime, timeSlot } = input || {};
  if ((!startTime || !endTime) && typeof timeSlot === 'string') {
    const parts = timeSlot.split(/[-–]/).map(s => s.trim());
    if (parts.length === 2) {
      startTime = parts[0];
      endTime = parts[1];
    }
  }
  const start = computerLabMinuteOfDay(startTime);
  const end = computerLabMinuteOfDay(endTime);
  const now = new Date();
  const { dateKey: today, minutesOfDay: nowMinutes } = getCampusNowParts(now);
  if (!isValidComputerLabDate(date) || date < today) {
    return { error: 'Choose a valid date that is today or later.' };
  }
  if (start === null || end === null || start >= end) {
    return { error: 'Enter valid 24-hour times, with the end time after the start time.' };
  }
  if (date === today && start <= nowMinutes) {
    return { error: 'Choose a start time that has not passed.' };
  }
  return { value: { date, startTime, endTime } };
}

async function getComputerLabStudent(user) {
  const [students, users] = await Promise.all([db.read('students.json'), db.read('users.json')]);
  const account = users.find((item) => item.id === user.id);
  const student = students.find((item) =>
    item.id === account?.studentId ||
    item.userId === user.id ||
    (item.email && item.email.toLowerCase() === String(user.email || '').toLowerCase())
  );
  return {
    studentId: student?.studentId || student?.rollNumber || account?.studentId || user.id,
    name: student?.fullName || student?.name || '',
  };
}

function activeComputerLab(lab) {
  return lab.active !== false;
}

function isComputerLabBooking(booking) {
  return booking.active !== false && reservesComputer(booking);
}

function localDateKey(date) {
  return campusLocalDateKey(date);
}

function validateClassroomSearch(input, minCapacityRequired = true) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Enter a date, start and end time, and minimum seating capacity.' };
  }
  const { date, startTime, endTime } = input;
  const minCapacity = Number(input.minCapacity);
  if (!isValidDateKey(date) || date < localDateKey(new Date())) {
    return { error: 'Choose a valid date that is today or later.' };
  }
  if (minuteOfDay(startTime) === null || minuteOfDay(endTime) === null || minuteOfDay(startTime) >= minuteOfDay(endTime)) {
    return { error: 'Enter valid 24-hour times, with the end time after the start time.' };
  }
  if ((minCapacityRequired && (!Number.isInteger(minCapacity) || minCapacity < 1 || minCapacity > 10000)) ||
      (!minCapacityRequired && input.minCapacity !== undefined && (!Number.isInteger(minCapacity) || minCapacity < 1 || minCapacity > 10000))) {
    return { error: 'Minimum seating capacity must be a whole number from 1 to 10000.' };
  }
  for (const field of ['building', 'floor']) {
    if (input[field] !== undefined && typeof input[field] !== 'string' && typeof input[field] !== 'number') {
      return { error: `Invalid ${field} filter.` };
    }
    if (input[field] !== undefined && String(input[field]).length > 100) {
      return { error: `The ${field} filter is too long.` };
    }
  }
  return {
    value: {
      date,
      startTime,
      endTime,
      minCapacity: minCapacityRequired ? minCapacity : (Number.isInteger(minCapacity) ? minCapacity : 1),
      building: String(input.building || '').trim(),
      floor: String(input.floor ?? '').trim(),
      weekday: new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`)),
    },
  };
}

function teacherSubjects(teacher, schedule, subjectById) {
  const names = new Set();
  const assigned = Array.isArray(teacher.subjectsTaught) ? teacher.subjectsTaught : [teacher.subjectsTaught];
  for (const subject of assigned) {
    if (subject) names.add(subjectById.get(subject) || subject);
  }
  for (const entry of schedule) {
    const name = entry.subjectName || subjectById.get(entry.subjectId);
    if (name) names.add(name);
  }
  return [...names];
}

function entryHasTeacher(entry, teacherId) {
  if (!entry || !teacherId) return false;
  if (entry.teacherId === teacherId) return true;
  return Array.isArray(entry.coTeacherIds) && entry.coTeacherIds.includes(teacherId);
}

function publicTeacher(teacher, departments, subjectById, schedule) {
  const department = departments.find((item) => item.id === teacher.departmentId);
  const taught = schedule.filter((entry) => entryHasTeacher(entry, teacher.id) && entry.active !== false);
  return {
    id: teacher.id,
    teacherId: teacher.id,
    fullName: teacher.fullName || teacher.name || 'Faculty member',
    departmentId: teacher.departmentId || '',
    department: teacher.department || department?.name || 'Department not listed',
    designation: teacher.designation || 'Not listed',
    subjectsTaught: teacherSubjects(teacher, taught, subjectById),
    assignedClassrooms: Array.isArray(teacher.assignedClassrooms)
      ? teacher.assignedClassrooms
      : teacher.assignedClassrooms ? [teacher.assignedClassrooms] : [],
  };
}

function scheduleEntryDetails(entry, subjectById, classrooms) {
  const room = classrooms.find((item) => item.id === entry.classroomId);
  return {
    id: entry.id,
    day: entry.day || '',
    date: entry.date || '',
    startTime: entry.startTime || '',
    endTime: entry.endTime || '',
    subjectName: entry.subjectName || subjectById.get(entry.subjectId) || entry.activity || 'Scheduled activity',
    building: entry.building || room?.building || '',
    classroom: entry.classroomNumber || room?.roomNumber || room?.classroomNumber || room?.name || '',
    departmentId: entry.departmentId || '',
  };
}

function intervalsBetweenClasses(schedule) {
  const result = [];
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
    const entries = schedule.filter((entry) => String(entry.day).toLowerCase() === day.toLowerCase())
      .map((entry) => ({
        start: teacherMinuteOfDay(entry.startTime),
        end: teacherMinuteOfDay(entry.endTime),
      }))
      .filter((entry) => entry.start !== null && entry.end !== null && entry.end > entry.start)
      .sort((a, b) => a.start - b.start);
    let cursor = null;
    for (const entry of entries) {
      if (cursor !== null && entry.start > cursor) {
        result.push({ day, startTime: formatTeacherTime(cursor), endTime: formatTeacherTime(entry.start), confirmed: false });
      }
      cursor = cursor === null ? entry.end : Math.max(cursor, entry.end);
    }
  }
  return result;
}

const loginRateLimiter = createRateLimiter({ bucket: 'login', windowMs: 60_000, max: 120, message: 'Too many login attempts. Please wait a minute and try again.', persist: true });
const registerRateLimiter = createRateLimiter({ bucket: 'register', windowMs: 60_000, max: 30, message: 'Too many account registration attempts. Please wait a minute and try again.', persist: true });
const otpRateLimiter = createRateLimiter({ bucket: 'otp', windowMs: 60_000, max: 40, message: 'Too many verification code requests. Please wait a minute and try again.', persist: true });
const passwordResetConfirmLimiter = createRateLimiter({ bucket: 'pwd_reset', windowMs: 60_000, max: 25, message: 'Too many password reset confirmation attempts. Please wait a minute and try again.', persist: true });
const publicApiLimiter = createRateLimiter({ bucket: 'public', windowMs: 60_000, max: 240, message: 'Too many status requests. Please wait briefly and try again.' });
const feedbackRateLimiter = createRateLimiter({ bucket: 'feedback', windowMs: 60_000, max: 20, message: 'Please wait a minute before submitting another feedback message.' });

async function handleFailedLogin(cleanEmail) {
  const state = await recordFailedLoginAttempt(cleanEmail);
  if (state.justLocked) {
    await recordAuditLog({
      actorEmail: cleanEmail,
      actorRole: 'unknown',
      action: 'security.login_locked',
      targetType: 'user',
      summary: `Temporary 60s brute-force lock triggered for ${cleanEmail} after ${state.count} failed attempts`,
    });
  }
}

/** Login endpoint */
app.post('/api/login', loginRateLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }
  const cleanEmail = email.trim().toLowerCase();
  const lockSeconds = await checkAccountLoginLock(cleanEmail);
  if (lockSeconds) {
    res.set('Retry-After', String(lockSeconds));
    return res.status(429).json({ message: `Too many failed login attempts for this account. Try again in ${lockSeconds}s.` });
  }

  const users = await db.read('users.json');
  if (!Array.isArray(users)) {
    return res.status(500).json({ message: 'User database unavailable' });
  }
  const user = users.find(u => u && typeof u.email === 'string' && u.email.toLowerCase() === cleanEmail);
  if (!user || typeof user.passwordHash !== 'string' || !user.passwordHash) {
    await handleFailedLogin(cleanEmail);
    return res.status(401).json({ message: 'Invalid credentials' });
  }
  if (user.active === false) {
    return res.status(403).json({ message: 'Account is deactivated' });
  }
  if (user.role === 'student') {
    const students = await db.read('students.json');
    if (Array.isArray(students)) {
      const student = students.find(
        (s) =>
          s &&
          (s.id === user.studentId ||
            s.userId === user.id ||
            (s.email && s.email.toLowerCase() === cleanEmail))
      );
      if (student && student.active === false) {
        return res.status(403).json({ message: 'Account is deactivated' });
      }
    }
  }
  let match = false;
  try {
    match = await bcrypt.compare(password, user.passwordHash);
  } catch (_) {
    await handleFailedLogin(cleanEmail);
    return res.status(401).json({ message: 'Invalid credentials' });
  }
  if (!match) {
    await handleFailedLogin(cleanEmail);
    return res.status(401).json({ message: 'Invalid credentials' });
  }
  await clearAccountLoginLock(cleanEmail);
  const token = generateToken({
    id: user.id,
    role: user.role,
    email: user.email,
    tokenVersion: Number(user.tokenVersion || 0),
  });
  res.cookie('token', token, cookieOptions);
  await recordAuditLog({
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'auth.login',
    targetType: 'user',
    targetId: user.id,
    summary: `${user.email} signed in (${user.role})`,
  });
  res.json({ message: 'Login successful', role: user.role, email: user.email });
});

app.get('/api/auth/google', (req, res) => {
  const portal = req.query.portal === 'student' ? 'student' : req.query.portal === 'staff' ? 'staff' : null;
  if (!portal) return res.status(400).json({ message: 'Choose a valid sign-in portal.' });

  const config = googleOAuthConfig();
  if (!config) return res.redirect(303, googleLoginUrl(portal, 'not_configured'));

  const state = randomBytes(32).toString('hex');
  const allowedNextPages = new Set([
    'find-classroom.html',
    'find-teacher.html',
    'computer-labs.html',
    'find-resource.html',
  ]);
  const next = portal === 'student' && allowedNextPages.has(String(req.query.next || ''))
    ? String(req.query.next)
    : '';
  res.cookie('google_oauth_state', state, {
    ...GOOGLE_OAUTH_COOKIE_OPTIONS,
    maxAge: 10 * 60 * 1000,
  });
  res.cookie('google_oauth_portal', portal, {
    ...GOOGLE_OAUTH_COOKIE_OPTIONS,
    maxAge: 10 * 60 * 1000,
  });
  res.cookie('google_oauth_next', next, {
    ...GOOGLE_OAUTH_COOKIE_OPTIONS,
    maxAge: 10 * 60 * 1000,
  });

  const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authorizationUrl.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
  }).toString();
  return res.redirect(302, authorizationUrl.toString());
});

app.get('/api/auth/google/callback', async (req, res) => {
  const portal = req.cookies?.google_oauth_portal === 'student' ? 'student' : 'staff';
  const clearOAuthCookies = () => {
    for (const name of ['google_oauth_state', 'google_oauth_portal', 'google_oauth_next']) {
      res.clearCookie(name, GOOGLE_OAUTH_COOKIE_OPTIONS);
    }
  };
  const fail = (error) => {
    clearOAuthCookies();
    return res.redirect(303, googleLoginUrl(portal, error));
  };

  const config = googleOAuthConfig();
  if (!config) return fail('not_configured');
  if (typeof req.query.error === 'string') return fail('cancelled');

  const expectedState = req.cookies?.google_oauth_state;
  const actualState = typeof req.query.state === 'string' ? req.query.state : '';
  if (
    typeof expectedState !== 'string' ||
    !/^[a-f0-9]{64}$/.test(expectedState) ||
    expectedState.length !== actualState.length ||
    !timingSafeEqual(Buffer.from(expectedState), Buffer.from(actualState))
  ) {
    return fail('invalid_state');
  }
  if (typeof req.query.code !== 'string' || !req.query.code) return fail('provider_error');

  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: req.query.code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) {
      console.error(`[AUTH] Google OAuth token exchange failed (${tokenResponse.status}).`);
      return fail('provider_error');
    }
    const tokens = await tokenResponse.json();
    if (typeof tokens.access_token !== 'string' || !tokens.access_token) return fail('provider_error');

    const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!profileResponse.ok) {
      console.error(`[AUTH] Google user profile lookup failed (${profileResponse.status}).`);
      return fail('provider_error');
    }
    const profile = await profileResponse.json();
    if (
      profile.email_verified !== true ||
      typeof profile.email !== 'string' ||
      !profile.email.trim()
    ) {
      return fail('unverified_email');
    }

    const cleanEmail = profile.email.trim().toLowerCase();
    const users = await db.read('users.json');
    if (!Array.isArray(users)) {
      console.error('[AUTH] User database unavailable during Google sign-in.');
      return fail('provider_error');
    }
    const user = users.find(
      (candidate) =>
        candidate &&
        typeof candidate.email === 'string' &&
        candidate.email.toLowerCase() === cleanEmail
    );
    if (!user) return fail('account_not_found');
    if (user.active === false) return fail('account_deactivated');
    if (portal === 'student' ? user.role !== 'student' : !['admin', 'teacher'].includes(user.role)) {
      return fail('role_mismatch');
    }
    if (user.role === 'student') {
      const students = await db.read('students.json');
      const student = Array.isArray(students)
        ? students.find(
            (record) =>
              record &&
              (record.id === user.studentId ||
                record.userId === user.id ||
                (typeof record.email === 'string' && record.email.toLowerCase() === cleanEmail))
          )
        : null;
      if (student?.active === false) return fail('account_deactivated');
    }

    await clearAccountLoginLock(cleanEmail);
    const token = generateToken({
      id: user.id,
      role: user.role,
      email: user.email,
      tokenVersion: Number(user.tokenVersion || 0),
    });
    res.cookie('token', token, cookieOptions);
    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'auth.login',
      targetType: 'user',
      targetId: user.id,
      summary: `${user.email} signed in with Google (${user.role})`,
    });

    const next = portal === 'student' ? req.cookies?.google_oauth_next : '';
    const target = portal === 'student'
      ? (next ? `/${next}` : '/student.html')
      : (user.role === 'admin' ? '/admin.html' : '/teacher.html');
    clearOAuthCookies();
    return res.redirect(303, target);
  } catch (error) {
    console.error('[AUTH] Google sign-in failed:', error);
    return fail('provider_error');
  }
});

/** Student Email + Password self-registration endpoint */
app.post('/api/auth/register', registerRateLimiter, handleAsync(async (req, res) => {
  const outcome = await registerStudentAccount(req.body || {});
  if (outcome.status !== 201 || !outcome.user) {
    return res.status(outcome.status).json(outcome.body);
  }
  const token = generateToken({
    id: outcome.user.id,
    role: outcome.user.role,
    email: outcome.user.email,
    tokenVersion: Number(outcome.user.tokenVersion || 0),
  });
  res.cookie('token', token, cookieOptions);
  await recordAuditLog({
    actorId: outcome.user.id,
    actorEmail: outcome.user.email,
    actorRole: outcome.user.role,
    action: 'auth.register',
    targetType: 'user',
    targetId: outcome.user.id,
    summary: `${outcome.user.email} registered a student account`,
  });
  return res.status(201).json({
    message: 'Account created successfully',
    role: outcome.user.role,
    email: outcome.user.email,
    created: Boolean(outcome.created),
  });
}));

/** Email-verified Forgot Password reset endpoints */
app.post('/api/auth/password-reset/request', otpRateLimiter, handleAsync(async (req, res) => {
  const outcome = await requestPasswordReset(req.body || {});
  return res.status(outcome.status).json(outcome.body);
}));

app.post('/api/auth/password-reset/confirm', passwordResetConfirmLimiter, handleAsync(async (req, res) => {
  const outcome = await confirmPasswordReset(req.body || {});
  if (outcome.status === 200) {
    await recordAuditLog({
      actorEmail: outcome.body.email,
      actorRole: outcome.body.role || 'user',
      action: 'auth.password_reset',
      targetType: 'user',
      summary: `${outcome.body.email} reset password via email verification code`,
    });
  }
  return res.status(outcome.status).json(outcome.body);
}));

/** Current user endpoint */
app.get('/api/auth/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

/** Revoke all active sessions for current user */
app.post('/api/auth/logout-all', authenticate, handleAsync(async (req, res) => {
  const user = await db.getById('users.json', req.user.id);
  const nextVersion = Number(user?.tokenVersion || 0) + 1;
  if (user) {
    await db.update('users.json', user.id, {
      tokenVersion: nextVersion,
      sessionsRevokedAt: new Date().toISOString(),
    });
  }
  res.clearCookie('token', cookieOptions);
  await recordAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'auth.logout_all',
    targetType: 'user',
    targetId: req.user.id,
    summary: `${req.user.email} revoked all active sessions`,
  });
  res.json({ message: 'All sessions have been signed out. Please log in again.' });
}));

/** Change password for authenticated account */
app.post('/api/auth/change-password', authenticate, handleAsync(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
    return res.status(400).json({ message: 'New password must be between 8 and 128 characters.' });
  }
  const user = await db.getById('users.json', req.user.id);
  if (!user || user.active === false) {
    return res.status(404).json({ message: 'Account not found.' });
  }
  if (user.passwordHash) {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      return res.status(400).json({ message: 'Enter your current password.' });
    }
    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ message: 'Current password is incorrect.' });
    }
  }
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const nextVersion = Number(user.tokenVersion || 0) + 1;
  await db.update('users.json', user.id, {
    passwordHash,
    tokenVersion: nextVersion,
    passwordUpdatedAt: new Date().toISOString(),
  });
  const freshToken = generateToken({
    id: user.id,
    role: user.role,
    email: user.email,
    tokenVersion: nextVersion,
  });
  res.cookie('token', freshToken, cookieOptions);
  await recordAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'auth.change_password',
    targetType: 'user',
    targetId: user.id,
    summary: `${req.user.email} changed account password (old tokens revoked)`,
  });
  res.json({ message: 'Password updated successfully.' });
}));

/** Logout endpoint */
app.post('/api/logout', (req, res) => {
  res.clearCookie('token', cookieOptions);
  res.json({ message: 'Logged out' });
});

/** Admin stats endpoint */
app.get('/api/admin/stats', authenticate, requireRole('admin'), async (req, res) => {
  const [teachers, students, classrooms, labs, timetable, labBookings, issues, eventRequests] = await Promise.all([
    db.read('teachers.json'),
    db.read('students.json'),
    db.read('classrooms.json'),
    db.read('laboratories.json'),
    db.read('timetable.json'),
    db.read('lab_bookings.json'),
    db.read('issues.json'),
    db.read('event_requests.json'),
  ]);

  const activeTeachers = (Array.isArray(teachers) ? teachers : []).filter((t) => t && t.active !== false);
  const activeStudents = (Array.isArray(students) ? students : []).filter((s) => s && s.active !== false);
  const activeClassrooms = (Array.isArray(classrooms) ? classrooms : []).filter((c) => c && c.active !== false);
  const activeLabs = (Array.isArray(labs) ? labs : []).filter((l) => l && l.active !== false);

  const today = getCampusNowParts().weekday; // e.g., "Monday"
  const todaysClasses = (Array.isArray(timetable) ? timetable : [])
    .filter((entry) => entry && entry.active !== false && String(entry.day || '').trim().toLowerCase() === today.toLowerCase())
    .sort((a, b) => (minuteOfDay(a.startTime) ?? 9999) - (minuteOfDay(b.startTime) ?? 9999));

  // Determine free classrooms (those not used in today's classes)
  const occupiedIds = new Set(todaysClasses.map((c) => c.classroomId));
  const freeClassrooms = activeClassrooms.filter((c) => !occupiedIds.has(c.id));

  // Pending queues across labs, issues, and seminar events
  const pendingBookings = (Array.isArray(labBookings) ? labBookings : []).filter(
    (b) => b && b.active !== false && (!b.status || b.status === 'pending')
  );
  const openIssuesCount = (Array.isArray(issues) ? issues : []).filter(
    (i) => i && i.active !== false && ['open', 'in_progress'].includes(String(i.status || 'open'))
  ).length;
  const pendingEventsCount = (Array.isArray(eventRequests) ? eventRequests : []).filter(
    (e) => e && e.active !== false && String(e.status || 'pending').toLowerCase() === 'pending'
  ).length;

  res.json({
    totalTeachers: activeTeachers.length,
    totalStudents: activeStudents.length,
    totalClassrooms: activeClassrooms.length,
    totalLaboratories: activeLabs.length,
    todaysClasses,
    freeClassrooms,
    pendingLabBookings: pendingBookings,
    pendingLabBookingsCount: pendingBookings.length,
    openIssuesCount,
    pendingEventsCount,
  });
});

/** Example protected routes */

/** Teacher Management APIs (Admin only) */

/** Teacher Management APIs (Admin only) */

app.get('/api/student/faculty/options', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const [teachers, departments, subjects, timetable] = await Promise.all([
    db.read('teachers.json'),
    db.read('departments.json'),
    db.read('subjects.json'),
    db.read('timetable.json'),
  ]);
  const subjectNames = new Map(subjects.map((subject) => [subject.id, subject.name]));
  const subjectOptions = new Map(subjects.filter((subject) => subject.active !== false).map((subject) => [subject.id, subject.name]));
  for (const teacher of teachers.filter((item) => item.active !== false)) {
    const assigned = Array.isArray(teacher.subjectsTaught) ? teacher.subjectsTaught : [teacher.subjectsTaught];
    for (const value of assigned.filter(Boolean)) {
      const name = subjectNames.get(value) || value;
      if (![...subjectOptions.values()].some((item) => item.toLowerCase() === String(name).toLowerCase())) {
        subjectOptions.set(String(name), String(name));
      }
    }
  }
  for (const entry of timetable.filter((item) => item.active !== false)) {
    const name = entry.subjectName || subjectNames.get(entry.subjectId);
    if (name && ![...subjectOptions.values()].some((item) => item.toLowerCase() === String(name).toLowerCase())) {
      subjectOptions.set(String(name), String(name));
    }
  }
  res.json({
    departments: departments.filter((item) => item.active !== false).map(({ id, name }) => ({ id, name })),
    subjects: [...subjectOptions].map(([id, name]) => ({ id, name })),
    designations: [...new Set(teachers.filter((item) => item.active !== false).map((item) => item.designation).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
  });
}));

app.get('/api/student/faculty/search', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const filters = {};
  for (const field of ['name', 'department', 'subject', 'teacherId', 'designation']) {
    const value = req.query[field];
    if (value !== undefined && (typeof value !== 'string' || value.length > 120)) {
      return res.status(400).json({ message: `Invalid ${field} search filter.` });
    }
    filters[field] = String(value || '').trim().toLowerCase();
  }
  const [teachers, departments, subjects, timetable] = await Promise.all([
    db.read('teachers.json'),
    db.read('departments.json'),
    db.read('subjects.json'),
    db.read('timetable.json'),
  ]);
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject.name]));
  const profiles = teachers.filter((teacher) => teacher.active !== false).map((teacher) =>
    publicTeacher(teacher, departments, subjectById, timetable)
  ).filter((teacher) => {
    if (filters.name && !teacher.fullName.toLowerCase().includes(filters.name)) return false;
    if (filters.teacherId && !teacher.teacherId.toLowerCase().includes(filters.teacherId)) return false;
    if (filters.department && !teacher.department.toLowerCase().includes(filters.department) &&
        !teacher.departmentId.toLowerCase().includes(filters.department)) return false;
    if (filters.designation && !teacher.designation.toLowerCase().includes(filters.designation)) return false;
    if (filters.subject && !teacher.subjectsTaught.some((subject) => subject.toLowerCase().includes(filters.subject))) return false;
    return true;
  }).sort((a, b) => a.fullName.localeCompare(b.fullName));
  res.json({ teachers: profiles });
}));

app.get('/api/student/faculty/:id', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const [teachers, departments, subjects, timetable, classrooms, availabilityRecords] = await Promise.all([
    db.read('teachers.json'),
    db.read('departments.json'),
    db.read('subjects.json'),
    db.read('timetable.json'),
    db.read('classrooms.json'),
    db.read('teacher_availability.json'),
  ]);
  const teacher = teachers.find((item) => item.id === req.params.id && item.active !== false);
  if (!teacher) return res.status(404).json({ message: 'Teacher not found.' });
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject.name]));
  const schedule = timetable.filter((entry) => entryHasTeacher(entry, teacher.id) && entry.active !== false)
    .map((entry) => scheduleEntryDetails(entry, subjectById, classrooms));
  const profile = publicTeacher(teacher, departments, subjectById, timetable);
  profile.subjectsTaught = teacherSubjects(teacher, timetable.filter((entry) => entryHasTeacher(entry, teacher.id) && entry.active !== false), subjectById);
  profile.assignedClassrooms = profile.assignedClassrooms.map((assigned) => {
    const room = classrooms.find((item) => item.id === assigned);
    return room ? (room.roomNumber || room.classroomNumber || room.name) : assigned;
  });
  const now = new Date();
  const { weekday: today, dateKey: todayDate, dayIndex: todayDayIndex, minutesOfDay: nowMinutes } = getCampusNowParts(now);
  const todaySchedule = schedule.filter((entry) =>
    entry.date ? entry.date === todayDate : entry.day.toLowerCase() === today.toLowerCase()
  ).sort((a, b) => (teacherMinuteOfDay(a.startTime) ?? 0) - (teacherMinuteOfDay(b.startTime) ?? 0));
  const weekdayIndex = new Map(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => [day.toLowerCase(), index]));
  const upcomingClasses = schedule.filter((entry) => {
    if (entry.date && entry.date < todayDate) return false;
    const entryDay = entry.date
      ? new Date(`${entry.date}T00:00:00.000Z`).getUTCDay()
      : weekdayIndex.get(entry.day.toLowerCase());
    if (entryDay === undefined) return false;
    const delta = (entryDay - todayDayIndex + 7) % 7;
    return delta > 0 || (delta === 0 && (teacherMinuteOfDay(entry.startTime) ?? -1) > nowMinutes);
  }).sort((a, b) => {
    const aDay = a.date ? new Date(`${a.date}T00:00:00.000Z`).getUTCDay() : weekdayIndex.get(a.day.toLowerCase());
    const bDay = b.date ? new Date(`${b.date}T00:00:00.000Z`).getUTCDay() : weekdayIndex.get(b.day.toLowerCase());
    const aDelta = (aDay - now.getDay() + 7) % 7;
    const bDelta = (bDay - now.getDay() + 7) % 7;
    return aDelta - bDelta || (teacherMinuteOfDay(a.startTime) ?? 0) - (teacherMinuteOfDay(b.startTime) ?? 0);
  });
  const current = currentAvailability({ teacher, timetable, availabilityRecords, now });
  profile.currentAvailability = {
    ...current,
    message: current.confirmed
      ? 'This time is covered by a confirmed availability record.'
      : 'No confirmed availability is recorded for this time.',
  };
  res.json({
    teacher: profile,
    weeklyTimetable: schedule.sort((a, b) =>
      (weekdayIndex.get(a.day.toLowerCase()) ?? 7) - (weekdayIndex.get(b.day.toLowerCase()) ?? 7) ||
      (teacherMinuteOfDay(a.startTime) ?? 0) - (teacherMinuteOfDay(b.startTime) ?? 0)
    ),
    todaySchedule,
    upcomingClasses,
    freePeriods: intervalsBetweenClasses(schedule),
  });
}));

app.post('/api/student/faculty/:id/availability', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const input = req.body;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return res.status(400).json({ message: 'Enter a date, day, start time, and end time.' });
  }
  const { date, day, startTime, endTime } = input;
  const minDate = localDateKey(new Date());
  if (!validTeacherDateKey(date) || date < minDate) {
    return res.status(400).json({ message: 'Choose a valid date that is today or later.' });
  }
  if (typeof day !== 'string' || day !== weekdayForDate(date)) {
    return res.status(400).json({ message: 'The selected day must match the selected date.' });
  }
  const start = teacherMinuteOfDay(startTime);
  const end = teacherMinuteOfDay(endTime);
  if (start === null || end === null || end <= start) {
    return res.status(400).json({ message: 'Enter valid 24-hour times, with the end time after the start time.' });
  }
  if (input.department !== undefined && (typeof input.department !== 'string' || input.department.length > 120)) {
    return res.status(400).json({ message: 'Invalid department filter.' });
  }
  const teacher = await db.getById('teachers.json', req.params.id);
  if (!teacher || teacher.active === false) return res.status(404).json({ message: 'Teacher not found.' });
  const [timetable, availabilityRecords, subjects, classrooms] = await Promise.all([
    db.read('timetable.json'),
    db.read('teacher_availability.json'),
    db.read('subjects.json'),
    db.read('classrooms.json'),
  ]);
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject.name]));
  const result = calculateAvailability({
    teacher,
    timetable,
    availabilityRecords,
    date,
    day,
    startTime,
    endTime,
    department: input.department || '',
  });
  res.json({
    ...result,
    overlappingClasses: result.overlappingClasses.map((entry) => scheduleEntryDetails(entry, subjectById, classrooms)),
  });
}));

// Get all teachers (optionally filter by department or search query)
// ---------- Student API: Find a Teacher ----------
// Search teachers with various filters (read‑only for students)
app.get('/api/student/teachers', authenticate, requireRole('student', 'admin'), async (req, res) => {
  const { name, department, subject, teacherId, designation, q } = req.query;
  const teachers = await db.read('teachers.json');
  let result = teachers;
  if (teacherId) result = result.filter(t => t.id === teacherId);
  if (name) {
    const lc = name.toLowerCase();
    result = result.filter(t => t.fullName && t.fullName.toLowerCase().includes(lc));
  }
  if (designation) {
    const lc = designation.toLowerCase();
    result = result.filter(t => t.designation && t.designation.toLowerCase().includes(lc));
  }
  if (department) result = result.filter(t => t.departmentId === department);
  if (subject) result = result.filter(t => (t.subjectsTaught || []).includes(subject));
  if (q) {
    const lc = q.toLowerCase();
    result = result.filter(t =>
      (t.fullName && t.fullName.toLowerCase().includes(lc)) ||
      (t.email && t.email.toLowerCase().includes(lc))
    );
  }
  res.json(result);
});

// Get full teacher profile with timetable info (read‑only)
app.get('/api/student/teacher/:id', authenticate, requireRole('student', 'admin'), async (req, res) => {
  const { id } = req.params;
  const teacher = await db.getById('teachers.json', id);
  if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
  const timetable = await db.read('timetable.json');
  const teacherSchedule = timetable.filter(entry => entryHasTeacher(entry, id) && entry.active !== false);
  const today = getCampusNowParts().weekday;
  const todays = teacherSchedule.filter(e => e.day === today);
  const upcoming = teacherSchedule.filter(e => {
    const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
    const idx = days.indexOf(e.day);
    const todayIdx = days.indexOf(today);
    return idx > todayIdx;
  });
  res.json({ teacher, schedule: teacherSchedule, todays, upcoming });
});

// Availability check for a teacher
app.post('/api/student/teacher/:id/availability', authenticate, requireRole('student', 'admin'), async (req, res) => {
  const { id } = req.params;
  const { date, day, startTime, endTime, department } = req.body; // HH:MM 24h format
  const teacher = await db.getById('teachers.json', id);
  if (!teacher) return res.status(404).json({ message: 'Teacher not found' });
  const timetable = await db.read('timetable.json');
  const entries = timetable.filter(e => entryHasTeacher(e, id) && e.active !== false && (!department || e.departmentId === department));

  const toMins = t => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };
  const queryStart = toMins(startTime);
  const queryEnd = toMins(endTime);

  const overlapping = entries.filter(e => {
    if (day && e.day !== day) return false;
    const clsStart = toMins(e.startTime);
    const clsEnd = toMins(e.endTime);
    return !(clsEnd <= queryStart || clsStart >= queryEnd);
  });

  let status = 'Not scheduled';
  if (overlapping.length) status = 'Busy';

  // Compute free intervals
  const occupied = overlapping.map(e => ({ start: toMins(e.startTime), end: toMins(e.endTime) }));
  occupied.sort((a, b) => a.start - b.start);
  const freeIntervals = [];
  let cursor = queryStart;
  for (const occ of occupied) {
    if (occ.start > cursor) freeIntervals.push({ start: cursor, end: occ.start });
    cursor = Math.max(cursor, occ.end);
  }
  if (cursor < queryEnd) freeIntervals.push({ start: cursor, end: queryEnd });

  const fmt = mins => {
    const h = String(Math.floor(mins / 60)).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    return `${h}:${m}`;
  };
  const freeSlots = freeIntervals.map(i => ({ start: fmt(i.start), end: fmt(i.end) }));

  res.json({ status, overlapping, freeSlots });
});

// Teacher Management APIs (Admin only)
app.get('/api/admin/teachers', authenticate, requireRole('admin'), async (req, res) => {
  const { department, q } = req.query;
  const teachers = await db.read('teachers.json');
  let result = teachers;
  if (department) {
    result = result.filter(t => t.departmentId === department);
  }
  if (q) {
    const lc = q.toLowerCase();
    result = result.filter(t =>
      (t.fullName && t.fullName.toLowerCase().includes(lc)) ||
      (t.email && t.email.toLowerCase().includes(lc))
    );
  }
  res.json(result);
});

// Add a new teacher and associated user account
app.post('/api/admin/teachers', authenticate, requireRole('admin'), async (req, res) => {
  const {
    fullName,
    email,
    contactNumber,
    departmentId,
    designation,
    subjectsTaught,
    assignedClassrooms,
    profileImage,
    password,
  } = req.body;

  // Basic validation
  if (!fullName || !email || !departmentId || !designation) {
    return res.status(400).json({ message: 'Missing required teacher fields' });
  }
  // Ensure email uniqueness across users
  const users = await db.read('users.json');
  if (users.some(u => u.email.toLowerCase() === email.toLowerCase())) {
    return res.status(409).json({ message: 'Email already in use' });
  }

  // Create teacher record (ID generated by db.add)
  const teacherRecord = {
    fullName,
    email,
    contactNumber: contactNumber || '',
    departmentId,
    designation,
    subjectsTaught: subjectsTaught || [],
    assignedClassrooms: assignedClassrooms || [],
    profileImage: profileImage || null,
    active: true,
    createdAt: new Date().toISOString(),
  };
  const newTeacher = await db.add('teachers.json', teacherRecord);

  // Create linked user account (role: teacher)
  const passwordHash = await bcrypt.hash(password || 'ChangeMe123', 12);
  const userRecord = {
    email,
    passwordHash,
    role: 'teacher',
    teacherId: newTeacher.id,
    active: true,
    createdAt: new Date().toISOString(),
  };
  const createdUser = await db.add('users.json', userRecord);

  res.status(201).json({ teacher: newTeacher, userId: createdUser.id });
});

// Update teacher details (admin only)
app.put('/api/admin/teachers/:id', authenticate, requireRole('admin'), async (req, res) => {
  const { id } = req.params;
  const patch = req.body;

  // Prevent email change that would duplicate another user email
  if (patch.email) {
    const users = await db.read('users.json');
    const conflict = users.find(u => u.email.toLowerCase() === patch.email.toLowerCase() && u.teacherId !== id);
    if (conflict) {
      return res.status(409).json({ message: 'Email already in use by another account' });
    }
  }

  const updatedTeacher = await db.update('teachers.json', id, patch);
  if (!updatedTeacher) return res.status(404).json({ message: 'Teacher not found' });

  // Keep user email in sync if changed
  if (patch.email) {
    const users = await db.read('users.json');
    const user = users.find(u => u.teacherId === id);
    if (user) {
      await db.update('users.json', user.id, { email: patch.email });
    }
  }

  res.json(updatedTeacher);
});

// Deactivate (soft delete) a teacher – keep record for historical data
app.delete('/api/admin/teachers/:id', authenticate, requireRole('admin'), async (req, res) => {
  const { id } = req.params;
  const teacher = await db.getById('teachers.json', id);
  if (!teacher) return res.status(404).json({ message: 'Teacher not found' });

  // Mark as inactive
  await db.update('teachers.json', id, { active: false });

  // Optionally deactivate linked user account (prevent login)
  const users = await db.read('users.json');
  const user = users.find(u => u.teacherId === id);
  if (user) {
    await db.update('users.json', user.id, { active: false });
  }

  res.json({ message: 'Teacher deactivated' });
});

app.get('/api/teacher/timetable', authenticate, requireRole('teacher'), async (req, res) => {
  const { id: userId } = req.user;
  const users = await db.read('users.json');
  const user = users.find(u => u.id === userId);
  if (!user || !user.teacherId) return res.status(404).json({ message: 'Teacher profile not found' });
  const teacherId = user.teacherId;
  const tt = await db.find('timetable.json', r => entryHasTeacher(r, teacherId) && r.active !== false);
  res.json(tt);
});

app.get('/api/student/dashboard', authenticate, requireRole('student'), handleAsync(getDashboard));

app.post('/api/student/lab-requests', authenticate, requireRole('student'), handleAsync(createLabRequest));

app.get('/api/student/computer-labs', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const hasTimeFilter = ['date', 'startTime', 'endTime'].some((key) => req.query[key] !== undefined);
  let slot = null;
  if (hasTimeFilter) {
    const validation = validateComputerLabTime(req.query);
    if (validation.error) return res.status(400).json({ message: validation.error });
    slot = validation.value;
  }
  const [laboratories, bookings, profile, maintenance] = await Promise.all([
    db.read('laboratories.json'),
    db.read('lab_bookings.json'),
    getComputerLabStudent(req.user),
    db.read('maintenance.json'),
  ]);
  const labs = laboratories.filter(activeComputerLab).map((lab) => {
    const computers = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
    return {
      ...lab,
      category: lab.category || lab.type || 'LPC',
      computers: computers.filter((computer) => computer.active !== false).map((computer) => {
        const inMaintenance = slot && isComputerUnderMaintenance(computer.id, lab.id, slot, maintenance);
        const reservation = slot && !inMaintenance && bookings.find((booking) =>
          isComputerLabBooking(booking) &&
          booking.labId === lab.id &&
          booking.computerId === computer.id &&
          computerLabOverlaps(booking, slot)
        );
        return {
          ...computer,
          availability: slot ? (inMaintenance ? 'maintenance' : (reservation ? 'occupied' : 'available')) : 'unknown',
        };
      }),
    };
  });
  res.json({ labs, profile });
}));

app.get('/api/student/computer-lab-requests', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const [bookings, laboratories] = await Promise.all([
    db.read('lab_bookings.json'),
    db.read('laboratories.json'),
  ]);
  const labNames = new Map(laboratories.map((lab) => [lab.id, lab.name]));
  const records = bookings
    .filter((booking) => booking.userId === req.user.id)
    .map((booking) => ({ ...booking, labName: booking.labName || labNames.get(booking.labId) || 'Computer lab' }))
    .sort((first, second) => String(second.createdAt || '').localeCompare(String(first.createdAt || '')));
  res.json({ requests: records });
}));

app.post('/api/student/computer-lab-bookings', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const { labId, computerId } = req.body || {};
  const validation = validateComputerLabTime(req.body);
  if (validation.error) return res.status(400).json({ message: validation.error });
  if (typeof labId !== 'string' || !labId.trim() || typeof computerId !== 'string' || !computerId.trim()) {
    return res.status(400).json({ message: 'Choose a laboratory and an available computer.' });
  }
  const [laboratories, profile, maintenance] = await Promise.all([
    db.read('laboratories.json'),
    getComputerLabStudent(req.user),
    db.read('maintenance.json'),
  ]);
  const lab = laboratories.find((item) => item.id === labId && activeComputerLab(item));
  if (!lab) return res.status(404).json({ message: 'Computer laboratory not found.' });
  if ((lab.category || lab.type || 'LPC') !== 'LPC') {
    return res.status(400).json({ message: 'High Performance Computing Lab bookings must be submitted as a request.' });
  }
  const computers = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
  const computer = computers.find((item) => item.id === computerId && item.active !== false);
  if (!computer) return res.status(404).json({ message: 'Computer not found in this laboratory.' });

  if (isComputerUnderMaintenance(computer.id, lab.id, validation.value, maintenance)) {
    return res.status(409).json({ message: 'That computer is currently scheduled for maintenance during the requested time.' });
  }
  const policy = await checkStudentBookingPolicy({
    resourceKind: 'lab',
    ...validation.value,
    userId: req.user.id,
    studentId: profile.studentId,
    todayKey: localDateKey(new Date()),
  });
  if (!policy.allowed) {
    return res.status(policy.status).json({ message: policy.message });
  }
  const waitlistHold = await findActiveWaitlistHoldConflict({
    resourceKind: 'lab',
    resourceId: lab.id,
    ...validation.value,
    userId: req.user.id,
    studentId: profile.studentId,
  });
  if (waitlistHold) {
    return res.status(409).json({
      message: 'This laboratory slot is temporarily held on a priority waitlist offer for the next student in queue.',
    });
  }
  const bookingId = db.generateId();
  const reservation = {
    id: bookingId,
    labId: lab.id,
    labName: lab.name || 'Computer laboratory',
    category: 'LPC',
    computerId: computer.id,
    computerName: computer.name || computer.label || 'Computer',
    userId: req.user.id,
    studentId: profile.studentId,
    studentName: profile.name,
    ...validation.value,
    status: 'confirmed',
    createdAt: new Date().toISOString(),
  };
  let result = null;
  const storageInfo = db.getStorageInfo();
  if (storageInfo.mode === 'supabase' && storageInfo.storageMode === 'relational') {
    const rpcRes = await db.rpc('book_lab_computer_atomic', {
      p_id: bookingId,
      p_lab_id: lab.id,
      p_computer_id: computer.id,
      p_user_id: req.user.id,
      p_date: validation.value.date,
      p_start_time: validation.value.startTime,
      p_end_time: validation.value.endTime,
      p_payload: reservation,
    });
    if (rpcRes.ok && rpcRes.data && typeof rpcRes.data.inserted === 'boolean') {
      result = rpcRes.data.inserted ? { inserted: true, record: reservation } : { inserted: false };
    }
  }
  if (!result) {
    result = await db.addIf(
      'lab_bookings.json',
      reservation,
      (existing) => isComputerLabBooking(existing) && reservationConflicts(existing, reservation),
    );
  }
  if (!result.inserted) return res.status(409).json({ message: 'That computer has already been booked for an overlapping time. Check availability again.' });
  await markWaitlistEntriesClaimed({
    resourceKind: 'lab',
    resourceId: lab.id,
    ...validation.value,
    userId: req.user.id,
    studentId: profile.studentId,
    bookingId: result.record.id,
  });
  await pushNotification({
    userId: req.user.id,
    studentId: profile.studentId,
    type: 'lab_booking',
    title: 'LPC computer reserved',
    message: `Reserved ${computer.name || 'PC'} in ${lab.name || 'lab'} on ${validation.value.date} (${validation.value.startTime}–${validation.value.endTime}).`,
    meta: { bookingId: result.record.id, labId: lab.id },
  });
  res.status(201).json({ booking: result.record });
}));

app.post('/api/student/computer-lab-requests', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const { labId, studentId, name, purpose } = req.body || {};
  const validation = validateComputerLabTime(req.body);
  if (validation.error) return res.status(400).json({ message: validation.error });
  if (
    typeof labId !== 'string' || !labId.trim() ||
    typeof studentId !== 'string' || !studentId.trim() || studentId.length > 120 ||
    typeof name !== 'string' || !name.trim() || name.trim().length > 120 ||
    typeof purpose !== 'string' || !purpose.trim() || purpose.trim().length > 500
  ) {
    return res.status(400).json({ message: 'Student ID, name, laboratory, date, start and end times, and purpose are required.' });
  }
  const [laboratories, profile] = await Promise.all([
    db.read('laboratories.json'),
    getComputerLabStudent(req.user),
  ]);
  if (profile.studentId && studentId.trim() !== profile.studentId) {
    return res.status(403).json({ message: 'Student ID must match your CampusSpace profile.' });
  }
  if (profile.name && name.trim().toLowerCase() !== profile.name.trim().toLowerCase()) {
    return res.status(403).json({ message: 'Name must match your CampusSpace profile.' });
  }
  const lab = laboratories.find((item) => item.id === labId && activeComputerLab(item));
  if (!lab) return res.status(404).json({ message: 'Computer laboratory not found.' });
  if ((lab.category || lab.type) !== 'HPC') {
    return res.status(400).json({ message: 'Choose a High Performance Computing Lab for an approval request.' });
  }
  const policy = await checkStudentBookingPolicy({
    resourceKind: 'lab',
    ...validation.value,
    userId: req.user.id,
    studentId: profile.studentId || studentId.trim(),
    todayKey: localDateKey(new Date()),
  });
  if (!policy.allowed) {
    return res.status(policy.status).json({ message: policy.message });
  }
  const request = await db.add('lab_bookings.json', {
    labId: lab.id,
    labName: lab.name || 'Computer laboratory',
    category: 'HPC',
    userId: req.user.id,
    studentId: profile.studentId || studentId.trim(),
    studentName: profile.name || name.trim(),
    ...validation.value,
    purpose: purpose.trim(),
    status: 'pending',
    sentTo: 'Lab Head/Admin',
    createdAt: new Date().toISOString(),
  });
  await pushNotification({
    targetRole: 'admin',
    type: 'hpc_request',
    title: 'New HPC booking request',
    message: `${profile.name || name.trim()} requested ${lab.name || 'HPC lab'} on ${validation.value.date} (${validation.value.startTime}–${validation.value.endTime}).`,
    meta: { requestId: request.id, labId: lab.id },
  });
  res.status(201).json({ request });
}));

app.get('/api/admin/computer-labs', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const hasTimeFilter = ['date', 'startTime', 'endTime'].some((key) => req.query[key] !== undefined);
  let slot = null;
  if (hasTimeFilter) {
    const validation = validateComputerLabTime(req.query);
    if (validation.error) return res.status(400).json({ message: validation.error });
    slot = validation.value;
  }
  const [laboratories, bookings, maintenance] = await Promise.all([
    db.read('laboratories.json'),
    db.read('lab_bookings.json'),
    db.read('maintenance.json'),
  ]);
  const labs = laboratories.map((lab) => {
    const computers = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
    const activeComputers = computers.filter((computer) => computer.active !== false).map((computer) => {
      const inMaintenance = slot && isComputerUnderMaintenance(computer.id, lab.id, slot, maintenance);
      const reservation = slot && !inMaintenance && bookings.find((booking) =>
        isComputerLabBooking(booking) &&
        booking.labId === lab.id &&
        booking.computerId === computer.id &&
        computerLabOverlaps(booking, slot)
      );
      return {
        ...computer,
        availability: slot ? (inMaintenance ? 'maintenance' : (reservation ? 'occupied' : 'available')) : 'unknown',
      };
    });
    const occupied = activeComputers.filter((computer) => computer.availability === 'occupied' || computer.availability === 'maintenance').length;
    return {
      ...lab,
      category: lab.category || lab.type || 'LPC',
      computers: activeComputers,
      utilization: slot ? { occupied, available: activeComputers.length - occupied, total: activeComputers.length } : null,
    };
  });
  const labNames = new Map(laboratories.map((lab) => [lab.id, lab.name]));
  const requests = bookings
    .filter((booking) => booking.category === 'HPC')
    .map((booking) => ({ ...booking, labName: booking.labName || labNames.get(booking.labId) || 'Computer lab' }))
    .sort((first, second) => String(second.createdAt || '').localeCompare(String(first.createdAt || '')));
  res.json({ labs, requests });
}));

app.post('/api/admin/computer-labs', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { name, category, building, room, description } = req.body || {};
  if (
    typeof name !== 'string' || !name.trim() || name.trim().length > 120 ||
    !['LPC', 'HPC'].includes(category) ||
    typeof building !== 'string' || !building.trim() || building.trim().length > 120 ||
    (room !== undefined && (typeof room !== 'string' || room.length > 80)) ||
    (description !== undefined && (typeof description !== 'string' || description.length > 500))
  ) {
    return res.status(400).json({ message: 'Enter a lab name, LPC/HPC category, and building. Optional details must be within the allowed length.' });
  }
  const laboratory = await db.add('laboratories.json', {
    name: name.trim(),
    category,
    building: building.trim(),
    room: String(room || '').trim(),
    description: String(description || '').trim(),
    computers: [],
    active: true,
    createdAt: new Date().toISOString(),
  });
  res.status(201).json({ lab: laboratory });
}));

app.put('/api/admin/computer-labs/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { name, category, building, room, description } = req.body || {};
  if (
    typeof name !== 'string' || !name.trim() || name.trim().length > 120 ||
    !['LPC', 'HPC'].includes(category) ||
    typeof building !== 'string' || !building.trim() || building.trim().length > 120 ||
    (room !== undefined && (typeof room !== 'string' || room.length > 80)) ||
    (description !== undefined && (typeof description !== 'string' || description.length > 500))
  ) {
    return res.status(400).json({ message: 'Enter a lab name, LPC/HPC category, and building. Optional details must be within the allowed length.' });
  }
  const laboratory = await db.getById('laboratories.json', req.params.id);
  if (!laboratory) return res.status(404).json({ message: 'Computer laboratory not found.' });
  if (category !== (laboratory.category || laboratory.type || 'LPC')) {
    const bookings = await db.read('lab_bookings.json');
    if (bookings.some((booking) => booking.labId === laboratory.id && booking.status !== 'rejected')) {
      return res.status(409).json({ message: 'The lab category cannot change while it has booking history.' });
    }
  }
  const updated = await db.update('laboratories.json', laboratory.id, {
    name: name.trim(),
    category,
    building: building.trim(),
    room: String(room || '').trim(),
    description: String(description || '').trim(),
    updatedAt: new Date().toISOString(),
  });
  res.json({ lab: updated });
}));

app.delete('/api/admin/computer-labs/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const laboratory = await db.getById('laboratories.json', req.params.id);
  if (!laboratory) return res.status(404).json({ message: 'Computer laboratory not found.' });
  const bookings = await db.read('lab_bookings.json');
  const today = localDateKey(new Date());
  const hasUpcomingActivity = bookings.some((booking) =>
    booking.labId === laboratory.id && booking.date >= today &&
    (isComputerLabBooking(booking) || String(booking.status).toLowerCase() === 'pending')
  );
  if (hasUpcomingActivity) return res.status(409).json({ message: 'Resolve pending requests and future reservations before removing this lab.' });
  await db.update('laboratories.json', laboratory.id, { active: false, deletedAt: new Date().toISOString() });
  res.json({ message: 'Laboratory removed.' });
}));

app.post('/api/admin/computer-labs/:id/computers', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { name } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
    return res.status(400).json({ message: 'Enter a computer name up to 80 characters.' });
  }
  const lab = await db.getById('laboratories.json', req.params.id);
  if (!lab || !activeComputerLab(lab)) return res.status(404).json({ message: 'Computer laboratory not found.' });
  const computer = { id: db.generateId(), name: name.trim(), active: true };
  const updated = await db.mutate('laboratories.json', (laboratories) => {
    const current = laboratories.find((item) => item.id === lab.id);
    if (!current || !activeComputerLab(current)) return { changed: false, value: null };
    const computers = Array.isArray(current.computers) ? current.computers : Array.isArray(current.pcs) ? current.pcs : [];
    if (computers.some((item) => item.active !== false && item.name.toLowerCase() === computer.name.toLowerCase())) {
      return { changed: false, value: { duplicate: true } };
    }
    current.computers = [...computers, computer];
    delete current.pcs;
    return { changed: true, value: current };
  });
  if (!updated) return res.status(404).json({ message: 'Computer laboratory not found.' });
  if (updated.duplicate) return res.status(409).json({ message: 'A computer with that name already exists in this laboratory.' });
  res.status(201).json({ computer, lab: updated });
}));

app.delete('/api/admin/computer-labs/:id/computers/:computerId', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const lab = await db.getById('laboratories.json', req.params.id);
  if (!lab) return res.status(404).json({ message: 'Computer laboratory not found.' });
  const computer = (Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [])
    .find((item) => item.id === req.params.computerId && item.active !== false);
  if (!computer) return res.status(404).json({ message: 'Computer not found.' });
  const bookings = await db.read('lab_bookings.json');
  const today = localDateKey(new Date());
  if (bookings.some((booking) => booking.labId === lab.id && booking.computerId === computer.id &&
      booking.date >= today && isComputerLabBooking(booking))) {
    return res.status(409).json({ message: 'This computer has a future reservation and cannot be removed yet.' });
  }
  const updated = await db.mutate('laboratories.json', (laboratories) => {
    const current = laboratories.find((item) => item.id === lab.id);
    const computers = current && (Array.isArray(current.computers) ? current.computers : Array.isArray(current.pcs) ? current.pcs : []);
    const index = computers ? computers.findIndex((item) => item.id === computer.id && item.active !== false) : -1;
    if (index < 0) return { changed: false, value: null };
    computers[index] = { ...computers[index], active: false };
    current.computers = computers;
    delete current.pcs;
    return { changed: true, value: current };
  });
  if (!updated) return res.status(404).json({ message: 'Computer not found.' });
  res.json({ lab: updated });
}));

app.post('/api/admin/computer-lab-requests/:id/decision', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { decision, computerId } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ message: 'Choose approve or reject.' });
  }
  const request = await db.getById('lab_bookings.json', req.params.id);
  if (!request || request.category !== 'HPC') return res.status(404).json({ message: 'High Performance Lab request not found.' });
  if (String(request.status).toLowerCase() !== 'pending') {
    return res.status(409).json({ message: 'This request has already been reviewed.' });
  }
  if (decision === 'rejected') {
    const result = await db.mutate('lab_bookings.json', (bookings) => {
      const current = bookings.find((booking) => booking.id === request.id);
      if (!current || String(current.status).toLowerCase() !== 'pending') {
        return { changed: false, value: { error: 'This request has already been reviewed.' } };
      }
      Object.assign(current, { status: 'rejected', reviewedBy: req.user.id, reviewedAt: new Date().toISOString() });
      return { changed: true, value: { request: current } };
    });
    if (result.error) return res.status(409).json({ message: result.error });
    await pushNotification({
      userId: result.request.userId,
      studentId: result.request.studentId,
      type: 'hpc_rejected',
      title: 'HPC lab request rejected',
      message: `Your request for ${result.request.labName || 'HPC lab'} on ${result.request.date} (${result.request.startTime}–${result.request.endTime}) was rejected.`,
      meta: { requestId: result.request.id, labId: result.request.labId },
    });
    await sendActorEmailAlert({
      userId: result.request.userId,
      studentId: result.request.studentId,
      subject: 'CampusSpace: HPC lab request rejected',
      text: `Your request for ${result.request.labName || 'HPC lab'} on ${result.request.date} (${result.request.startTime}–${result.request.endTime}) was rejected.`,
    });
    return res.json({ request: result.request });
  }
  const timeValidation = validateComputerLabTime(request);
  if (timeValidation.error) return res.status(409).json({ message: 'The requested time has passed and cannot be approved.' });
  const [lab, maintenance] = await Promise.all([
    db.getById('laboratories.json', request.labId),
    db.read('maintenance.json'),
  ]);
  if (!lab || !activeComputerLab(lab)) return res.status(409).json({ message: 'This laboratory is no longer active.' });
  if (isLabUnderMaintenance(lab.id, request, maintenance)) {
    return res.status(409).json({ message: 'This laboratory is under maintenance during the requested time.' });
  }
  const computers = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
  const specifiedComputer = computerId ? computers.find((item) => item.id === computerId && item.active !== false) : null;
  if (computerId && !specifiedComputer) return res.status(400).json({ message: 'Choose an active computer in this laboratory.' });
  if (specifiedComputer && isComputerUnderMaintenance(specifiedComputer.id, lab.id, request, maintenance)) {
    return res.status(409).json({ message: 'That computer is under maintenance during the requested time.' });
  }
  const result = await db.mutate('lab_bookings.json', (bookings) => {
    const current = bookings.find((booking) => booking.id === request.id);
    if (!current || String(current.status).toLowerCase() !== 'pending') {
      return { changed: false, value: { error: 'This request has already been reviewed.' } };
    }
    const availableComputer = (specifiedComputer ? [specifiedComputer] : computers.filter((item) => item.active !== false))
      .find((computer) =>
        !isComputerUnderMaintenance(computer.id, lab.id, request, maintenance) &&
        !bookings.some((booking) =>
          booking.id !== current.id &&
          isComputerLabBooking(booking) &&
          reservationConflicts(booking, { ...current, computerId: computer.id })
        )
      );
    if (!availableComputer) {
      return { changed: false, value: { error: 'No computer is available for this request time due to reservations or maintenance.', conflict: true } };
    }
    Object.assign(current, {
      status: 'approved',
      computerId: availableComputer.id,
      computerName: availableComputer.name || availableComputer.label || 'Computer',
      reviewedBy: req.user.id,
      reviewedAt: new Date().toISOString(),
    });
    return { changed: true, value: { request: current } };
  });
  if (result.error) return res.status(409).json({ message: result.error });
  await pushNotification({
    userId: result.request.userId,
    studentId: result.request.studentId,
    type: 'hpc_approved',
    title: 'HPC lab request approved',
    message: `Approved for ${result.request.labName || 'HPC lab'} (${result.request.computerName}) on ${result.request.date} (${result.request.startTime}–${result.request.endTime}).`,
    meta: { requestId: result.request.id, labId: result.request.labId },
  });
  await sendActorEmailAlert({
    userId: result.request.userId,
    studentId: result.request.studentId,
    subject: 'CampusSpace: HPC lab request approved',
    text: `Your request for ${result.request.labName || 'HPC lab'} (${result.request.computerName}) on ${result.request.date} (${result.request.startTime}–${result.request.endTime}) has been approved.`,
  });
  res.json({ request: result.request });
}));

app.get('/api/student/classrooms/options', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const rooms = await db.read('classrooms.json');
  const activeRooms = rooms.filter((room) => room.active !== false);
  const buildings = [...new Set(activeRooms.map((room) => String(room.building || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  const floors = [...new Set(activeRooms
    .map((room) => room.floorNumber ?? room.floor)
    .filter((floor) => floor !== undefined && floor !== null && String(floor).trim() !== '')
    .map(String))].sort((a, b) => Number(a) - Number(b));
  res.json({ buildings, floors });
}));

app.post('/api/student/classrooms/search', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const validation = validateClassroomSearch(req.body);
  if (validation.error) return res.status(400).json({ message: validation.error });
  const filters = validation.value;
  const [rooms, rawTimetable, timetableOverrides, reservations, classroomMaintenance, generalMaintenance, eventRequests, blackouts] = await Promise.all([
    db.read('classrooms.json'),
    db.read('timetable.json'),
    db.read('timetable_overrides.json'),
    db.read('classroom_reservations.json'),
    db.read('classroom_maintenance.json'),
    db.read('maintenance.json'),
    db.read('event_requests.json'),
    db.read('blackouts.json'),
  ]);
  const maintenance = [
    ...(Array.isArray(classroomMaintenance) ? classroomMaintenance : []),
    ...(Array.isArray(generalMaintenance) ? generalMaintenance.filter(m => m.type === 'classroom') : []),
  ];
  const pauseClasses = Boolean(findActiveBlackoutForDate(filters.date, blackouts, { requireClassPause: true }));
  const timetable = pauseClasses ? [] : applyTimetableOverridesForDate(rawTimetable, timetableOverrides, filters.date);
  const mergedReservations = [
    ...(Array.isArray(reservations) ? reservations : []),
    ...expandApprovedEventsToReservations(eventRequests),
  ];
  const available = findAvailableClassrooms({
    rooms,
    timetable,
    reservations: mergedReservations,
    maintenance,
    ...filters,
  });
  res.json({ classrooms: available });
}));

app.post('/api/student/classroom-reservations', authenticate, requireRole('student'), handleAsync(async (req, res) => {
  const { classroomId } = req.body || {};
  if (typeof classroomId !== 'string' || !classroomId.trim() || classroomId.length > 120) {
    return res.status(400).json({ message: 'Choose a valid classroom.' });
  }
  const validation = validateClassroomSearch({ ...req.body, minCapacity: 1 });
  if (validation.error) return res.status(400).json({ message: validation.error });
  const filters = validation.value;
  const [rooms, rawTimetable, timetableOverrides, classroomMaintenance, generalMaintenance, eventRequests, blackouts] = await Promise.all([
    db.read('classrooms.json'),
    db.read('timetable.json'),
    db.read('timetable_overrides.json'),
    db.read('classroom_maintenance.json'),
    db.read('maintenance.json'),
    db.read('event_requests.json'),
    db.read('blackouts.json'),
  ]);
  const maintenance = [
    ...(Array.isArray(classroomMaintenance) ? classroomMaintenance : []),
    ...(Array.isArray(generalMaintenance) ? generalMaintenance.filter(m => m.type === 'classroom') : []),
  ];
  const studentIdentity = await getComputerLabStudent(req.user);
  const policy = await checkStudentBookingPolicy({
    resourceKind: 'classroom',
    ...filters,
    userId: req.user.id,
    studentId: studentIdentity.studentId,
    todayKey: localDateKey(new Date()),
  });
  if (!policy.allowed) {
    return res.status(policy.status).json({ message: policy.message });
  }
  const waitlistHold = await findActiveWaitlistHoldConflict({
    resourceKind: 'classroom',
    resourceId: classroomId,
    ...filters,
    userId: req.user.id,
    studentId: studentIdentity.studentId,
  });
  if (waitlistHold) {
    return res.status(409).json({
      message: 'This classroom slot is temporarily held on a priority waitlist offer for the next student in queue.',
    });
  }
  const pauseClasses = Boolean(findActiveBlackoutForDate(filters.date, blackouts, { requireClassPause: true }));
  const timetable = pauseClasses ? [] : applyTimetableOverridesForDate(rawTimetable, timetableOverrides, filters.date);
  const available = findAvailableClassrooms({
    rooms,
    timetable,
    reservations: expandApprovedEventsToReservations(eventRequests),
    maintenance,
    ...filters,
  }).some((room) => room.id === classroomId);
  if (!available) return res.status(409).json({ message: 'This classroom is no longer available for that time.' });

  const reservationId = db.generateId();
  const reservation = {
    id: reservationId,
    classroomId,
    studentId: req.user.id,
    date: filters.date,
    startTime: filters.startTime,
    endTime: filters.endTime,
    status: 'confirmed',
    createdAt: new Date().toISOString(),
  };
  let result = null;
  const storageInfo = db.getStorageInfo();
  if (storageInfo.mode === 'supabase' && storageInfo.storageMode === 'relational') {
    const rpcRes = await db.rpc('reserve_classroom_atomic', {
      p_id: reservationId,
      p_classroom_id: classroomId,
      p_student_id: req.user.id,
      p_date: filters.date,
      p_start_time: filters.startTime,
      p_end_time: filters.endTime,
      p_payload: reservation,
    });
    if (rpcRes.ok && rpcRes.data && typeof rpcRes.data.inserted === 'boolean') {
      result = rpcRes.data.inserted ? { inserted: true, record: reservation } : { inserted: false };
    }
  }
  if (!result) {
    result = await db.addIf(
      'classroom_reservations.json',
      reservation,
      (existing) => reservationOverlaps(existing, { ...reservation, weekday: filters.weekday }),
    );
  }
  if (!result.inserted) return res.status(409).json({ message: 'Another student has reserved this classroom for an overlapping time.' });
  await markWaitlistEntriesClaimed({
    resourceKind: 'classroom',
    resourceId: classroomId,
    ...filters,
    userId: req.user.id,
    studentId: studentIdentity.studentId,
    bookingId: result.record.id,
  });
  const targetRoom = rooms.find((r) => r.id === classroomId);
  const roomLabel = targetRoom?.name || targetRoom?.roomNumber || 'Classroom';
  await Promise.all([
    pushNotification({
      userId: req.user.id,
      studentId: studentIdentity.studentId,
      type: 'classroom_booking',
      title: 'Classroom reserved',
      message: `Confirmed ${roomLabel} on ${filters.date} (${filters.startTime}–${filters.endTime}).`,
      meta: { reservationId: result.record.id, classroomId },
    }),
    pushNotification({
      targetRole: 'admin',
      type: 'classroom_booking',
      title: 'New classroom reservation',
      message: `${studentIdentity.name || req.user.email} reserved ${roomLabel} on ${filters.date} (${filters.startTime}–${filters.endTime}).`,
      meta: { reservationId: result.record.id, classroomId },
    }),
  ]);
  res.status(201).json(result.record);
}));

/** Unified Resource Search Options */
app.get('/api/student/resources/options', authenticate, handleAsync(async (req, res) => {
  const [classrooms, laboratories] = await Promise.all([
    db.read('classrooms.json'),
    db.read('laboratories.json'),
  ]);
  const buildings = new Set();
  const floors = new Set();
  const facilities = new Set();

  for (const room of classrooms) {
    if (room.building) buildings.add(room.building);
    const floor = room.floorNumber ?? room.floor;
    if (floor !== null && floor !== undefined) floors.add(String(floor));
    const facs = room.facilities || room.resources || [];
    for (const f of (Array.isArray(facs) ? facs : [facs]).filter(Boolean)) facilities.add(f);
  }

  for (const lab of laboratories) {
    if (lab.building) buildings.add(lab.building);
    const floor = lab.floor;
    if (floor !== null && floor !== undefined) floors.add(String(floor));
    const eq = lab.equipment || lab.resources || [];
    for (const e of (Array.isArray(eq) ? eq : [eq]).filter(Boolean)) facilities.add(e);
  }

  res.json({
    resourceTypes: [
      { id: 'all', label: 'All Resource Types' },
      { id: 'classroom', label: 'Classrooms' },
      { id: 'computer_lab', label: 'Computer Laboratories' },
      { id: 'computer', label: 'Individual Workstations' },
    ],
    buildings: [...buildings].sort((a, b) => a.localeCompare(b)),
    floors: [...floors].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    facilities: [...facilities].sort((a, b) => a.localeCompare(b)),
  });
}));

/** Unified Resource Search Handler */
async function handleUnifiedResourceSearch(req, res) {
  const input = req.method === 'GET' ? req.query : req.body;
  const validation = validateUnifiedSearch(input);
  if (validation.error) return res.status(400).json({ message: validation.error });

  const [classrooms, rawTimetable, timetableOverrides, classroomReservations, classroomMaintenance, generalMaintenance, laboratories, labBookings, eventRequests, blackouts] = await Promise.all([
    db.read('classrooms.json'),
    db.read('timetable.json'),
    db.read('timetable_overrides.json'),
    db.read('classroom_reservations.json'),
    db.read('classroom_maintenance.json'),
    db.read('maintenance.json'),
    db.read('laboratories.json'),
    db.read('lab_bookings.json'),
    db.read('event_requests.json'),
    db.read('blackouts.json'),
  ]);

  const pauseClasses = Boolean(findActiveBlackoutForDate(validation.value.date, blackouts, { requireClassPause: true }));
  const timetable = pauseClasses ? [] : applyTimetableOverridesForDate(rawTimetable, timetableOverrides, validation.value.date);
  const mergedClassroomReservations = [
    ...(Array.isArray(classroomReservations) ? classroomReservations : []),
    ...expandApprovedEventsToReservations(eventRequests),
  ];

  const results = searchUnifiedResources({
    criteria: validation.value,
    classrooms,
    timetable,
    classroomReservations: mergedClassroomReservations,
    classroomMaintenance,
    maintenance: generalMaintenance,
    laboratories,
    labBookings,
  });

  res.json({
    resources: results,
    total: results.length,
    criteria: validation.value,
  });
}

app.get('/api/student/resources/search', authenticate, handleAsync(handleUnifiedResourceSearch));
app.post('/api/student/resources/search', authenticate, handleAsync(handleUnifiedResourceSearch));

app.get('/api/student/free-classrooms', authenticate, requireRole('student'), async (req, res) => {
  const rooms = await db.read('classrooms.json');
  res.json(rooms.filter((room) => room.active !== false));
});

// Get list of departments (admin use – also needed for teacher form dropdown)
app.get('/api/admin/departments', authenticate, requireRole('admin'), async (req, res) => {
  const departments = await db.read('departments.json');
  res.json(departments);
});

app.post('/api/admin/departments', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
  if (!rawName || rawName.length > 120) {
    return res.status(400).json({ message: 'Enter a valid department name up to 120 characters.' });
  }
  if (rawCode.length > 20) {
    return res.status(400).json({ message: 'Department code must be up to 20 characters.' });
  }
  const derivedCode = rawCode || rawName
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .slice(0, 6)
    .toUpperCase();

  const result = await db.addIf(
    'departments.json',
    {
      name: rawName,
      code: derivedCode || rawName.slice(0, 3).toUpperCase(),
      active: true,
      createdAt: new Date().toISOString(),
    },
    (existing) =>
      existing &&
      existing.active !== false &&
      typeof existing.name === 'string' &&
      existing.name.trim().toLowerCase() === rawName.toLowerCase()
  );

  if (!result.inserted) {
    return res.status(409).json({ message: 'A department with this name already exists.' });
  }
  res.status(201).json(result.record);
}));

function parseClassroomInput(input = {}) {
  const rawName = typeof input.name === 'string' ? input.name.trim() : '';
  const rawRoomNumber = typeof input.roomNumber === 'string' ? input.roomNumber.trim() : '';
  const name = rawName || rawRoomNumber;
  const roomNumber = rawRoomNumber || rawName;
  const building = typeof input.building === 'string' ? input.building.trim() : '';
  const floorRaw = input.floor !== undefined && input.floor !== null ? String(input.floor).trim() : '';
  const capacityInput =
    input.capacity !== undefined && input.capacity !== ''
      ? input.capacity
      : input.seatingCapacity !== undefined && input.seatingCapacity !== ''
        ? input.seatingCapacity
        : 40;
  const capacity = Number(capacityInput);
  const roomType = typeof input.roomType === 'string' && input.roomType.trim() ? input.roomType.trim().slice(0, 80) : 'Classroom';
  const rawFacilities = Array.isArray(input.facilities)
    ? input.facilities
    : typeof input.facilities === 'string'
      ? input.facilities.split(',')
      : [];
  const facilities = rawFacilities.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 30);

  if (!name || name.length > 120 || roomNumber.length > 120) {
    return { error: 'Enter a valid classroom name or number up to 120 characters.' };
  }
  if (!building || building.length > 120) {
    return { error: 'Enter a valid building name up to 120 characters.' };
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10000) {
    return { error: 'Seating capacity must be a whole number from 1 to 10000.' };
  }
  if (floorRaw.length > 40) {
    return { error: 'Floor must be up to 40 characters.' };
  }

  return {
    value: {
      name,
      roomNumber,
      classroomNumber: roomNumber,
      building,
      floor: floorRaw,
      floorNumber: /^\d+$/.test(floorRaw) ? Number(floorRaw) : floorRaw,
      capacity,
      seatingCapacity: capacity,
      roomType,
      facilities,
      resources: facilities,
    },
  };
}

function hasClassroomConflict(existing, { building, roomNumber, excludeId = null }) {
  return (
    existing &&
    existing.id !== excludeId &&
    existing.active !== false &&
    String(existing.building || '').trim().toLowerCase() === building.toLowerCase() &&
    String(existing.roomNumber || existing.name || '').trim().toLowerCase() === roomNumber.toLowerCase()
  );
}

app.get('/api/admin/classrooms', authenticate, requireRole('admin'), async (req, res) => {
  const classrooms = await db.read('classrooms.json');
  res.json(classrooms);
});

app.post('/api/admin/classrooms', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const parsed = parseClassroomInput(req.body || {});
  if (parsed.error) {
    return res.status(400).json({ message: parsed.error });
  }
  const fields = parsed.value;

  const result = await db.addIf(
    'classrooms.json',
    {
      ...fields,
      availabilityStatus: 'available',
      active: true,
      createdAt: new Date().toISOString(),
    },
    (existing) => hasClassroomConflict(existing, fields)
  );

  if (!result.inserted) {
    return res.status(409).json({ message: 'This classroom already exists in that building.' });
  }
  res.status(201).json(result.record);
}));

app.put('/api/admin/classrooms/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { id } = req.params;
  const input = req.body || {};
  const outcome = await db.mutate('classrooms.json', (data) => {
    const index = data.findIndex((item) => item && item.id === id);
    if (index === -1) {
      return { changed: false, value: { status: 404, body: { message: 'Classroom not found.' } } };
    }
    const existing = data[index];
    const nextActive = typeof input.active === 'boolean' ? input.active : existing.active !== false;
    const parsed = parseClassroomInput({
      name: input.name !== undefined ? input.name : existing.name,
      roomNumber:
        input.roomNumber !== undefined
          ? input.roomNumber
          : input.name !== undefined && existing.roomNumber === existing.name
            ? input.name
            : existing.roomNumber,
      building: input.building !== undefined ? input.building : existing.building,
      floor: input.floor !== undefined ? input.floor : existing.floor,
      capacity:
        input.capacity !== undefined
          ? input.capacity
          : input.seatingCapacity !== undefined
            ? input.seatingCapacity
            : (existing.capacity ?? existing.seatingCapacity ?? 40),
      roomType: input.roomType !== undefined ? input.roomType : existing.roomType,
      facilities:
        input.facilities !== undefined
          ? input.facilities
          : (existing.facilities ?? existing.resources ?? []),
    });
    if (parsed.error) {
      return { changed: false, value: { status: 400, body: { message: parsed.error } } };
    }
    const fields = parsed.value;
    if (nextActive && data.some((item) => hasClassroomConflict(item, { ...fields, excludeId: id }))) {
      return { changed: false, value: { status: 409, body: { message: 'This classroom already exists in that building.' } } };
    }

    const updated = {
      ...existing,
      ...fields,
      active: nextActive,
      availabilityStatus: nextActive ? (existing.availabilityStatus === 'inactive' ? 'available' : existing.availabilityStatus || 'available') : 'inactive',
      deletedAt: nextActive ? null : (existing.deletedAt || new Date().toISOString()),
      updatedAt: new Date().toISOString(),
    };
    data[index] = updated;
    return { changed: true, value: { status: 200, body: updated } };
  });

  res.status(outcome.status).json(outcome.body);
}));

app.delete('/api/admin/classrooms/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { id } = req.params;
  const classroom = await db.getById('classrooms.json', id);
  if (!classroom) return res.status(404).json({ message: 'Classroom not found.' });

  const [reservations, timetable] = await Promise.all([
    db.read('classroom_reservations.json'),
    db.read('timetable.json'),
  ]);
  const today = localDateKey(new Date());
  const hasFutureReservation = Array.isArray(reservations) && reservations.some((item) =>
    item &&
    item.classroomId === id &&
    String(item.date || '') >= today &&
    !['cancelled', 'rejected'].includes(String(item.status || '').toLowerCase())
  );
  const hasActiveClass = Array.isArray(timetable) && timetable.some((item) =>
    item && item.classroomId === id && item.active !== false
  );
  if (hasFutureReservation || hasActiveClass) {
    return res.status(409).json({ message: 'Resolve active timetable entries and future reservations before deactivating this classroom.' });
  }

  await db.update('classrooms.json', id, {
    active: false,
    availabilityStatus: 'inactive',
    deletedAt: new Date().toISOString(),
  });
  res.json({ message: 'Classroom deactivated.' });
}));

function findTimetableConflict(entries, candidate, excludeId = null) {
  const start = minuteOfDay(candidate.startTime);
  const end = minuteOfDay(candidate.endTime);
  if (start === null || end === null || end <= start) return 'End time must be after start time';

  for (const e of entries) {
    if (!e || e.active === false || (excludeId && e.id === excludeId)) continue;
    if (String(e.day || '').toLowerCase() !== String(candidate.day || '').toLowerCase()) continue;
    const es = minuteOfDay(e.startTime);
    const ee = minuteOfDay(e.endTime);
    if (es === null || ee === null) continue;
    if (!(es < end && ee > start)) continue;
    const candidateTeachers = [candidate.teacherId, ...(Array.isArray(candidate.coTeacherIds) ? candidate.coTeacherIds : [])].filter(Boolean);
    if (candidateTeachers.some((tid) => entryHasTeacher(e, tid))) {
      return `Schedule conflict: teacher already has ${e.subjectName || 'a class'} on ${e.day} (${e.startTime}–${e.endTime}).`;
    }
    if (candidate.classroomId && e.classroomId === candidate.classroomId) {
      return `Schedule conflict: classroom is already occupied by ${e.subjectName || 'a class'} on ${e.day} (${e.startTime}–${e.endTime}).`;
    }
  }
  return null;
}

// Admin: Manage any teacher's timetable (full CRUD)
app.get('/api/admin/timetable', authenticate, requireRole('admin'), async (req, res) => {
  const all = await db.read('timetable.json');
  res.json(all);
});

app.post('/api/admin/timetable', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const {
    teacherId,
    subjectName,
    subjectCode,
    departmentId,
    classOrSemester,
    section,
    day,
    startTime,
    endTime,
    building,
    floor,
    classroomNumber,
    classroomId,
  } = req.body;
  if (!teacherId || !subjectName || !subjectCode || !departmentId || !day || !startTime || !endTime || !classroomId) {
    return res.status(400).json({ message: 'Missing required fields' });
  }
  if (minuteOfDay(startTime) === null || minuteOfDay(endTime) === null || minuteOfDay(endTime) <= minuteOfDay(startTime)) {
    return res.status(400).json({ message: 'End time must be after start time' });
  }
  const candidate = {
    teacherId,
    subjectName,
    subjectCode,
    departmentId,
    classOrSemester,
    section,
    day,
    startTime,
    endTime,
    building,
    floor,
    classroomNumber,
    classroomId,
    active: true,
    createdAt: new Date().toISOString(),
  };
  let conflictMsg = null;
  const result = await db.addIf('timetable.json', candidate, (existing) => {
    const conflict = findTimetableConflict([existing], candidate);
    if (conflict) {
      conflictMsg = conflict;
      return true;
    }
    return false;
  });
  if (!result.inserted) return res.status(409).json({ message: conflictMsg || 'Schedule conflict' });
  await pushNotification({
    teacherId,
    type: 'schedule_change',
    title: 'New class scheduled',
    message: `${subjectName} (${subjectCode}) added on ${day} ${startTime}–${endTime} in ${classroomNumber || building || 'assigned room'}.`,
    meta: { timetableId: result.record.id },
  });
  await sendActorEmailAlert({
    teacherId,
    subject: `CampusSpace Schedule Update: ${subjectName} (${subjectCode})`,
    text: `${subjectName} (${subjectCode}) was scheduled on ${day} ${startTime}–${endTime} in ${classroomNumber || building || 'assigned room'}.`,
  });
  res.status(201).json(result.record);
}));

app.put('/api/admin/timetable/:entryId', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { entryId } = req.params;
  const {
    teacherId,
    subjectName,
    subjectCode,
    departmentId,
    classOrSemester,
    section,
    day,
    startTime,
    endTime,
    building,
    floor,
    classroomNumber,
    classroomId,
  } = req.body;
  if (startTime && endTime && (minuteOfDay(startTime) === null || minuteOfDay(endTime) === null || minuteOfDay(endTime) <= minuteOfDay(startTime))) {
    return res.status(400).json({ message: 'End time must be after start time' });
  }

  const outcome = await db.mutate('timetable.json', (entries) => {
    const index = entries.findIndex((item) => item && item.id === entryId);
    if (index === -1) return { changed: false, value: { status: 404, body: { message: 'Entry not found' } } };
    const existing = entries[index];
    const nextCandidate = {
      teacherId: teacherId ?? existing.teacherId,
      subjectName: subjectName ?? existing.subjectName,
      subjectCode: subjectCode ?? existing.subjectCode,
      departmentId: departmentId ?? existing.departmentId,
      classOrSemester: classOrSemester ?? existing.classOrSemester,
      section: section ?? existing.section,
      day: day ?? existing.day,
      startTime: startTime ?? existing.startTime,
      endTime: endTime ?? existing.endTime,
      building: building ?? existing.building,
      floor: floor ?? existing.floor,
      classroomNumber: classroomNumber ?? existing.classroomNumber,
      classroomId: classroomId ?? existing.classroomId,
    };
    const conflict = findTimetableConflict(entries, nextCandidate, entryId);
    if (conflict) return { changed: false, value: { status: 409, body: { message: conflict } } };
    const updated = { ...existing, ...nextCandidate, updatedAt: new Date().toISOString() };
    entries[index] = updated;
    return { changed: true, value: { status: 200, body: updated } };
  });

  if (outcome.status === 200) {
    const u = outcome.body;
    await pushNotification({
      teacherId: u.teacherId,
      type: 'schedule_change',
      title: 'Timetable entry updated',
      message: `${u.subjectName || 'Class'} updated to ${u.day} ${u.startTime}–${u.endTime}.`,
      meta: { timetableId: u.id },
    });
    await sendActorEmailAlert({
      teacherId: u.teacherId,
      subject: `CampusSpace Schedule Updated: ${u.subjectName || 'Class'}`,
      text: `${u.subjectName || 'Class'} was updated to ${u.day} ${u.startTime}–${u.endTime}.`,
    });
  }
  res.status(outcome.status).json(outcome.body);
}));

app.delete('/api/admin/timetable/:entryId', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const { entryId } = req.params;
  const existing = await db.getById('timetable.json', entryId);
  if (!existing) return res.status(404).json({ message: 'Entry not found' });
  await db.update('timetable.json', entryId, { active: false, deletedAt: new Date().toISOString() });
  await pushNotification({
    teacherId: existing.teacherId,
    type: 'schedule_change',
    title: 'Class removed from timetable',
    message: `${existing.subjectName || 'Class'} (${existing.day} ${existing.startTime}–${existing.endTime}) was deactivated.`,
    meta: { timetableId: entryId },
  });
  await sendActorEmailAlert({
    teacherId: existing.teacherId,
    subject: `CampusSpace Schedule Removed: ${existing.subjectName || 'Class'}`,
    text: `${existing.subjectName || 'Class'} (${existing.day} ${existing.startTime}–${existing.endTime}) was removed from your weekly timetable.`,
  });
  res.json({ message: 'Entry deactivated' });
}));

// ---------- Admin: Resource Maintenance APIs ----------

app.get('/api/admin/maintenance', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const [maintenanceRecords, laboratories, classrooms] = await Promise.all([
    db.read('maintenance.json'),
    db.read('laboratories.json'),
    db.read('classrooms.json'),
  ]);
  const labById = new Map(laboratories.map((lab) => [lab.id, lab]));
  const classroomById = new Map(classrooms.map((c) => [c.id, c]));

  const now = new Date();
  const enriched = (Array.isArray(maintenanceRecords) ? maintenanceRecords : []).map((record) => {
    let resourceName = 'Unknown resource';
    let subResourceName = null;
    if (record.type === 'lab') {
      const lab = labById.get(record.labId);
      resourceName = lab?.name || 'Laboratory';
      if (record.computerId && record.computerId !== 'all') {
        const pcs = Array.isArray(lab?.computers) ? lab.computers : [];
        const pc = pcs.find((p) => p.id === record.computerId);
        subResourceName = pc ? pc.name : record.computerId;
      } else {
        subResourceName = 'Entire laboratory';
      }
    } else if (record.type === 'classroom') {
      const classroom = classroomById.get(record.classroomId);
      resourceName = classroom ? (classroom.name || `Room ${classroom.classroomNumber || classroom.roomNumber}`) : 'Classroom';
    }
    const computedStatus = getMaintenanceStatus(record, now);
    return {
      ...record,
      resourceName,
      subResourceName,
      status: computedStatus,
    };
  }).sort((a, b) => {
    const aDate = `${a.startDate || a.date} ${a.startTime || ''}`;
    const bDate = `${b.startDate || b.date} ${b.startTime || ''}`;
    return bDate.localeCompare(aDate);
  });

  res.json({ maintenance: enriched });
}));

app.post('/api/admin/maintenance', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const validation = validateMaintenanceInput(req.body);
  if (validation.error) return res.status(400).json({ message: validation.error });
  const candidate = validation.value;

  const [laboratories, classrooms, labBookings, classroomReservations, existingMaintenance] = await Promise.all([
    db.read('laboratories.json'),
    db.read('classrooms.json'),
    db.read('lab_bookings.json'),
    db.read('classroom_reservations.json'),
    db.read('maintenance.json'),
  ]);

  let resourceName = '';
  if (candidate.type === 'lab') {
    const lab = laboratories.find((l) => l.id === candidate.labId && activeComputerLab(l));
    if (!lab) return res.status(404).json({ message: 'Computer laboratory not found.' });
    if (candidate.computerId) {
      const pcs = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
      const pc = pcs.find((p) => p.id === candidate.computerId && p.active !== false);
      if (!pc) return res.status(404).json({ message: 'Computer not found in this laboratory.' });
      resourceName = `${lab.name} · ${pc.name}`;
    } else {
      resourceName = `${lab.name} (Entire lab)`;
    }

    const conflictBooking = labBookings.find((booking) =>
      isComputerLabBooking(booking) &&
      maintenanceConflictsWithReservation(candidate, booking)
    );
    if (conflictBooking) {
      return res.status(409).json({
        message: `Cannot schedule maintenance: existing confirmed booking for ${conflictBooking.studentName || 'student'} (${conflictBooking.date} ${conflictBooking.startTime}–${conflictBooking.endTime}) conflicts with this window.`,
        conflict: conflictBooking,
      });
    }
  } else {
    const classroom = classrooms.find((c) => c.id === candidate.classroomId && c.active !== false);
    if (!classroom) return res.status(404).json({ message: 'Classroom not found.' });
    resourceName = classroom.name || `Room ${classroom.classroomNumber || classroom.roomNumber}`;

    const conflictReservation = classroomReservations.find((resItem) =>
      maintenanceConflictsWithReservation(candidate, resItem)
    );
    if (conflictReservation) {
      return res.status(409).json({
        message: `Cannot schedule maintenance: classroom has a confirmed reservation on ${conflictReservation.date} (${conflictReservation.startTime}–${conflictReservation.endTime}).`,
        conflict: conflictReservation,
      });
    }
  }

  if (maintenanceOverlapsWithExisting(candidate, existingMaintenance)) {
    return res.status(409).json({ message: 'An overlapping maintenance record already exists for this resource.' });
  }

  const record = {
    ...candidate,
    resourceName,
    status: 'scheduled',
    active: true,
    createdBy: req.user.id,
    createdAt: new Date().toISOString(),
  };

  const created = await db.add('maintenance.json', record);
  await recordAuditLog({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorRole: req.user.role,
    action: 'maintenance.created',
    targetType: candidate.type,
    targetId: created.id,
    summary: `Scheduled ${candidate.type} maintenance for ${resourceName} (${candidate.date} ${candidate.startTime}–${candidate.endTime})`,
  });
  publishCampusEvent('floor-status', { reason: 'maintenance_created' });
  res.status(201).json({ maintenance: created });
}));

app.put('/api/admin/maintenance/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const existing = await db.getById('maintenance.json', req.params.id);
  if (!existing) return res.status(404).json({ message: 'Maintenance record not found.' });
  const currentStatus = getMaintenanceStatus(existing, new Date());
  if (currentStatus === 'cancelled' || currentStatus === 'completed') {
    return res.status(409).json({ message: `Cannot modify a ${currentStatus} maintenance record.` });
  }

  const validation = validateMaintenanceInput({ ...existing, ...req.body });
  if (validation.error) return res.status(400).json({ message: validation.error });
  const candidate = validation.value;

  const [laboratories, classrooms, labBookings, classroomReservations, allMaintenance] = await Promise.all([
    db.read('laboratories.json'),
    db.read('classrooms.json'),
    db.read('lab_bookings.json'),
    db.read('classroom_reservations.json'),
    db.read('maintenance.json'),
  ]);

  if (candidate.type === 'lab') {
    const lab = laboratories.find((l) => l.id === candidate.labId && activeComputerLab(l));
    if (!lab) return res.status(404).json({ message: 'Computer laboratory not found.' });
    if (candidate.computerId) {
      const pcs = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
      const pc = pcs.find((p) => p.id === candidate.computerId && p.active !== false);
      if (!pc) return res.status(404).json({ message: 'Computer not found in this laboratory.' });
    }
    const conflictBooking = labBookings.find((booking) =>
      isComputerLabBooking(booking) &&
      maintenanceConflictsWithReservation(candidate, booking)
    );
    if (conflictBooking) {
      return res.status(409).json({
        message: `Cannot update maintenance: conflicting confirmed booking exists on ${conflictBooking.date} (${conflictBooking.startTime}–${conflictBooking.endTime}).`,
      });
    }
  } else {
    const classroom = classrooms.find((c) => c.id === candidate.classroomId && c.active !== false);
    if (!classroom) return res.status(404).json({ message: 'Classroom not found.' });
    const conflictReservation = classroomReservations.find((resItem) =>
      maintenanceConflictsWithReservation(candidate, resItem)
    );
    if (conflictReservation) {
      return res.status(409).json({
        message: `Cannot update maintenance: classroom has a confirmed reservation on ${conflictReservation.date} (${conflictReservation.startTime}–${conflictReservation.endTime}).`,
      });
    }
  }

  if (maintenanceOverlapsWithExisting(candidate, allMaintenance, existing.id)) {
    return res.status(409).json({ message: 'An overlapping maintenance record already exists for this resource.' });
  }

  const updated = await db.update('maintenance.json', existing.id, {
    ...candidate,
    updatedAt: new Date().toISOString(),
    updatedBy: req.user.id,
  });

  res.json({ maintenance: updated });
}));

app.delete('/api/admin/maintenance/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const existing = await db.getById('maintenance.json', req.params.id);
  if (!existing) return res.status(404).json({ message: 'Maintenance record not found.' });
  if (existing.status === 'cancelled' || existing.active === false) {
    return res.status(409).json({ message: 'Maintenance record is already cancelled.' });
  }

  const updated = await db.update('maintenance.json', existing.id, {
    status: 'cancelled',
    active: false,
    cancelledAt: new Date().toISOString(),
    cancelledBy: req.user.id,
  });

  res.json({ message: 'Maintenance record cancelled.', maintenance: updated });
}));

app.post('/api/admin/maintenance/:id/cancel', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
  const existing = await db.getById('maintenance.json', req.params.id);
  if (!existing) return res.status(404).json({ message: 'Maintenance record not found.' });
  if (existing.status === 'cancelled' || existing.active === false) {
    return res.status(409).json({ message: 'Maintenance record is already cancelled.' });
  }

  const updated = await db.update('maintenance.json', existing.id, {
    status: 'cancelled',
    active: false,
    cancelledAt: new Date().toISOString(),
    cancelledBy: req.user.id,
  });

  res.json({ message: 'Maintenance record cancelled.', maintenance: updated });
}));



app.use('/api', createExtendedRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  findTimetableConflict,
  optionalResolveUser,
}));

app.use('/api', createOpsRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  findTimetableConflict,
  resolveActor,
}));

app.use('/api', createUpgradeRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  optionalResolveUser,
  getComputerLabStudent,
  publicApiLimiter,
  feedbackRateLimiter,
}));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Endpoint not found', path: req.originalUrl });
});

app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, '..', 'frontend', '404.html'));
});

export { app };
export default app;

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMainModule) {
  const noShowTimer = setInterval(() => {
    releaseExpiredNoShows().catch(() => {});
  }, 60_000);
  if (typeof noShowTimer.unref === 'function') noShowTimer.unref();
  const server = app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`❌ Port ${PORT} is already in use. Please set PORT=<port> or stop the conflicting process.`);
    } else {
      console.error(`❌ Server startup error:`, err);
    }
    process.exit(1);
  });
}
