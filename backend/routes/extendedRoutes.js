import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../db.js';
import { campusHhMm, getCampusNowParts } from '../utils/campusTime.js';
import {
  isValidDateKey,
  minuteOfDay,
} from '../services/classroomAvailability.js';
import {
  getMaintenanceStatus,
  maintenanceOverlapsWithExisting,
} from '../services/labMaintenance.js';
import { getSmtpConfig } from '../services/emailOtpAuth.js';
import {
  deleteNotificationForActor,
  findActiveBlackoutForDate,
  getCampusSettings,
  listNotificationsForActor,
  markAllNotificationsRead,
  pushNotification,
  saveCampusSettings,
  sendActorEmailAlert,
  setNotificationRead,
} from '../services/policyAndNotifications.js';
import { publishCampusEvent } from '../services/eventBus.js';
import { recordAuditLog } from '../services/auditService.js';
import { computeFloorStatusSnapshot } from '../services/floorStatusService.js';
import { getEnvVar } from '../runtimeEnv.js';
import {
  createRoomQrToken,
  expandApprovedEventsToReservations,
  noShowDeadlineMs,
  notifyWaitlistForFreedSlot,
  resolveActor,
} from '../services/smartCampusOps.js';
import { applyTimetableOverridesForDate } from '../services/timetableOverrides.js';

const VALID_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCsvTable(csvText, mapRow, label = 'CSV') {
  const rawLines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length < 2) {
    return { error: `${label} must include a header row and at least one data row.` };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().replace(/[\s_-]+/g, ''));
  const rows = rawLines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = values[idx] !== undefined ? values[idx] : '';
    });
    return mapRow(obj);
  });
  return { rows };
}

function splitListField(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value || '')
    .split(/[;|]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export function parseTimetableCsv(csvText) {
  return parseCsvTable(csvText, (obj) => ({
    teacher: obj.teacheremail || obj.teacher || obj.faculty || '',
    subjectName: obj.subjectname || obj.subject || '',
    subjectCode: obj.subjectcode || obj.code || '',
    department: obj.department || obj.dept || '',
    classOrSemester: obj.classorsemester || obj.class || obj.semester || '',
    section: obj.section || 'A',
    day: obj.day || obj.weekday || '',
    startTime: obj.starttime || obj.start || '',
    endTime: obj.endtime || obj.end || '',
    building: obj.building || '',
    floor: obj.floor || '',
    roomNumber: obj.roomnumber || obj.classroomnumber || obj.classroom || obj.room || '',
  }), 'Timetable CSV');
}

export function parseTeachersCsv(csvText) {
  return parseCsvTable(csvText, (obj) => ({
    fullName: obj.fullname || obj.name || obj.teachername || '',
    email: obj.email || obj.teacheremail || '',
    department: obj.department || obj.dept || '',
    employeeId: obj.employeeid || obj.empid || obj.staffid || '',
    designation: obj.designation || obj.title || 'Faculty',
    phone: obj.phone || obj.contact || obj.mobile || '',
    subjectsTaught: obj.subjectstaught || obj.subjects || obj.subject || '',
    officeLocation: obj.officelocation || obj.office || obj.cabin || '',
    password: obj.password || '',
  }), 'Teachers CSV');
}

export function parseStudentsCsv(csvText) {
  return parseCsvTable(csvText, (obj) => ({
    fullName: obj.fullname || obj.name || obj.studentname || '',
    email: obj.email || obj.studentemail || '',
    studentId: obj.studentid || obj.rollnumber || obj.enrollmentno || obj.rollno || '',
    department: obj.department || obj.dept || '',
    program: obj.program || obj.course || '',
    semester: obj.semester || obj.sem || obj.year || '',
    section: obj.section || '',
    phone: obj.phone || obj.contact || obj.mobile || '',
    password: obj.password || '',
  }), 'Students CSV');
}

function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && aEnd > bStart;
}

function normalizeFloorKey(rawFloor) {
  if (rawFloor === undefined || rawFloor === null) return '0';
  const clean = String(rawFloor).trim();
  return clean === '' ? '0' : clean;
}

function formatFloorLabel(floorKey) {
  const num = Number(floorKey);
  if (!Number.isNaN(num)) {
    if (num === 0) return 'Ground Floor';
    if (num === 1) return '1st Floor';
    if (num === 2) return '2nd Floor';
    if (num === 3) return '3rd Floor';
    return `${num}th Floor`;
  }
  return floorKey;
}

function normalizeDay(dayValue) {
  const clean = String(dayValue || '').trim().toLowerCase();
  return VALID_DAYS.find((d) => d.toLowerCase() === clean) || null;
}

function currentHhMm(now = new Date()) {
  return campusHhMm(now);
}

export function createExtendedRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  findTimetableConflict,
  optionalResolveUser = null,
}) {
  const router = express.Router();

  function mountNotificationRoutes(basePath, role) {
    router.get(basePath, authenticate, requireRole(role), handleAsync(async (req, res) => {
      const actor = await resolveActor(req);
      const notifications = await listNotificationsForActor(actor);
      res.json({
        notifications,
        unreadCount: notifications.filter((item) => !item.read).length,
      });
    }));

    router.patch(`${basePath}/read-all`, authenticate, requireRole(role), handleAsync(async (req, res) => {
      const actor = await resolveActor(req);
      const updatedCount = await markAllNotificationsRead(actor);
      res.json({ updatedCount });
    }));

    router.patch(`${basePath}/:id`, authenticate, requireRole(role), handleAsync(async (req, res) => {
      const actor = await resolveActor(req);
      const nextRead = req.body?.read !== undefined ? Boolean(req.body.read) : true;
      const updated = await setNotificationRead(req.params.id, actor, nextRead);
      if (!updated) return res.status(404).json({ message: 'Notification not found.' });
      res.json(updated);
    }));

    router.delete(`${basePath}/:id`, authenticate, requireRole(role), handleAsync(async (req, res) => {
      const actor = await resolveActor(req);
      const removed = await deleteNotificationForActor(req.params.id, actor);
      if (!removed) return res.status(404).json({ message: 'Notification not found.' });
      res.json({ message: 'Notification removed.' });
    }));
  }

  mountNotificationRoutes('/admin/notifications', 'admin');
  mountNotificationRoutes('/teacher/notifications', 'teacher');
  mountNotificationRoutes('/student/notifications', 'student');

  // ---------- Admin: Student Management ----------
  router.get('/admin/students', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const [students, users] = await Promise.all([
      db.read('students.json'),
      db.read('users.json'),
    ]);
    const userByStudentId = new Map((Array.isArray(users) ? users : []).filter((u) => u.studentId).map((u) => [u.studentId, u]));
    const list = (Array.isArray(students) ? students : []).map((s) => {
      const linked = userByStudentId.get(s.id);
      return {
        ...s,
        active: s.active !== false && linked?.active !== false,
      };
    });
    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    if (!hasPagination) {
      return res.json(list);
    }
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
    const dept = typeof req.query.department === 'string' ? req.query.department.trim().toLowerCase() : '';
    const sem = typeof req.query.semester === 'string' ? req.query.semester.trim().toLowerCase() : '';
    const filtered = list.filter((s) => {
      const isActive = s.active !== false;
      if (status === 'active' && !isActive) return false;
      if (status === 'inactive' && isActive) return false;
      if (dept && String(s.department || '').trim().toLowerCase() !== dept) return false;
      if (sem && String(s.semester || '').trim().toLowerCase() !== sem) return false;
      if (search) {
        const hay = [s.fullName, s.email, s.studentId, s.department, s.program, s.semester].join(' ').toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.max(1, Math.min(totalPages, Number(req.query.page) || 1));
    const start = (page - 1) * limit;
    return res.json({
      items: filtered.slice(start, start + limit),
      total,
      page,
      limit,
      totalPages,
    });
  }));

  router.post('/admin/students', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const input = req.body || {};
    const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const studentCodeInput = typeof input.studentId === 'string' ? input.studentId.trim() : '';
    const department = typeof input.department === 'string' ? input.department.trim() : '';
    const program = typeof input.program === 'string' ? input.program.trim() : '';
    const semester = typeof input.semester === 'string' ? input.semester.trim() : '';
    const section = typeof input.section === 'string' ? input.section.trim() : '';
    const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
    const password = typeof input.password === 'string' && input.password ? input.password : 'Student@123';

    if (!fullName || fullName.length > 120) {
      return res.status(400).json({ message: 'Enter student full name up to 120 characters.' });
    }
    if (!EMAIL_REGEX.test(email) || email.length > 254) {
      return res.status(400).json({ message: 'Enter a valid student email address.' });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ message: 'Initial password must be 6 to 128 characters.' });
    }

    const users = await db.read('users.json');
    if (users.some((u) => u && typeof u.email === 'string' && u.email.toLowerCase() === email)) {
      return res.status(409).json({ message: 'Email already in use.' });
    }

    const studentRecord = await db.add('students.json', {
      fullName,
      email,
      studentId: studentCodeInput || `STU-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      department,
      program,
      semester,
      section,
      phone,
      active: true,
      createdAt: new Date().toISOString(),
    });

    const passwordHash = await bcrypt.hash(password, 12);
    const createdUser = await db.add('users.json', {
      email,
      passwordHash,
      role: 'student',
      studentId: studentRecord.id,
      active: true,
      createdAt: new Date().toISOString(),
    });

    await db.update('students.json', studentRecord.id, { userId: createdUser.id });
    res.status(201).json({
      student: { ...studentRecord, userId: createdUser.id },
      userId: createdUser.id,
    });
  }));

  router.put('/admin/students/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const existing = await db.getById('students.json', req.params.id);
    if (!existing) return res.status(404).json({ message: 'Student not found.' });

    const input = req.body || {};
    const fullName = input.fullName !== undefined ? String(input.fullName || '').trim() : existing.fullName;
    const email = input.email !== undefined ? String(input.email || '').trim().toLowerCase() : String(existing.email || '').trim().toLowerCase();
    const studentCode = input.studentId !== undefined ? String(input.studentId || '').trim() : existing.studentId;
    const department = input.department !== undefined ? String(input.department || '').trim() : (existing.department || '');
    const program = input.program !== undefined ? String(input.program || '').trim() : (existing.program || '');
    const semester = input.semester !== undefined ? String(input.semester || '').trim() : (existing.semester || '');
    const section = input.section !== undefined ? String(input.section || '').trim() : (existing.section || '');
    const phone = input.phone !== undefined ? String(input.phone || '').trim() : (existing.phone || '');
    const nextActive = input.active !== undefined ? Boolean(input.active) : (existing.active !== false);

    if (!fullName || fullName.length > 120) {
      return res.status(400).json({ message: 'Enter student full name up to 120 characters.' });
    }
    if (email ? (!EMAIL_REGEX.test(email) || email.length > 254) : Boolean(existing.email)) {
      return res.status(400).json({ message: 'Enter a valid student email address.' });
    }

    const users = await db.read('users.json');
    const linkedUser = (users || []).find((u) => u && (u.studentId === existing.id || u.id === existing.userId));
    const emailConflict = email
      ? (users || []).find((u) =>
          u && typeof u.email === 'string' && u.email.toLowerCase() === email && u.id !== linkedUser?.id
        )
      : null;
    if (emailConflict) {
      return res.status(409).json({ message: 'Email is already registered to another account.' });
    }

    const updatedStudent = await db.update('students.json', existing.id, {
      fullName,
      email,
      studentId: studentCode || existing.studentId,
      department,
      program,
      semester,
      section,
      phone,
      active: nextActive,
      deletedAt: nextActive ? null : existing.deletedAt,
      updatedAt: new Date().toISOString(),
    });

    if (linkedUser) {
      await db.update('users.json', linkedUser.id, {
        email,
        active: nextActive,
        ...(nextActive ? {} : { tokenVersion: Number(linkedUser.tokenVersion || 0) + 1 }),
        updatedAt: new Date().toISOString(),
      });
    }

    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: nextActive ? 'student.updated' : 'student.deactivated',
      targetType: 'student',
      targetId: existing.id,
      summary: `${nextActive ? 'Updated' : 'Deactivated'} student ${updatedStudent.fullName} (${updatedStudent.email})`,
    });

    res.json({ student: updatedStudent });
  }));

  router.delete('/admin/students/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const student = await db.getById('students.json', req.params.id);
    if (!student) return res.status(404).json({ message: 'Student not found.' });
    await db.update('students.json', student.id, { active: false, deletedAt: new Date().toISOString() });
    const users = await db.read('users.json');
    const linked = users.find((u) => u && (u.studentId === student.id || u.id === student.userId));
    if (linked) {
      await db.update('users.json', linked.id, {
        active: false,
        tokenVersion: Number(linked.tokenVersion || 0) + 1,
      });
    }
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'student.deactivated',
      targetType: 'student',
      targetId: student.id,
      summary: `Deactivated student ${student.fullName || student.email}`,
    });
    res.json({ message: 'Student deactivated.' });
  }));

  // ---------- Admin: Bulk CSV Import for Students & Teachers ----------
  function parseRowsPayload(body, parser, maxRows = 500) {
    const { csvText, rows: rawRows, dryRun = true } = body || {};
    let parsedRows = Array.isArray(rawRows) ? rawRows : null;
    if (!parsedRows) {
      const parsed = parser(csvText);
      if (parsed.error) return { error: parsed.error };
      parsedRows = parsed.rows;
    }
    if (!parsedRows.length || parsedRows.length > maxRows) {
      return { error: `Provide between 1 and ${maxRows} rows to import.` };
    }
    return { parsedRows, dryRun: Boolean(dryRun) };
  }

  router.post('/admin/students/import', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const parsedInput = parseRowsPayload(req.body, parseStudentsCsv);
    if (parsedInput.error) return res.status(400).json({ message: parsedInput.error });
    const { parsedRows, dryRun } = parsedInput;

    const users = await db.read('users.json');
    const existingEmails = new Set((users || []).filter((u) => u?.email).map((u) => String(u.email).trim().toLowerCase()));
    const seenCsvEmails = new Set();
    const results = [];
    const accepted = [];

    parsedRows.forEach((raw, index) => {
      const rowNumber = index + 1;
      const fullName = String(raw.fullName || '').trim();
      const email = String(raw.email || '').trim().toLowerCase();
      const password = String(raw.password || '').trim() || 'Student@123';
      if (!fullName || fullName.length > 120) {
        results.push({ rowNumber, status: 'error', message: 'Student full name is required (max 120 chars).' });
        return;
      }
      if (!EMAIL_REGEX.test(email) || email.length > 254) {
        results.push({ rowNumber, status: 'error', message: `Invalid email "${raw.email || ''}".` });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        results.push({ rowNumber, status: 'error', message: 'Password must be 6 to 128 characters.' });
        return;
      }
      if (existingEmails.has(email) || seenCsvEmails.has(email)) {
        results.push({ rowNumber, status: 'conflict', message: `Email "${email}" is already registered or duplicated in CSV.` });
        return;
      }
      seenCsvEmails.add(email);
      const record = {
        fullName,
        email,
        studentId: String(raw.studentId || '').trim() || `STU-${Date.now().toString(36).toUpperCase()}-${rowNumber}`,
        department: String(raw.department || '').trim(),
        program: String(raw.program || '').trim(),
        semester: String(raw.semester || '').trim(),
        section: String(raw.section || '').trim(),
        phone: String(raw.phone || '').trim(),
        password,
      };
      accepted.push(record);
      results.push({ rowNumber, status: 'valid', message: `${fullName} (${email}) ready.` });
    });

    const validCount = results.filter((r) => r.status === 'valid').length;
    const conflictCount = results.filter((r) => r.status === 'conflict').length;
    const errorCount = results.filter((r) => r.status === 'error').length;

    if (dryRun || !accepted.length) {
      return res.json({ dryRun: true, totalRows: parsedRows.length, validCount, conflictCount, errorCount, importedCount: 0, results });
    }

    const nowIso = new Date().toISOString();
    let importedCount = 0;
    for (const item of accepted) {
      const studentRecord = await db.add('students.json', {
        fullName: item.fullName,
        email: item.email,
        studentId: item.studentId,
        department: item.department,
        program: item.program,
        semester: item.semester,
        section: item.section,
        phone: item.phone,
        active: true,
        createdAt: nowIso,
      });
      const passwordHash = await bcrypt.hash(item.password, 12);
      const createdUser = await db.add('users.json', {
        email: item.email,
        passwordHash,
        role: 'student',
        studentId: studentRecord.id,
        active: true,
        createdAt: nowIso,
      });
      await db.update('students.json', studentRecord.id, { userId: createdUser.id });
      importedCount += 1;
    }

    res.status(201).json({ dryRun: false, totalRows: parsedRows.length, validCount, conflictCount, errorCount, importedCount, results });
  }));

  router.post('/admin/teachers/import', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const parsedInput = parseRowsPayload(req.body, parseTeachersCsv);
    if (parsedInput.error) return res.status(400).json({ message: parsedInput.error });
    const { parsedRows, dryRun } = parsedInput;

    const [users, departments] = await Promise.all([
      db.read('users.json'),
      db.read('departments.json'),
    ]);
    const existingEmails = new Set((users || []).filter((u) => u?.email).map((u) => String(u.email).trim().toLowerCase()));
    const activeDepts = (departments || []).filter((d) => d && d.active !== false);
    const seenCsvEmails = new Set();
    const results = [];
    const accepted = [];

    parsedRows.forEach((raw, index) => {
      const rowNumber = index + 1;
      const fullName = String(raw.fullName || '').trim();
      const email = String(raw.email || '').trim().toLowerCase();
      const deptNeedle = String(raw.department || '').trim().toLowerCase();
      const matchedDept = activeDepts.find((d) =>
        String(d.name || '').trim().toLowerCase() === deptNeedle ||
        String(d.code || '').trim().toLowerCase() === deptNeedle
      );
      const departmentName = matchedDept?.name || String(raw.department || '').trim();
      const password = String(raw.password || '').trim() || 'Teacher@123';

      if (!fullName || fullName.length > 120) {
        results.push({ rowNumber, status: 'error', message: 'Teacher full name is required (max 120 chars).' });
        return;
      }
      if (!EMAIL_REGEX.test(email) || email.length > 254) {
        results.push({ rowNumber, status: 'error', message: `Invalid email "${raw.email || ''}".` });
        return;
      }
      if (!departmentName) {
        results.push({ rowNumber, status: 'error', message: 'Department is required.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        results.push({ rowNumber, status: 'error', message: 'Password must be 6 to 128 characters.' });
        return;
      }
      if (existingEmails.has(email) || seenCsvEmails.has(email)) {
        results.push({ rowNumber, status: 'conflict', message: `Email "${email}" is already registered or duplicated in CSV.` });
        return;
      }
      seenCsvEmails.add(email);
      accepted.push({
        fullName,
        email,
        departmentId: matchedDept?.id || '',
        department: departmentName,
        employeeId: String(raw.employeeId || '').trim(),
        designation: String(raw.designation || '').trim() || 'Faculty',
        phone: String(raw.phone || '').trim(),
        subjectsTaught: splitListField(raw.subjectsTaught),
        officeLocation: String(raw.officeLocation || '').trim(),
        password,
      });
      results.push({ rowNumber, status: 'valid', message: `${fullName} (${departmentName}) ready.` });
    });

    const validCount = results.filter((r) => r.status === 'valid').length;
    const conflictCount = results.filter((r) => r.status === 'conflict').length;
    const errorCount = results.filter((r) => r.status === 'error').length;

    if (dryRun || !accepted.length) {
      return res.json({ dryRun: true, totalRows: parsedRows.length, validCount, conflictCount, errorCount, importedCount: 0, results });
    }

    const nowIso = new Date().toISOString();
    let importedCount = 0;
    for (const item of accepted) {
      const teacherRecord = await db.add('teachers.json', {
        fullName: item.fullName,
        email: item.email,
        departmentId: item.departmentId,
        department: item.department,
        employeeId: item.employeeId,
        designation: item.designation,
        phone: item.phone,
        subjectsTaught: item.subjectsTaught,
        officeLocation: item.officeLocation,
        active: true,
        createdAt: nowIso,
      });
      const passwordHash = await bcrypt.hash(item.password, 12);
      await db.add('users.json', {
        email: item.email,
        passwordHash,
        role: 'teacher',
        teacherId: teacherRecord.id,
        active: true,
        createdAt: nowIso,
      });
      importedCount += 1;
    }

    res.status(201).json({ dryRun: false, totalRows: parsedRows.length, validCount, conflictCount, errorCount, importedCount, results });
  }));

  // ---------- Admin: Announcements ----------
  router.get('/admin/announcements', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const items = await db.read('announcements.json');
    res.json((Array.isArray(items) ? items : [])
      .filter((item) => item && item.active !== false)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
  }));

  router.post('/admin/announcements', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const { title, message, summary, audience = 'all', priority = 'normal' } = req.body || {};
    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    const cleanMessage = typeof (message || summary) === 'string' ? String(message || summary).trim() : '';
    if (!cleanTitle || cleanTitle.length > 140) {
      return res.status(400).json({ message: 'Enter an announcement title up to 140 characters.' });
    }
    if (!cleanMessage || cleanMessage.length > 1000) {
      return res.status(400).json({ message: 'Enter an announcement message up to 1000 characters.' });
    }
    const cleanAudience = ['all', 'students', 'teachers'].includes(audience) ? audience : 'all';
    const cleanPriority = ['normal', 'important'].includes(priority) ? priority : 'normal';

    const record = await db.add('announcements.json', {
      title: cleanTitle,
      message: cleanMessage,
      summary: cleanMessage,
      audience: cleanAudience,
      priority: cleanPriority,
      active: true,
      createdBy: req.user.id,
      createdAt: new Date().toISOString(),
    });

    const targetRole = cleanAudience === 'students' ? 'student' : cleanAudience === 'teachers' ? 'teacher' : 'all';
    await pushNotification({
      targetRole,
      type: 'announcement',
      title: cleanPriority === 'important' ? `Important: ${cleanTitle}` : cleanTitle,
      message: cleanMessage,
      meta: { announcementId: record.id, priority: cleanPriority },
    });

    res.status(201).json(record);
  }));

  router.delete('/admin/announcements/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const existing = await db.getById('announcements.json', req.params.id);
    if (!existing) return res.status(404).json({ message: 'Announcement not found.' });
    await db.update('announcements.json', existing.id, { active: false, deletedAt: new Date().toISOString() });
    res.json({ message: 'Announcement removed.' });
  }));

  // ---------- Admin: Reports & Settings ----------
  router.get('/admin/reports', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const [teachers, students, departments, classrooms, labs, timetable, roomReservations, labBookings, maintenance, appointments] = await Promise.all([
      db.read('teachers.json'),
      db.read('students.json'),
      db.read('departments.json'),
      db.read('classrooms.json'),
      db.read('laboratories.json'),
      db.read('timetable.json'),
      db.read('classroom_reservations.json'),
      db.read('lab_bookings.json'),
      db.read('maintenance.json'),
      db.read('appointments.json'),
    ]);

    const deptById = new Map((departments || []).map((d) => [d.id, d.name]));
    const activeTeachers = (teachers || []).filter((t) => t && t.active !== false);
    const activeStudents = (students || []).filter((s) => s && s.active !== false);
    const activeClassrooms = (classrooms || []).filter((c) => c && c.active !== false);
    const activeLabs = (labs || []).filter((l) => l && l.active !== false);
    const activeTimetable = (timetable || []).filter((e) => e && e.active !== false);
    const activeReservations = (roomReservations || []).filter((r) => r && r.active !== false && String(r.status || '').toLowerCase() !== 'cancelled');
    const activeLabBookings = (labBookings || []).filter((b) => b && b.active !== false && String(b.status || '').toLowerCase() !== 'cancelled');
    const activeAppointments = (appointments || []).filter((a) => a && a.active !== false && !['cancelled', 'rejected'].includes(String(a.status || '').toLowerCase()));

    const now = new Date();
    const activeMaintenanceCount = (maintenance || []).filter((m) => {
      const s = getMaintenanceStatus(m, now);
      return s === 'scheduled' || s === 'active';
    }).length;

    const teacherSummary = activeTeachers.map((teacher) => {
      const classes = activeTimetable.filter((entry) =>
        entry.teacherId === teacher.id || (Array.isArray(entry.coTeacherIds) && entry.coTeacherIds.includes(teacher.id))
      );
      let totalMinutes = 0;
      const rooms = new Set();
      classes.forEach((cls) => {
        const s = minuteOfDay(cls.startTime);
        const e = minuteOfDay(cls.endTime);
        if (s !== null && e !== null && e > s) totalMinutes += (e - s);
        if (cls.classroomNumber || cls.classroomId) rooms.add(cls.classroomNumber || cls.classroomId);
      });
      return {
        id: teacher.id,
        fullName: teacher.fullName || 'Teacher',
        department: teacher.department || deptById.get(teacher.departmentId) || 'Unassigned',
        classCount: classes.length,
        weeklyHours: Number((totalMinutes / 60).toFixed(1)),
        rooms: [...rooms],
      };
    }).sort((a, b) => b.classCount - a.classCount || a.fullName.localeCompare(b.fullName));

    const classroomUtilization = activeClassrooms.map((room) => {
      const scheduledClasses = activeTimetable.filter((entry) => entry.classroomId === room.id).length;
      const reservationCount = activeReservations.filter((resItem) => resItem.classroomId === room.id).length;
      return {
        id: room.id,
        name: room.name || room.roomNumber || 'Classroom',
        roomNumber: room.roomNumber || room.classroomNumber || room.name || '',
        building: room.building || '',
        capacity: room.capacity ?? room.seatingCapacity ?? 0,
        scheduledClasses,
        reservationCount,
        totalBookings: scheduledClasses + reservationCount,
      };
    }).sort((a, b) => b.totalBookings - a.totalBookings || a.building.localeCompare(b.building) || a.name.localeCompare(b.name));

    const labUtilization = activeLabs.map((lab) => {
      const pcs = Array.isArray(lab.computers) ? lab.computers.filter((p) => p && p.active !== false) : [];
      const labItems = activeLabBookings.filter((b) => b.labId === lab.id);
      const confirmedBookings = labItems.filter((b) => ['confirmed', 'approved'].includes(String(b.status || '').toLowerCase())).length;
      const pendingRequests = labItems.filter((b) => String(b.status || '').toLowerCase() === 'pending').length;
      return {
        id: lab.id,
        name: lab.name || 'Laboratory',
        category: lab.category || lab.type || 'LPC',
        building: lab.building || '',
        computerCount: pcs.length,
        confirmedBookings,
        pendingRequests,
        totalRequests: labItems.length,
      };
    }).sort((a, b) => (b.confirmedBookings + b.pendingRequests) - (a.confirmedBookings + a.pendingRequests));

    const buildingMap = new Map();
    const ensureBuilding = (rawBuilding) => {
      const key = String(rawBuilding || '').trim() || 'Campus';
      if (!buildingMap.has(key)) {
        buildingMap.set(key, {
          building: key,
          classrooms: 0,
          labs: 0,
          scheduledClasses: 0,
          reservations: 0,
          labBookings: 0,
          totalActivity: 0,
        });
      }
      return buildingMap.get(key);
    };

    const roomBuildingById = new Map();
    activeClassrooms.forEach((room) => {
      const bucket = ensureBuilding(room.building);
      bucket.classrooms += 1;
      roomBuildingById.set(room.id, bucket.building);
    });
    const labBuildingById = new Map();
    activeLabs.forEach((lab) => {
      const bucket = ensureBuilding(lab.building);
      bucket.labs += 1;
      labBuildingById.set(lab.id, bucket.building);
    });
    activeTimetable.forEach((entry) => {
      const bucket = ensureBuilding(entry.building || roomBuildingById.get(entry.classroomId));
      bucket.scheduledClasses += 1;
      bucket.totalActivity += 1;
    });
    activeReservations.forEach((item) => {
      const bucket = ensureBuilding(roomBuildingById.get(item.classroomId));
      bucket.reservations += 1;
      bucket.totalActivity += 1;
    });
    activeLabBookings.forEach((item) => {
      const bucket = ensureBuilding(labBuildingById.get(item.labId));
      bucket.labBookings += 1;
      bucket.totalActivity += 1;
    });
    const buildingUtilization = [...buildingMap.values()]
      .sort((a, b) => b.totalActivity - a.totalActivity || a.building.localeCompare(b.building));

    const hourlyDemand = [];
    for (let hour = 8; hour <= 19; hour += 1) {
      const bucketStart = hour * 60;
      const bucketEnd = (hour + 1) * 60;
      const overlapsHour = (item) => {
        const s = minuteOfDay(item?.startTime);
        const e = minuteOfDay(item?.endTime);
        return s !== null && e !== null && intervalsOverlap(bucketStart, bucketEnd, s, e);
      };
      const scheduledClasses = activeTimetable.filter(overlapsHour).length;
      const bookings = activeReservations.filter(overlapsHour).length +
        activeLabBookings.filter(overlapsHour).length +
        activeAppointments.filter(overlapsHour).length;
      const labelHour = hour === 12 ? 12 : hour % 12;
      const suffix = hour >= 12 ? 'PM' : 'AM';
      hourlyDemand.push({
        hour: `${String(hour).padStart(2, '0')}:00`,
        label: `${labelHour} ${suffix}`,
        scheduledClasses,
        bookings,
        total: scheduledClasses + bookings,
      });
    }

    const pendingHpcRequests = activeLabBookings.filter((b) => String(b.status || '').toLowerCase() === 'pending').length;
    const approvedHpcRequests = activeLabBookings.filter((b) => b.category === 'HPC' && String(b.status || '').toLowerCase() === 'approved').length;
    const rejectedHpcRequests = activeLabBookings.filter((b) => b.category === 'HPC' && String(b.status || '').toLowerCase() === 'rejected').length;
    const pendingAppointments = activeAppointments.filter((a) => String(a.status || '').toLowerCase() === 'pending').length;

    const heatmapHours = [];
    for (let hour = 8; hour <= 19; hour += 1) heatmapHours.push(hour);
    const attributed = [];
    activeTimetable.forEach((e) => attributed.push({ building: e.building || roomBuildingById.get(e.classroomId) || 'Campus', startTime: e.startTime, endTime: e.endTime, kind: 'class' }));
    activeReservations.forEach((r) => attributed.push({ building: roomBuildingById.get(r.classroomId) || 'Campus', startTime: r.startTime, endTime: r.endTime, kind: 'reservation' }));
    activeLabBookings.forEach((b) => attributed.push({ building: labBuildingById.get(b.labId) || 'Campus', startTime: b.startTime, endTime: b.endTime, kind: 'lab' }));
    const buildingHourlyHeatmap = [...buildingMap.values()].map((bucket) => {
      const hours = heatmapHours.map((hour) => {
        const bs = hour * 60;
        const be = (hour + 1) * 60;
        const count = attributed.filter((item) =>
          String(item.building || 'Campus').toLowerCase() === bucket.building.toLowerCase() &&
          intervalsOverlap(bs, be, minuteOfDay(item.startTime) ?? -1, minuteOfDay(item.endTime) ?? -1)
        ).length;
        return { hour: `${String(hour).padStart(2, '0')}:00`, label: hourlyDemand.find((h) => h.hour === `${String(hour).padStart(2, '0')}:00`)?.label || `${hour}:00`, count };
      });
      const peak = hours.reduce((best, cur) => (cur.count > (best?.count ?? -1) ? cur : best), null);
      return { building: bucket.building, totalActivity: bucket.totalActivity, hours, peakHour: peak ? peak.hour : null, peakCount: peak ? peak.count : 0 };
    }).sort((a, b) => b.peakCount - a.peakCount || a.building.localeCompare(b.building));
    const bottlenecks = buildingHourlyHeatmap
      .filter((row) => row.peakCount > 0)
      .map((row) => ({ building: row.building, peakHour: row.peakHour, peakCount: row.peakCount, totalActivity: row.totalActivity }))
      .sort((a, b) => b.peakCount - a.peakCount);
    const underusedClassrooms = [...classroomUtilization]
      .sort((a, b) => a.totalBookings - b.totalBookings || a.name.localeCompare(b.name))
      .slice(0, 10);

    res.json({
      generatedAt: now.toISOString(),
      totals: {
        totalBookings: activeReservations.length + activeLabBookings.length,
        classroomReservations: activeReservations.length,
        labBookings: activeLabBookings.length,
        pendingHpcRequests,
        approvedHpcRequests,
        rejectedHpcRequests,
        activeTeachers: activeTeachers.length,
        activeStudents: activeStudents.length,
        activeClassrooms: activeClassrooms.length,
        activeLabs: activeLabs.length,
        scheduledClasses: activeTimetable.length,
        activeMaintenance: activeMaintenanceCount,
        totalAppointments: activeAppointments.length,
        pendingAppointments,
      },
      bookingStatusBreakdown: [
        { label: 'Classroom Reservations', count: activeReservations.length, color: '#1769aa' },
        { label: 'LPC Bookings', count: activeLabBookings.filter((b) => String(b.category || '').toUpperCase() === 'LPC' && ['confirmed', 'approved'].includes(String(b.status || '').toLowerCase())).length, color: '#0d9488' },
        { label: 'Approved HPC', count: approvedHpcRequests, color: '#2563eb' },
        { label: 'Pending HPC', count: pendingHpcRequests, color: '#f59e0b' },
        { label: 'Office Appointments', count: activeAppointments.length, color: '#8b5cf6' },
      ],
      teacherSummary,
      classroomUtilization,
      mostUsedClassrooms: classroomUtilization.slice(0, 10),
      labUtilization,
      buildingUtilization,
      hourlyDemand,
      buildingHourlyHeatmap,
      bottlenecks,
      underusedClassrooms,
    });
  }));

  router.get('/admin/settings', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const settings = await getCampusSettings();
    const jwtSecret = getEnvVar('JWT_SECRET').trim();
    const cronSecret = getEnvVar('CRON_SECRET').trim();
    res.json({
      settings,
      diagnostics: {
        storage: db.getStorageInfo(),
        smtpConfigured: getSmtpConfig().configured,
        usingDefaultJwtSecret: !jwtSecret || jwtSecret === 'change_this_secret' || jwtSecret.includes('development_secret') || jwtSecret.length < 16,
        cronConfigured: cronSecret.length >= 16,
      },
    });
  }));

  router.put('/admin/settings', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const result = await saveCampusSettings(req.body || {});
    if (result.error) return res.status(400).json({ message: result.error });
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'settings.updated',
      targetType: 'settings',
      summary: `Updated campus settings (${result.value.campusName})`,
    });
    res.json({ settings: result.value, message: 'Settings saved.' });
  }));

  // ---------- Admin: Bulk Timetable CSV Import ----------
  router.post('/admin/timetable/import', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const { csvText, rows: rawRows, dryRun = true } = req.body || {};
    let parsedRows = Array.isArray(rawRows) ? rawRows : null;
    if (!parsedRows) {
      const csvParsed = parseTimetableCsv(csvText);
      if (csvParsed.error) return res.status(400).json({ message: csvParsed.error });
      parsedRows = csvParsed.rows;
    }
    if (!parsedRows.length || parsedRows.length > 500) {
      return res.status(400).json({ message: 'Provide between 1 and 500 timetable rows to import.' });
    }

    const [teachers, departments, classrooms, existingTimetable] = await Promise.all([
      db.read('teachers.json'),
      db.read('departments.json'),
      db.read('classrooms.json'),
      db.read('timetable.json'),
    ]);

    const activeTeachers = (teachers || []).filter((t) => t && t.active !== false);
    const activeDepts = (departments || []).filter((d) => d && d.active !== false);
    const activeRooms = (classrooms || []).filter((r) => r && r.active !== false);

    const results = [];
    const acceptedRecords = [];

    parsedRows.forEach((raw, index) => {
      const rowNumber = index + 1;
      const teacherNeedle = String(raw.teacher || raw.teacherEmail || '').trim().toLowerCase();
      const teacher = activeTeachers.find((t) =>
        String(t.email || '').trim().toLowerCase() === teacherNeedle ||
        String(t.fullName || '').trim().toLowerCase() === teacherNeedle
      );
      if (!teacher) {
        results.push({ rowNumber, status: 'error', message: `Teacher "${raw.teacher || ''}" not found.` });
        return;
      }

      const deptNeedle = String(raw.department || '').trim().toLowerCase();
      const dept = activeDepts.find((d) =>
        d.id === raw.departmentId ||
        String(d.name || '').trim().toLowerCase() === deptNeedle ||
        String(d.code || '').trim().toLowerCase() === deptNeedle
      ) || activeDepts.find((d) => d.id === teacher.departmentId);
      if (!dept) {
        results.push({ rowNumber, status: 'error', message: `Department "${raw.department || ''}" not found.` });
        return;
      }

      const buildingNeedle = String(raw.building || '').trim().toLowerCase();
      const roomNeedle = String(raw.roomNumber || '').trim().toLowerCase();
      const matchedRooms = activeRooms.filter((r) => {
        const roomMatches =
          String(r.roomNumber || '').trim().toLowerCase() === roomNeedle ||
          String(r.name || '').trim().toLowerCase() === roomNeedle;
        if (!roomMatches) return false;
        return buildingNeedle ? String(r.building || '').trim().toLowerCase() === buildingNeedle : true;
      });
      if (!matchedRooms.length) {
        results.push({ rowNumber, status: 'error', message: `Classroom "${raw.roomNumber || ''}"${raw.building ? ` in ${raw.building}` : ''} not found.` });
        return;
      }
      if (matchedRooms.length > 1) {
        results.push({ rowNumber, status: 'error', message: `Classroom "${raw.roomNumber}" matches multiple buildings; specify building.` });
        return;
      }
      const room = matchedRooms[0];

      const subjectName = String(raw.subjectName || '').trim();
      const subjectCode = String(raw.subjectCode || '').trim();
      const classOrSemester = String(raw.classOrSemester || '').trim();
      const section = String(raw.section || 'A').trim();
      const day = normalizeDay(raw.day);
      const startTime = String(raw.startTime || '').trim();
      const endTime = String(raw.endTime || '').trim();

      if (!subjectName || !subjectCode || !classOrSemester || !day) {
        results.push({ rowNumber, status: 'error', message: 'Subject name, code, class/semester, and valid weekday are required.' });
        return;
      }
      const sMin = minuteOfDay(startTime);
      const eMin = minuteOfDay(endTime);
      if (sMin === null || eMin === null || eMin <= sMin) {
        results.push({ rowNumber, status: 'error', message: 'Start and end time must be valid 24-hour HH:MM with end > start.' });
        return;
      }

      const candidate = {
        teacherId: teacher.id,
        subjectName,
        subjectCode,
        departmentId: dept.id,
        classOrSemester,
        section,
        day,
        startTime,
        endTime,
        building: room.building || String(raw.building || '').trim(),
        floor: room.floor !== undefined && room.floor !== '' ? String(room.floor) : String(raw.floor || '').trim(),
        classroomNumber: room.roomNumber || room.name || '',
        classroomId: room.id,
      };

      const conflict = findTimetableConflict([...(existingTimetable || []), ...acceptedRecords], candidate);
      if (conflict) {
        results.push({ rowNumber, status: 'conflict', message: conflict });
        return;
      }

      acceptedRecords.push(candidate);
      results.push({
        rowNumber,
        status: 'valid',
        message: `${day} ${startTime}–${endTime} · ${subjectCode} · ${teacher.fullName} · ${room.roomNumber || room.name}`,
      });
    });

    const validCount = acceptedRecords.length;
    const conflictCount = results.filter((r) => r.status === 'conflict').length;
    const errorCount = results.filter((r) => r.status === 'error').length;

    if (dryRun || validCount === 0) {
      return res.json({
        dryRun: true,
        totalRows: parsedRows.length,
        validCount,
        conflictCount,
        errorCount,
        importedCount: 0,
        results,
      });
    }

    const inserted = await db.mutate('timetable.json', (data) => {
      const committed = [];
      const nowIso = new Date().toISOString();
      for (const candidate of acceptedRecords) {
        const conflict = findTimetableConflict(data, candidate);
        if (!conflict) {
          const entry = {
            id: db.generateId(),
            ...candidate,
            active: true,
            createdAt: nowIso,
          };
          data.push(entry);
          committed.push(entry);
        }
      }
      return { changed: committed.length > 0, value: committed };
    });

    const impactedTeacherIds = [...new Set(inserted.map((item) => item.teacherId))];
    await Promise.all(impactedTeacherIds.map((teacherId) =>
      Promise.all([
        pushNotification({
          teacherId,
          type: 'schedule_change',
          title: 'Timetable updated',
          message: 'New classes were imported into your weekly teaching schedule.',
        }),
        sendActorEmailAlert({
          teacherId,
          subject: 'CampusSpace: Weekly teaching timetable updated',
          text: 'New classes were imported into your weekly teaching schedule on CampusSpace.',
        }),
      ])
    ));

    res.status(201).json({
      dryRun: false,
      totalRows: parsedRows.length,
      validCount,
      conflictCount,
      errorCount,
      importedCount: inserted.length,
      results,
    });
  }));

  // ---------- Faculty Portal APIs ----------
  async function resolveTeacherContext(req) {
    const [users, teachers, departments] = await Promise.all([
      db.read('users.json'),
      db.read('teachers.json'),
      db.read('departments.json'),
    ]);
    const account = (users || []).find((u) => u && u.id === req.user.id);
    const teacher = account?.teacherId
      ? (teachers || []).find((t) => t && t.id === account.teacherId && t.active !== false)
      : null;
    if (!teacher) return null;
    const dept = (departments || []).find((d) => d && d.id === teacher.departmentId);
    return {
      teacher,
      departmentName: teacher.department || dept?.name || 'Department not listed',
    };
  }

  router.get('/teacher/dashboard', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const context = await resolveTeacherContext(req);
    if (!context) return res.status(404).json({ message: 'Teacher profile not found.' });

    const [timetable, classrooms, subjects, availability, announcements, appointments, students, timetableOverrides] = await Promise.all([
      db.read('timetable.json'),
      db.read('classrooms.json'),
      db.read('subjects.json'),
      db.read('teacher_availability.json'),
      db.read('announcements.json'),
      db.read('appointments.json'),
      db.read('students.json'),
      db.read('timetable_overrides.json'),
    ]);
    const roomById = new Map((classrooms || []).map((r) => [r.id, r]));
    const subjectById = new Map((subjects || []).map((s) => [s.id, s.name]));
    const studentById = new Map((students || []).map((s) => [s.id, s]));
    const myClasses = (timetable || [])
      .filter((entry) => entry && (entry.teacherId === context.teacher.id || (Array.isArray(entry.coTeacherIds) && entry.coTeacherIds.includes(context.teacher.id))) && entry.active !== false)
      .map((entry) => {
        const room = roomById.get(entry.classroomId);
        return {
          ...entry,
          subjectName: entry.subjectName || subjectById.get(entry.subjectId) || '',
          classroomName: room?.name || entry.classroomNumber || '',
          building: entry.building || room?.building || '',
          floor: entry.floor ?? room?.floor ?? '',
        };
      });
    const todayName = getCampusNowParts().weekday;
    const todayClasses = myClasses
      .filter((c) => c.day === todayName)
      .sort((a, b) => String(a.startTime || '').localeCompare(String(a.startTime || '')));

    const myAvailability = (availability || [])
      .filter((slot) => slot && slot.teacherId === context.teacher.id && slot.active !== false)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));

    const myAppointments = (appointments || [])
      .filter((appt) => appt && appt.teacherId === context.teacher.id && appt.active !== false)
      .map((appt) => {
        const stu = studentById.get(appt.studentRecordId) || studentById.get(appt.studentId);
        return {
          ...appt,
          studentName: appt.studentName || stu?.fullName || 'Student',
          studentCode: appt.studentCode || stu?.studentId || '',
          studentEmail: appt.studentEmail || stu?.email || '',
          studentProgram: appt.studentProgram || stu?.program || '',
        };
      })
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));

    const visibleAnnouncements = (announcements || [])
      .filter((a) => a && a.active !== false && ['all', 'teachers'].includes(a.audience || 'all'))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    const notifications = await listNotificationsForActor({
      role: 'teacher',
      userId: req.user.id,
      teacherId: context.teacher.id,
    });

    const todayDate = localDateKey(new Date());
    const activeOverrides = (Array.isArray(timetableOverrides) ? timetableOverrides : [])
      .filter((o) => o && o.active !== false && (o.endDate || o.startDate) >= todayDate)
      .filter((o) => !o.teacherId || o.teacherId === context.teacher.id);

    res.json({
      profile: {
        ...context.teacher,
        department: context.departmentName,
      },
      timetable: myClasses,
      todayClasses,
      today: todayName,
      timetableOverrides: activeOverrides,
      availability: myAvailability,
      appointments: myAppointments,
      announcements: visibleAnnouncements,
      notifications,
      unreadCount: notifications.filter((n) => !n.read).length,
    });
  }));

  router.get('/teacher/availability', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const context = await resolveTeacherContext(req);
    if (!context) return res.status(404).json({ message: 'Teacher profile not found.' });
    const records = await db.read('teacher_availability.json');
    const items = (Array.isArray(records) ? records : [])
      .filter((slot) => slot && slot.teacherId === context.teacher.id && slot.active !== false)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    res.json({ availability: items });
  }));

  router.post('/teacher/availability', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const context = await resolveTeacherContext(req);
    if (!context) return res.status(404).json({ message: 'Teacher profile not found.' });
    const { date, startTime, endTime, location = '', note = '' } = req.body || {};
    const today = localDateKey(new Date());
    if (!isValidDateKey(date) || date < today) {
      return res.status(400).json({ message: 'Choose a valid date that is today or later.' });
    }
    const startMin = minuteOfDay(startTime);
    const endMin = minuteOfDay(endTime);
    if (startMin === null || endMin === null || endMin <= startMin) {
      return res.status(400).json({ message: 'Enter valid 24-hour times with end time after start time.' });
    }
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));

    const timetable = await db.read('timetable.json');
    const classConflict = (Array.isArray(timetable) ? timetable : []).find((entry) => {
      if (!entry || entry.active === false || entry.teacherId !== context.teacher.id) return false;
      if (String(entry.day || '').toLowerCase() !== weekday.toLowerCase()) return false;
      const es = minuteOfDay(entry.startTime);
      const ee = minuteOfDay(entry.endTime);
      return es !== null && ee !== null && startMin < ee && endMin > es;
    });
    if (classConflict) {
      return res.status(409).json({
        message: `Overlaps scheduled class ${classConflict.subjectName || ''} (${classConflict.startTime}–${classConflict.endTime}).`,
      });
    }

    const result = await db.addIf(
      'teacher_availability.json',
      {
        teacherId: context.teacher.id,
        date,
        day: weekday,
        startTime,
        endTime,
        status: 'available',
        confirmed: true,
        location: String(location || '').trim().slice(0, 120),
        note: String(note || '').trim().slice(0, 200),
        active: true,
        createdAt: new Date().toISOString(),
      },
      (existing) => {
        if (!existing || existing.active === false || existing.teacherId !== context.teacher.id) return false;
        if (existing.date !== date) return false;
        const es = minuteOfDay(existing.startTime);
        const ee = minuteOfDay(existing.endTime);
        return es !== null && ee !== null && startMin < ee && endMin > es;
      }
    );
    if (!result.inserted) {
      return res.status(409).json({ message: 'You already have an overlapping availability slot on that date.' });
    }
    res.status(201).json({ slot: result.record });
  }));

  router.delete('/teacher/availability/:id', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const context = await resolveTeacherContext(req);
    if (!context) return res.status(404).json({ message: 'Teacher profile not found.' });
    const existing = await db.getById('teacher_availability.json', req.params.id);
    if (!existing || existing.teacherId !== context.teacher.id || existing.active === false) {
      return res.status(404).json({ message: 'Availability slot not found.' });
    }
    await db.update('teacher_availability.json', existing.id, { active: false, deletedAt: new Date().toISOString() });
    res.json({ message: 'Availability slot removed.' });
  }));

  router.get('/teacher/classrooms', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const [classrooms, labs] = await Promise.all([
      db.read('classrooms.json'),
      db.read('laboratories.json'),
    ]);
    res.json({
      classrooms: (classrooms || []).filter((c) => c && c.active !== false),
      labs: (labs || []).filter((l) => l && l.active !== false),
    });
  }));

  router.get('/teacher/appointments', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const context = await resolveTeacherContext(req);
    if (!context) return res.status(404).json({ message: 'Teacher profile not found.' });
    const [appointments, students] = await Promise.all([
      db.read('appointments.json'),
      db.read('students.json'),
    ]);
    const studentById = new Map((students || []).map((s) => [s.id, s]));
    const items = (appointments || [])
      .filter((a) => a && a.teacherId === context.teacher.id && a.active !== false)
      .map((a) => {
        const stu = studentById.get(a.studentRecordId) || studentById.get(a.studentId);
        return {
          ...a,
          studentName: a.studentName || stu?.fullName || 'Student',
          studentCode: a.studentCode || stu?.studentId || '',
          studentEmail: a.studentEmail || stu?.email || '',
          studentProgram: a.studentProgram || stu?.program || '',
        };
      })
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    res.json({ appointments: items });
  }));

  router.post('/teacher/appointments/:id/decision', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const context = await resolveTeacherContext(req);
    if (!context) return res.status(404).json({ message: 'Teacher profile not found.' });
    const decision = String(req.body?.decision || '').trim().toLowerCase();
    const note = String(req.body?.note || '').trim().slice(0, 300);
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ message: 'Choose a decision of approved or rejected.' });
    }

    const timetable = await db.read('timetable.json');
    const outcome = await db.mutate('appointments.json', (records) => {
      const target = records.find((r) => r && r.id === req.params.id && r.teacherId === context.teacher.id && r.active !== false);
      if (!target) return { changed: false, value: { status: 404, body: { message: 'Appointment not found.' } } };
      if (String(target.status || '').toLowerCase() !== 'pending') {
        return { changed: false, value: { status: 409, body: { message: 'This appointment has already been reviewed.' } } };
      }
      if (decision === 'approved') {
        const tStart = minuteOfDay(target.startTime);
        const tEnd = minuteOfDay(target.endTime);
        const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${target.date}T00:00:00.000Z`));
        const classConflict = (timetable || []).find((entry) => {
          if (!entry || entry.active === false || entry.teacherId !== context.teacher.id) return false;
          if (String(entry.day || '').toLowerCase() !== weekday.toLowerCase()) return false;
          const es = minuteOfDay(entry.startTime);
          const ee = minuteOfDay(entry.endTime);
          return es !== null && ee !== null && intervalsOverlap(tStart, tEnd, es, ee);
        });
        if (classConflict) {
          return { changed: false, value: { status: 409, body: { message: `Cannot approve: overlaps scheduled class ${classConflict.subjectName || ''} (${classConflict.startTime}–${classConflict.endTime}).` } } };
        }
        const apptConflict = records.find((other) => {
          if (!other || other.id === target.id || other.active === false || other.teacherId !== context.teacher.id) return false;
          if (other.date !== target.date || String(other.status || '').toLowerCase() !== 'approved') return false;
          const os = minuteOfDay(other.startTime);
          const oe = minuteOfDay(other.endTime);
          return os !== null && oe !== null && intervalsOverlap(tStart, tEnd, os, oe);
        });
        if (apptConflict) {
          return { changed: false, value: { status: 409, body: { message: `Cannot approve: overlaps existing confirmed consultation (${apptConflict.startTime}–${apptConflict.endTime}).` } } };
        }
      }

      target.status = decision;
      target.decisionNote = note;
      target.reviewedBy = req.user.id;
      target.reviewedAt = new Date().toISOString();
      return { changed: true, value: { status: 200, body: { appointment: target } } };
    });

    if (outcome.status === 200) {
      const appt = outcome.body.appointment;
      const teacherName = context.teacher.fullName || 'Faculty member';
      const title = decision === 'approved' ? 'Office-hour appointment approved' : 'Office-hour appointment declined';
      const msg = `${teacherName} ${decision} your consultation on ${appt.date} (${appt.startTime}–${appt.endTime})${note ? ` — "${note}"` : '.'}`;
      await Promise.all([
        pushNotification({
          userId: appt.userId,
          studentId: appt.studentId,
          type: `appointment_${decision}`,
          title,
          message: msg,
          meta: { appointmentId: appt.id, teacherId: appt.teacherId },
        }),
        sendActorEmailAlert({
          userId: appt.userId,
          studentId: appt.studentId,
          subject: `CampusSpace: ${title}`,
          text: msg,
        }),
      ]);
    }

    res.status(outcome.status).json(outcome.body);
  }));

  // ---------- Student: Self-Service Booking Listing & Cancellation ----------
  router.get('/student/classroom-reservations', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const [reservations, classrooms] = await Promise.all([
      db.read('classroom_reservations.json'),
      db.read('classrooms.json'),
    ]);
    const roomById = new Map((classrooms || []).map((r) => [r.id, r]));
    const items = (Array.isArray(reservations) ? reservations : [])
      .filter((item) => item && (item.studentId === actor.userId || item.studentId === actor.studentId))
      .map((item) => {
        const room = roomById.get(item.classroomId);
        return {
          ...item,
          roomName: room?.name || room?.roomNumber || 'Classroom',
          roomNumber: room?.roomNumber || room?.classroomNumber || room?.name || '',
          building: room?.building || '',
          floor: room?.floor ?? '',
          seatingCapacity: room?.seatingCapacity ?? room?.capacity ?? null,
        };
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ reservations: items });
  }));

  router.delete('/student/classroom-reservations/:id', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const outcome = await db.mutate('classroom_reservations.json', (records) => {
      const item = records.find((r) => r && r.id === req.params.id && (r.studentId === actor.userId || r.studentId === actor.studentId));
      if (!item) return { changed: false, value: { status: 404, body: { message: 'Classroom reservation not found.' } } };
      if (String(item.status || '').toLowerCase() === 'cancelled' || item.active === false) {
        return { changed: false, value: { status: 409, body: { message: 'This reservation is already cancelled.' } } };
      }
      item.status = 'cancelled';
      item.active = false;
      item.cancelledAt = new Date().toISOString();
      return { changed: true, value: { status: 200, body: { message: 'Classroom reservation cancelled.', reservation: item } } };
    });
    if (outcome.status === 200) {
      const resItem = outcome.body.reservation;
      const room = await db.getById('classrooms.json', resItem.classroomId);
      const roomLabel = room?.name || room?.roomNumber || 'Classroom';
      await Promise.all([
        pushNotification({
          userId: actor.userId,
          studentId: actor.studentId,
          type: 'classroom_booking',
          title: 'Classroom reservation cancelled',
          message: `Cancelled classroom reservation on ${resItem.date} (${resItem.startTime}–${resItem.endTime}).`,
        }),
        notifyWaitlistForFreedSlot({
          resourceKind: 'classroom',
          resourceId: resItem.classroomId,
          date: resItem.date,
          startTime: resItem.startTime,
          endTime: resItem.endTime,
          resourceLabel: roomLabel,
        }),
        recordAuditLog({
          actorId: actor.userId,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          action: 'classroom_reservation.cancelled',
          targetType: 'classroom',
          targetId: resItem.classroomId,
          summary: `Cancelled classroom reservation ${roomLabel} (${resItem.date} ${resItem.startTime}–${resItem.endTime})`,
        }),
      ]);
      publishCampusEvent('floor-status', { reason: 'reservation_cancelled', classroomId: resItem.classroomId });
    }
    res.status(outcome.status).json(outcome.body);
  }));

  router.delete('/student/computer-lab-bookings/:id', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const outcome = await db.mutate('lab_bookings.json', (records) => {
      const item = records.find((r) =>
        r && r.id === req.params.id &&
        (r.userId === actor.userId || (actor.studentId && r.studentId === actor.studentId))
      );
      if (!item) return { changed: false, value: { status: 404, body: { message: 'Lab booking or request not found.' } } };
      const st = String(item.status || '').toLowerCase();
      if (st === 'cancelled' || st === 'rejected' || item.active === false) {
        return { changed: false, value: { status: 409, body: { message: `Cannot cancel a ${st || 'cancelled'} booking.` } } };
      }
      item.status = 'cancelled';
      item.active = false;
      item.cancelledAt = new Date().toISOString();
      return { changed: true, value: { status: 200, body: { message: 'Lab booking cancelled.', booking: item } } };
    });
    if (outcome.status === 200) {
      const booking = outcome.body.booking;
      await Promise.all([
        pushNotification({
          userId: actor.userId,
          studentId: actor.studentId,
          type: 'lab_booking',
          title: 'Lab booking cancelled',
          message: `Cancelled ${booking.labName || 'lab'} slot on ${booking.date} (${booking.startTime}–${booking.endTime}).`,
        }),
        notifyWaitlistForFreedSlot({
          resourceKind: 'lab',
          resourceId: booking.labId,
          date: booking.date,
          startTime: booking.startTime,
          endTime: booking.endTime,
          resourceLabel: booking.labName || 'Computer Lab',
        }),
        recordAuditLog({
          actorId: actor.userId,
          actorEmail: req.user.email,
          actorRole: req.user.role,
          action: 'lab_booking.cancelled',
          targetType: 'lab',
          targetId: booking.labId,
          summary: `Cancelled lab booking in ${booking.labName || booking.labId} (${booking.date} ${booking.startTime}–${booking.endTime})`,
        }),
      ]);
      publishCampusEvent('floor-status', { reason: 'lab_booking_cancelled', labId: booking.labId });
    }
    res.status(outcome.status).json(outcome.body);
  }));

  // ---------- Live Room / Lab Status (QR & Quick Check-In View) ----------
  router.get('/admin/rooms/:id/qr', authenticate, requireRole('admin', 'teacher'), handleAsync(async (req, res) => {
    const { id } = req.params;
    const [classrooms, labs] = await Promise.all([
      db.read('classrooms.json'),
      db.read('laboratories.json'),
    ]);
    const classroom = (classrooms || []).find((c) => c && c.id === id && c.active !== false);
    if (classroom) {
      const qrToken = createRoomQrToken('classroom', classroom.id);
      return res.json({
        kind: 'classroom',
        resourceId: classroom.id,
        name: classroom.name || classroom.roomNumber || 'Classroom',
        qrToken,
        qrUrlPath: `room.html?id=${encodeURIComponent(classroom.id)}&qrToken=${encodeURIComponent(qrToken)}`,
      });
    }
    const lab = (labs || []).find((l) => l && l.id === id && l.active !== false);
    if (lab) {
      const qrToken = createRoomQrToken('lab', lab.id);
      return res.json({
        kind: 'lab',
        resourceId: lab.id,
        name: lab.name || 'Computer Laboratory',
        qrToken,
        qrUrlPath: `room.html?id=${encodeURIComponent(lab.id)}&qrToken=${encodeURIComponent(qrToken)}`,
      });
    }
    return res.status(404).json({ message: 'Room or laboratory not found.' });
  }));

  router.get('/rooms/:id/status', handleAsync(async (req, res) => {
    const { id } = req.params;
    const [classrooms, labs, rawTimetable, timetableOverrides, reservations, labBookings, maintenance, classroomMaintenance, eventRequests, blackouts, settings] = await Promise.all([
      db.read('classrooms.json'),
      db.read('laboratories.json'),
      db.read('timetable.json'),
      db.read('timetable_overrides.json'),
      db.read('classroom_reservations.json'),
      db.read('lab_bookings.json'),
      db.read('maintenance.json'),
      db.read('classroom_maintenance.json'),
      db.read('event_requests.json'),
      db.read('blackouts.json'),
      getCampusSettings(),
    ]);

    const viewer = typeof optionalResolveUser === 'function' ? await optionalResolveUser(req) : null;
    const now = new Date();
    const today = localDateKey(now);
    const { weekday, hhmm: nowTime, minutesOfDay: nowMin } = getCampusNowParts(now);
    const activeBlackout = findActiveBlackoutForDate(today, blackouts);
    const pauseClasses = Boolean(activeBlackout?.pauseRegularClasses);
    const timetable = applyTimetableOverridesForDate(rawTimetable, timetableOverrides, today);
    const requirePhysicalQrToken = Boolean(settings?.reservations?.requirePhysicalQrToken);
    const noShowGraceMinutes = Math.max(1, Math.min(120, Number(settings?.reservations?.noShowGraceMinutes ?? 15) || 15));
    const serializeMyBooking = (b, kind) => {
      const deadlineMs = noShowDeadlineMs(b, noShowGraceMinutes);
      return {
        id: b.id,
        kind,
        date: b.date,
        startTime: b.startTime,
        endTime: b.endTime,
        computerName: b.computerName || '',
        checkedInAt: b.checkedInAt || null,
        extensionCount: Number(b.extensionCount || 0),
        noShowExpiresAt: deadlineMs ? new Date(deadlineMs).toISOString() : null,
        expiresInSeconds: deadlineMs ? Math.max(0, Math.round((deadlineMs - now.getTime()) / 1000)) : null,
        canExtend: Number(b.extensionCount || 0) < 2,
        canReleaseEarly: true,
      };
    };
    const canSeeQrToken = Boolean(viewer && ['admin', 'teacher'].includes(viewer.role));

    const classroom = (classrooms || []).find((c) => c && c.id === id && c.active !== false);
    if (classroom) {
      const todayClasses = pauseClasses ? [] : (timetable || [])
        .filter((e) => e && e.active !== false && e.classroomId === id && (!e.date || e.date === today) && String(e.day || '').toLowerCase() === weekday.toLowerCase())
        .map((e) => ({
          kind: 'class',
          label: `${e.subjectName || 'Scheduled Class'}${e.subjectCode ? ` (${e.subjectCode})` : ''}`,
          startTime: e.startTime,
          endTime: e.endTime,
        }));
      const mergedRoomReservations = [
        ...(Array.isArray(reservations) ? reservations : []),
        ...expandApprovedEventsToReservations(eventRequests),
      ];
      const todayReservations = mergedRoomReservations
        .filter((r) => r && r.active !== false && r.classroomId === id && r.date === today && !['cancelled', 'rejected', 'released'].includes(String(r.status || '').toLowerCase()))
        .map((r) => ({
          kind: r.isEvent ? 'event' : 'reservation',
          label: r.isEvent ? `Event: ${r.title}` : (r.bookingKind === 'faculty_makeup' ? `Makeup: ${r.purpose || 'Class'}` : 'Student Reservation'),
          startTime: r.startTime,
          endTime: r.endTime,
        }));
      const combinedMaint = [
        ...(Array.isArray(maintenance) ? maintenance.filter((m) => m && m.type === 'classroom' && m.classroomId === id) : []),
        ...(Array.isArray(classroomMaintenance) ? classroomMaintenance.filter((m) => m && m.classroomId === id) : []),
      ].filter((m) => {
        const s = getMaintenanceStatus(m, now);
        return m.active !== false && s !== 'cancelled' && s !== 'completed' && (!m.date || m.date === today);
      });

      const activeMaint = combinedMaint.find((m) => {
        const ms = minuteOfDay(m.startTime);
        const me = minuteOfDay(m.endTime);
        return ms === null || me === null || (ms <= nowMin && nowMin < me);
      });
      const todaySlots = [...todayClasses, ...todayReservations].sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
      const activeSlot = todaySlots.find((slot) => {
        const ss = minuteOfDay(slot.startTime);
        const se = minuteOfDay(slot.endTime);
        return ss !== null && se !== null && ss <= nowMin && nowMin < se;
      });

      const myEligibleBookings = viewer
        ? (reservations || [])
            .filter((r) =>
              r && r.active !== false && r.classroomId === id && r.date === today &&
              String(r.status || '').toLowerCase() === 'confirmed' && !r.checkedInAt &&
              (viewer.role === 'admin' || viewer.role === 'teacher' || r.studentId === viewer.id)
            )
            .map((r) => serializeMyBooking(r, 'classroom'))
        : [];
      const myActiveBookings = viewer
        ? (reservations || [])
            .filter((r) =>
              r && r.active !== false && r.classroomId === id && r.date === today &&
              String(r.status || '').toLowerCase() === 'confirmed' && r.checkedInAt &&
              (viewer.role === 'admin' || viewer.role === 'teacher' || r.studentId === viewer.id)
            )
            .map((r) => serializeMyBooking(r, 'classroom'))
        : [];

      let currentStatus = 'free';
      let currentDetail = pauseClasses && activeBlackout
        ? `Holiday / Blackout (${activeBlackout.title})`
        : 'Available right now';
      if (activeMaint) {
        currentStatus = 'maintenance';
        currentDetail = `Under maintenance${activeMaint.reason ? `: ${activeMaint.reason}` : ''}`;
      } else if (activeSlot) {
        currentStatus = activeSlot.kind === 'class' ? 'in_class' : 'reserved';
        currentDetail = `${activeSlot.label} (${activeSlot.startTime}–${activeSlot.endTime})`;
      }

      return res.json({
        kind: 'classroom',
        date: today,
        weekday,
        checkedAt: nowTime,
        currentStatus,
        currentDetail,
        blackout: activeBlackout ? { title: activeBlackout.title, kind: activeBlackout.kind } : null,
        requirePhysicalQrToken,
        ...(canSeeQrToken ? { qrToken: createRoomQrToken('classroom', classroom.id) } : {}),
        myEligibleBookings,
        myActiveBookings,
        noShowGraceMinutes,
        resource: {
          id: classroom.id,
          name: classroom.name || classroom.roomNumber || 'Classroom',
          roomNumber: classroom.roomNumber || classroom.classroomNumber || classroom.name || '',
          building: classroom.building || '',
          floor: classroom.floor ?? classroom.floorNumber ?? '',
          capacity: classroom.capacity ?? classroom.seatingCapacity ?? 0,
          roomType: classroom.roomType || 'Classroom',
          facilities: Array.isArray(classroom.facilities) ? classroom.facilities : (classroom.resources || []),
        },
        todaySlots,
        maintenanceWindows: combinedMaint.map((m) => ({
          date: m.date || today,
          startTime: m.startTime || '',
          endTime: m.endTime || '',
          reason: m.reason || 'Scheduled maintenance',
        })),
      });
    }

    const lab = (labs || []).find((l) => l && l.id === id && l.active !== false);
    if (lab) {
      const todayLabBookings = (labBookings || [])
        .filter((b) => b && b.active !== false && b.labId === id && b.date === today && ['confirmed', 'approved'].includes(String(b.status || '').toLowerCase()))
        .map((b) => ({
          kind: 'lab_booking',
          label: `${b.computerName || 'Workstation'} Reserved`,
          startTime: b.startTime,
          endTime: b.endTime,
        }))
        .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));

      const myEligibleBookings = viewer
        ? (labBookings || [])
            .filter((b) =>
              b && b.active !== false && b.labId === id && b.date === today &&
              ['confirmed', 'approved'].includes(String(b.status || '').toLowerCase()) && !b.checkedInAt &&
              (viewer.role === 'admin' || viewer.role === 'teacher' || b.userId === viewer.id || b.studentId === viewer.id)
            )
            .map((b) => serializeMyBooking(b, 'lab'))
        : [];
      const myActiveBookings = viewer
        ? (labBookings || [])
            .filter((b) =>
              b && b.active !== false && b.labId === id && b.date === today &&
              ['confirmed', 'approved'].includes(String(b.status || '').toLowerCase()) && b.checkedInAt &&
              (viewer.role === 'admin' || viewer.role === 'teacher' || b.userId === viewer.id || b.studentId === viewer.id)
            )
            .map((b) => serializeMyBooking(b, 'lab'))
        : [];

      const labMaint = (maintenance || []).filter((m) => {
        if (!m || m.type !== 'lab' || m.labId !== id || m.active === false) return false;
        const s = getMaintenanceStatus(m, now);
        return s !== 'cancelled' && s !== 'completed' && m.date === today;
      });
      const wholeLabMaint = labMaint.find((m) => {
        if (m.computerId) return false;
        const ms = minuteOfDay(m.startTime);
        const me = minuteOfDay(m.endTime);
        return ms === null || me === null || (ms <= nowMin && nowMin < me);
      });

      return res.json({
        kind: 'lab',
        date: today,
        weekday,
        checkedAt: nowTime,
        currentStatus: wholeLabMaint ? 'maintenance' : 'free',
        currentDetail: wholeLabMaint
          ? `Lab under maintenance (${wholeLabMaint.startTime}–${wholeLabMaint.endTime})`
          : `${(lab.computers || []).filter((c) => c.active !== false).length} workstation(s) configured`,
        blackout: activeBlackout ? { title: activeBlackout.title, kind: activeBlackout.kind } : null,
        requirePhysicalQrToken,
        ...(canSeeQrToken ? { qrToken: createRoomQrToken('lab', lab.id) } : {}),
        myEligibleBookings,
        myActiveBookings,
        noShowGraceMinutes,
        resource: {
          id: lab.id,
          name: lab.name || 'Computer Laboratory',
          roomNumber: lab.room || lab.name || '',
          building: lab.building || '',
          floor: lab.floor ?? '',
          capacity: lab.capacity ?? (lab.computers || []).length,
          roomType: `${lab.category || lab.type || 'LPC'} Laboratory`,
          facilities: Array.isArray(lab.equipment) ? lab.equipment : (lab.resources || []),
        },
        todaySlots: todayLabBookings,
        maintenanceWindows: labMaint.map((m) => ({
          date: m.date,
          startTime: m.startTime,
          endTime: m.endTime,
          reason: m.reason || 'Scheduled maintenance',
        })),
      });
    }

    return res.status(404).json({ message: 'Room or laboratory not found.' });
  }));

  // ---------- Student: Profile Update & Office-Hour Appointments ----------
  router.patch('/student/profile', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const input = req.body || {};
    const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : '';
    const department = typeof input.department === 'string' ? input.department.trim().slice(0, 80) : '';
    const program = typeof input.program === 'string' ? input.program.trim().slice(0, 100) : '';
    const semester = typeof input.semester === 'string' ? input.semester.trim().slice(0, 40) : '';
    const section = typeof input.section === 'string' ? input.section.trim().slice(0, 20) : '';
    const phone = typeof input.phone === 'string' ? input.phone.trim().slice(0, 30) : '';

    if (!fullName || fullName.length > 120) {
      return res.status(400).json({ message: 'Full name is required (up to 120 characters).' });
    }

    const actor = await resolveActor(req);
    const outcome = await db.mutate('students.json', (students) => {
      let existing = students.find((s) =>
        s && (
          (actor.studentRecordId && s.id === actor.studentRecordId) ||
          s.userId === req.user.id ||
          (s.email && req.user.email && s.email.toLowerCase() === req.user.email.toLowerCase())
        )
      );
      if (!existing) {
        existing = {
          id: db.generateId(),
          userId: req.user.id,
          email: req.user.email,
          studentId: actor.studentId || `STU-${Date.now().toString(36).toUpperCase()}`,
          active: true,
          createdAt: new Date().toISOString(),
        };
        students.push(existing);
      }
      Object.assign(existing, {
        fullName,
        department,
        program,
        semester,
        section,
        phone,
        updatedAt: new Date().toISOString(),
      });
      return { changed: true, value: existing };
    });

    res.json({
      message: 'Profile updated successfully.',
      profile: {
        fullName: outcome.fullName || '',
        studentId: outcome.studentId || outcome.id || '',
        email: outcome.email || req.user.email || '',
        program: outcome.program || '',
        semester: outcome.semester || '',
        department: outcome.department || '',
        section: outcome.section || '',
        phone: outcome.phone || '',
      },
    });
  }));

  router.get('/student/faculty/:id/slots', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const teacherId = req.params.id;
    const [teachers, availability, appointments] = await Promise.all([
      db.read('teachers.json'),
      db.read('teacher_availability.json'),
      db.read('appointments.json'),
    ]);
    const teacher = (teachers || []).find((t) => t && t.id === teacherId && t.active !== false);
    if (!teacher) return res.status(404).json({ message: 'Faculty member not found.' });

    const today = localDateKey(new Date());
    const slots = (availability || [])
      .filter((s) => s && s.active !== false && s.teacherId === teacherId && (!s.date || s.date >= today))
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));

    const bookedAppointments = (appointments || [])
      .filter((a) =>
        a && a.active !== false && a.teacherId === teacherId && a.date >= today &&
        ['pending', 'approved'].includes(String(a.status || '').toLowerCase())
      )
      .map((a) => ({ id: a.id, date: a.date, startTime: a.startTime, endTime: a.endTime, status: a.status }));

    res.json({
      teacher: { id: teacher.id, fullName: teacher.fullName, department: teacher.department || '', officeLocation: teacher.officeLocation || '' },
      slots,
      bookedAppointments,
    });
  }));

  router.get('/student/appointments', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const [appointments, teachers, departments] = await Promise.all([
      db.read('appointments.json'),
      db.read('teachers.json'),
      db.read('departments.json'),
    ]);
    const teacherById = new Map((teachers || []).map((t) => [t.id, t]));
    const deptById = new Map((departments || []).map((d) => [d.id, d.name]));
    const items = (appointments || [])
      .filter((a) => a && (a.userId === actor.userId || (actor.studentId && a.studentId === actor.studentId)))
      .map((a) => {
        const teacher = teacherById.get(a.teacherId);
        return {
          ...a,
          teacherName: teacher?.fullName || a.teacherName || 'Faculty Member',
          department: teacher?.department || deptById.get(teacher?.departmentId) || a.department || '',
        };
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ appointments: items });
  }));

  router.post('/student/appointments', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const { teacherId, date, startTime, endTime, purpose, availabilityId = '' } = req.body || {};
    const cleanPurpose = typeof purpose === 'string' ? purpose.trim() : '';
    const today = localDateKey(new Date());

    if (typeof teacherId !== 'string' || !teacherId) {
      return res.status(400).json({ message: 'Select a faculty member for consultation.' });
    }
    if (!isValidDateKey(date) || date < today) {
      return res.status(400).json({ message: 'Choose a valid consultation date that is today or later.' });
    }
    const startMin = minuteOfDay(startTime);
    const endMin = minuteOfDay(endTime);
    if (startMin === null || endMin === null || endMin <= startMin) {
      return res.status(400).json({ message: 'Enter valid 24-hour times with end time after start time.' });
    }
    if (!cleanPurpose || cleanPurpose.length > 400) {
      return res.status(400).json({ message: 'Enter a meeting purpose up to 400 characters.' });
    }

    const [teachers, availability, timetable, students] = await Promise.all([
      db.read('teachers.json'),
      db.read('teacher_availability.json'),
      db.read('timetable.json'),
      db.read('students.json'),
    ]);
    const teacher = (teachers || []).find((t) => t && t.id === teacherId && t.active !== false);
    if (!teacher) return res.status(404).json({ message: 'Faculty member not found.' });

    const matchingSlot = (availability || []).find((slot) => {
      if (!slot || slot.active === false || slot.teacherId !== teacherId || slot.date !== date) return false;
      if (availabilityId && slot.id !== availabilityId) return false;
      const ss = minuteOfDay(slot.startTime);
      const se = minuteOfDay(slot.endTime);
      return ss !== null && se !== null && startMin >= ss && endMin <= se;
    });
    if (!matchingSlot) {
      return res.status(409).json({
        message: 'Requested time does not fall inside a published office-hour availability slot for this faculty member.',
      });
    }

    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));
    const classConflict = (timetable || []).find((entry) => {
      if (!entry || entry.active === false || !(entry.teacherId === teacherId || (Array.isArray(entry.coTeacherIds) && entry.coTeacherIds.includes(teacherId)))) return false;
      if (String(entry.day || '').toLowerCase() !== weekday.toLowerCase()) return false;
      const cs = minuteOfDay(entry.startTime);
      const ce = minuteOfDay(entry.endTime);
      return cs !== null && ce !== null && intervalsOverlap(startMin, endMin, cs, ce);
    });
    if (classConflict) {
      return res.status(409).json({
        message: `${teacher.fullName} has a scheduled class (${classConflict.subjectName || 'Class'} ${classConflict.startTime}–${classConflict.endTime}) during that interval.`,
      });
    }

    const studentProfile = (students || []).find((s) =>
      s && (s.id === actor.studentRecordId || s.userId === actor.userId)
    );

    let conflictReason = '';
    const candidate = {
      teacherId,
      teacherName: teacher.fullName || 'Faculty Member',
      department: teacher.department || '',
      availabilityId: matchingSlot.id,
      location: matchingSlot.location || teacher.officeLocation || '',
      studentId: actor.studentId,
      studentRecordId: actor.studentRecordId || '',
      userId: actor.userId,
      studentName: studentProfile?.fullName || req.user.email || 'Student',
      studentCode: studentProfile?.studentId || actor.studentId || '',
      studentEmail: studentProfile?.email || req.user.email || '',
      studentProgram: studentProfile?.program || '',
      date,
      startTime,
      endTime,
      purpose: cleanPurpose,
      status: 'pending',
      active: true,
      createdAt: new Date().toISOString(),
    };

    const result = await db.addIf('appointments.json', candidate, (existing) => {
      if (!existing || existing.active === false || existing.date !== date) return false;
      const st = String(existing.status || '').toLowerCase();
      if (!['pending', 'approved'].includes(st)) return false;
      const es = minuteOfDay(existing.startTime);
      const ee = minuteOfDay(existing.endTime);
      if (es === null || ee === null || !intervalsOverlap(startMin, endMin, es, ee)) return false;

      if (existing.teacherId === teacherId) {
        conflictReason = `${teacher.fullName} already has a ${st} consultation from ${existing.startTime} to ${existing.endTime} on ${date}.`;
        return true;
      }
      if (existing.userId === actor.userId || (actor.studentId && existing.studentId === actor.studentId)) {
        conflictReason = `You already have a ${st} appointment from ${existing.startTime} to ${existing.endTime} on ${date}.`;
        return true;
      }
      return false;
    });

    if (!result.inserted) {
      return res.status(409).json({ message: conflictReason || 'This office-hour slot overlaps an existing booking.' });
    }

    await Promise.all([
      pushNotification({
        teacherId,
        type: 'appointment_request',
        title: 'New office-hour appointment request',
        message: `${candidate.studentName} requested a consultation on ${date} (${startTime}–${endTime}): ${cleanPurpose}`,
        meta: { appointmentId: result.record.id, studentId: actor.studentId },
      }),
      sendActorEmailAlert({
        teacherId,
        subject: `CampusSpace: Consultation request from ${candidate.studentName}`,
        text: `${candidate.studentName} requested an office-hour meeting on ${date} (${startTime}–${endTime}).\nPurpose: ${cleanPurpose}`,
      }),
    ]);

    res.status(201).json({ appointment: result.record, message: 'Consultation request submitted.' });
  }));

  router.delete('/student/appointments/:id', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const outcome = await db.mutate('appointments.json', (records) => {
      const item = records.find((r) =>
        r && r.id === req.params.id &&
        (r.userId === actor.userId || (actor.studentId && r.studentId === actor.studentId))
      );
      if (!item) return { changed: false, value: { status: 404, body: { message: 'Appointment not found.' } } };
      const st = String(item.status || '').toLowerCase();
      if (st === 'cancelled' || st === 'rejected' || item.active === false) {
        return { changed: false, value: { status: 409, body: { message: `Cannot cancel a ${st || 'cancelled'} appointment.` } } };
      }
      item.status = 'cancelled';
      item.active = false;
      item.cancelledAt = new Date().toISOString();
      return { changed: true, value: { status: 200, body: { message: 'Appointment cancelled.', appointment: item } } };
    });

    if (outcome.status === 200) {
      const appt = outcome.body.appointment;
      await pushNotification({
        teacherId: appt.teacherId,
        type: 'appointment_cancelled',
        title: 'Office-hour appointment cancelled',
        message: `${appt.studentName || 'A student'} cancelled the consultation on ${appt.date} (${appt.startTime}–${appt.endTime}).`,
        meta: { appointmentId: appt.id },
      });
    }
    res.status(outcome.status).json(outcome.body);
  }));

  // ---------- Interactive Floor-by-Floor Live Availability Map API ----------
  router.get('/campus-map/floor-status', authenticate, handleAsync(async (req, res) => {
    const snapshot = await computeFloorStatusSnapshot({
      date: req.query.date,
      startTime: req.query.startTime,
      endTime: req.query.endTime,
      building: req.query.building,
      floor: req.query.floor,
      localDateKey,
    });
    if (snapshot.errorStatus) {
      return res.status(snapshot.errorStatus).json({ message: snapshot.errorMessage });
    }
    res.json(snapshot);
  }));

  return router;
}
