// backend/services/emailPasswordAuth.js

import bcrypt from 'bcryptjs';
import db from '../db.js';

const EMAIL_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

export function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function isValidEmail(email) {
  const clean = normalizeEmail(email);
  return clean.length > 0 && clean.length <= 254 && EMAIL_REGEX.test(clean);
}

export const FACULTY_ALLOWED_DOMAINS = Object.freeze(['mitsgwalior.in', 'mitgwalior.in']);
export const STUDENT_ALLOWED_DOMAINS = Object.freeze(['mitsgwl.ac.in']);

export function getEmailDomain(email) {
  const clean = normalizeEmail(email);
  const atIdx = clean.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === clean.length - 1) return '';
  return clean.slice(atIdx + 1);
}

export function isAllowedFacultyEmail(email) {
  return isValidEmail(email) && FACULTY_ALLOWED_DOMAINS.includes(getEmailDomain(email));
}

export function isAllowedStudentEmail(email) {
  return isValidEmail(email) && STUDENT_ALLOWED_DOMAINS.includes(getEmailDomain(email));
}

export function isAllowedEmailForRole(email, role) {
  if (!isValidEmail(email)) return false;
  if (role === 'admin') return true;
  if (role === 'teacher') return isAllowedFacultyEmail(email);
  if (role === 'student') return isAllowedStudentEmail(email);
  return false;
}

export function validateLoginEmailPolicy({ cleanEmail, user, portal } = {}) {
  if (!isValidEmail(cleanEmail)) {
    return { status: 400, message: 'Enter a valid email address.' };
  }

  let cleanPortal = null;
  if (portal !== undefined && portal !== null && portal !== '') {
    const normalizedPortal = String(portal).trim().toLowerCase();
    if (normalizedPortal !== 'admin' && normalizedPortal !== 'student') {
      return { status: 400, message: 'Invalid login portal.' };
    }
    cleanPortal = normalizedPortal;
  }

  if (user && user.role === 'admin') {
    if (cleanPortal === 'student') {
      return { status: 403, message: 'Only @mitsgwl.ac.in email addresses are accepted for student login.' };
    }
    return { ok: true };
  }

  if (cleanPortal === 'student') {
    if (!isAllowedStudentEmail(cleanEmail) || (user && user.role !== 'student')) {
      return { status: 403, message: 'Only @mitsgwl.ac.in email addresses are accepted for student login.' };
    }
    return { ok: true };
  }

  if (cleanPortal === 'admin') {
    if (!isAllowedFacultyEmail(cleanEmail) || (user && user.role !== 'teacher')) {
      return {
        status: 403,
        message: 'Only @mitsgwalior.in or @mitgwalior.in email addresses are accepted for faculty login.',
      };
    }
    return { ok: true };
  }

  if (user) {
    if (user.role === 'teacher' && !isAllowedFacultyEmail(cleanEmail)) {
      return {
        status: 403,
        message: 'Only @mitsgwalior.in or @mitgwalior.in email addresses are accepted for faculty login.',
      };
    }
    if (user.role === 'student' && !isAllowedStudentEmail(cleanEmail)) {
      return { status: 403, message: 'Only @mitsgwl.ac.in email addresses are accepted for student login.' };
    }
    if (user.role !== 'teacher' && user.role !== 'student') {
      return {
        status: 403,
        message: 'Only @mitsgwalior.in / @mitgwalior.in (faculty) and @mitsgwl.ac.in (student) email addresses are accepted.',
      };
    }
    return { ok: true };
  }

  if (!isAllowedFacultyEmail(cleanEmail) && !isAllowedStudentEmail(cleanEmail)) {
    return {
      status: 403,
      message: 'Only @mitsgwalior.in / @mitgwalior.in (faculty) and @mitsgwl.ac.in (student) email addresses are accepted.',
    };
  }

  return { ok: true };
}

function deriveStudentName(email) {
  const localPart = normalizeEmail(email).split('@')[0] || '';
  const words = localPart
    .replace(/[._-]+/g, ' ')
    .replace(/\d+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  if (!words.length) return 'Campus Student';
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function makeStudentCode(id) {
  return `STU-${String(id).slice(0, 8).toUpperCase()}`;
}

export function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return 'Password must be between 8 and 128 characters.';
  }
  return null;
}

export async function registerStudentAccount(
  { email, password, fullName, department, program, semester, section, phone } = {}
) {
  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) {
    return { status: 400, body: { message: 'Enter a valid email address.' } };
  }

  if (!isAllowedStudentEmail(cleanEmail)) {
    return {
      status: 403,
      body: { message: 'Only @mitsgwl.ac.in email addresses are accepted for student registration.' },
    };
  }

  const passwordError = validatePasswordStrength(password);
  if (passwordError) {
    return { status: 400, body: { message: passwordError } };
  }

  const cleanFullName = typeof fullName === 'string' ? fullName.trim() : '';
  if (cleanFullName.length > 120) {
    return { status: 400, body: { message: 'Full name must be 120 characters or fewer.' } };
  }

  const cleanDepartment = typeof department === 'string' ? department.trim().slice(0, 80) : '';
  const cleanProgram = typeof program === 'string' ? program.trim().slice(0, 100) : '';
  const cleanSemester = typeof semester === 'string' ? semester.trim().slice(0, 40) : '';
  const cleanSection = typeof section === 'string' ? section.trim().slice(0, 20) : '';
  const cleanPhone = typeof phone === 'string' ? phone.trim().slice(0, 30) : '';

  const [existingUsers, existingStudents] = await Promise.all([
    db.read('users.json'),
    db.read('students.json'),
  ]);
  if (!Array.isArray(existingUsers) || !Array.isArray(existingStudents)) {
    return { status: 500, body: { message: 'User database unavailable' } };
  }

  const existingUser = existingUsers.find(
    (u) => u && typeof u.email === 'string' && u.email.toLowerCase() === cleanEmail
  );
  if (existingUser) {
    if (existingUser.active === false) {
      return { status: 403, body: { message: 'Account is deactivated' } };
    }
    return {
      status: 409,
      body: { message: 'An account with this email already exists. Please sign in with your password.' },
    };
  }

  const existingStudent = existingStudents.find(
    (s) => s && typeof s.email === 'string' && s.email.toLowerCase() === cleanEmail
  );
  if (existingStudent && existingStudent.active === false) {
    return { status: 403, body: { message: 'Account is deactivated' } };
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const nowIso = new Date().toISOString();
  const candidateUserId = db.generateId();
  const targetStudentId = existingStudent?.id || db.generateId();

  const userOutcome = await db.mutate('users.json', (users) => {
    const duplicate = users.find(
      (u) => u && typeof u.email === 'string' && u.email.toLowerCase() === cleanEmail
    );
    if (duplicate) {
      return { changed: false, value: { conflict: true, deactivated: duplicate.active === false } };
    }
    const newUser = {
      id: candidateUserId,
      email: cleanEmail,
      passwordHash,
      role: 'student',
      studentId: targetStudentId,
      authMethod: 'password',
      active: true,
      tokenVersion: 0,
      createdAt: nowIso,
    };
    users.push(newUser);
    return { changed: true, value: { conflict: false, user: newUser } };
  });

  if (userOutcome.conflict) {
    return userOutcome.deactivated
      ? { status: 403, body: { message: 'Account is deactivated' } }
      : {
          status: 409,
          body: { message: 'An account with this email already exists. Please sign in with your password.' },
        };
  }

  await db.mutate('students.json', (students) => {
    const linked = students.find(
      (s) =>
        s &&
        (s.id === targetStudentId ||
          s.userId === userOutcome.user.id ||
          (typeof s.email === 'string' && s.email.toLowerCase() === cleanEmail))
    );
    if (linked) {
      linked.userId = userOutcome.user.id;
      if (cleanFullName && !linked.fullName) linked.fullName = cleanFullName;
      if (cleanDepartment && !linked.department) linked.department = cleanDepartment;
      if (cleanProgram && !linked.program) linked.program = cleanProgram;
      if (cleanSemester && !linked.semester) linked.semester = cleanSemester;
      if (cleanSection && !linked.section) linked.section = cleanSection;
      if (cleanPhone && !linked.phone) linked.phone = cleanPhone;
      linked.updatedAt = nowIso;
      return { changed: true, value: linked };
    }
    const newStudent = {
      id: targetStudentId,
      userId: userOutcome.user.id,
      email: cleanEmail,
      fullName: cleanFullName || deriveStudentName(cleanEmail),
      studentId: makeStudentCode(targetStudentId),
      program: cleanProgram || 'Campus Student',
      semester: cleanSemester,
      department: cleanDepartment,
      section: cleanSection,
      phone: cleanPhone,
      active: true,
      createdAt: nowIso,
    };
    students.push(newStudent);
    return { changed: true, value: newStudent };
  });

  return {
    status: 201,
    user: userOutcome.user,
    created: true,
  };
}
