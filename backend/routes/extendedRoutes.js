import express from 'express';
import bcrypt from 'bcryptjs';
import db from '../db.js';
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
  getCampusSettings,
  listNotificationsForActor,
  markAllNotificationsRead,
  pushNotification,
  saveCampusSettings,
  setNotificationRead,
} from '../services/policyAndNotifications.js';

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

export function parseTimetableCsv(csvText) {
  const rawLines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length < 2) {
    return { error: 'CSV must include a header row and at least one timetable row.' };
  }
  const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase().replace(/[\s_-]+/g, ''));
  const rows = rawLines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = values[idx] !== undefined ? values[idx] : '';
    });
    return {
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
    };
  });
  return { rows };
}

function normalizeDay(dayValue) {
  const clean = String(dayValue || '').trim().toLowerCase();
  return VALID_DAYS.find((d) => d.toLowerCase() === clean) || null;
}

function currentHhMm(now = new Date()) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export function createExtendedRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  findTimetableConflict,
}) {
  const router = express.Router();

  async function resolveActor(req) {
    const role = req.user.role;
    const users = await db.read('users.json');
    const account = (Array.isArray(users) ? users : []).find((u) => u && u.id === req.user.id);
    if (role === 'teacher') {
      return { role: 'teacher', userId: req.user.id, teacherId: account?.teacherId || '' };
    }
    if (role === 'student') {
      const students = await db.read('students.json');
      const student = (Array.isArray(students) ? students : []).find((s) =>
        s && (
          s.id === account?.studentId ||
          s.userId === req.user.id ||
          (s.email && req.user.email && s.email.toLowerCase() === req.user.email.toLowerCase())
        )
      );
      return {
        role: 'student',
        userId: req.user.id,
        studentId: student?.studentId || student?.id || account?.studentId || req.user.id,
        studentRecordId: student?.id || account?.studentId || '',
      };
    }
    return { role: 'admin', userId: req.user.id };
  }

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
    res.json(list);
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
      studentId: studentCodeInput || `STU-${Date.now().toString(36).toUpperCase()}`,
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

  router.delete('/admin/students/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const student = await db.getById('students.json', req.params.id);
    if (!student) return res.status(404).json({ message: 'Student not found.' });
    await db.update('students.json', student.id, { active: false, deletedAt: new Date().toISOString() });
    const users = await db.read('users.json');
    const linked = users.find((u) => u && (u.studentId === student.id || u.id === student.userId));
    if (linked) {
      await db.update('users.json', linked.id, { active: false });
    }
    res.json({ message: 'Student deactivated.' });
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
    const [teachers, departments, classrooms, labs, timetable, roomReservations, labBookings, maintenance] = await Promise.all([
      db.read('teachers.json'),
      db.read('departments.json'),
      db.read('classrooms.json'),
      db.read('laboratories.json'),
      db.read('timetable.json'),
      db.read('classroom_reservations.json'),
      db.read('lab_bookings.json'),
      db.read('maintenance.json'),
    ]);

    const deptById = new Map((departments || []).map((d) => [d.id, d.name]));
    const activeTeachers = (teachers || []).filter((t) => t && t.active !== false);
    const activeClassrooms = (classrooms || []).filter((c) => c && c.active !== false);
    const activeLabs = (labs || []).filter((l) => l && l.active !== false);
    const activeTimetable = (timetable || []).filter((e) => e && e.active !== false);
    const activeReservations = (roomReservations || []).filter((r) => r && r.active !== false && String(r.status || '').toLowerCase() !== 'cancelled');
    const activeLabBookings = (labBookings || []).filter((b) => b && b.active !== false && String(b.status || '').toLowerCase() !== 'cancelled');

    const now = new Date();
    const activeMaintenanceCount = (maintenance || []).filter((m) => {
      const s = getMaintenanceStatus(m, now);
      return s === 'scheduled' || s === 'active';
    }).length;

    const teacherSummary = activeTeachers.map((teacher) => {
      const classes = activeTimetable.filter((entry) => entry.teacherId === teacher.id);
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

    const pendingHpcRequests = activeLabBookings.filter((b) => String(b.status || '').toLowerCase() === 'pending').length;
    const approvedHpcRequests = activeLabBookings.filter((b) => b.category === 'HPC' && String(b.status || '').toLowerCase() === 'approved').length;
    const rejectedHpcRequests = activeLabBookings.filter((b) => b.category === 'HPC' && String(b.status || '').toLowerCase() === 'rejected').length;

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
        activeClassrooms: activeClassrooms.length,
        activeLabs: activeLabs.length,
        scheduledClasses: activeTimetable.length,
        activeMaintenance: activeMaintenanceCount,
      },
      teacherSummary,
      classroomUtilization,
      mostUsedClassrooms: classroomUtilization.slice(0, 10),
      labUtilization,
    });
  }));

  router.get('/admin/settings', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const settings = await getCampusSettings();
    const jwtSecret = String(process.env.JWT_SECRET || '').trim();
    res.json({
      settings,
      diagnostics: {
        storage: db.getStorageInfo(),
        smtpConfigured: getSmtpConfig().configured,
        usingDefaultJwtSecret: !jwtSecret || jwtSecret === 'change_this_secret' || jwtSecret.includes('development_secret'),
      },
    });
  }));

  router.put('/admin/settings', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const result = await saveCampusSettings(req.body || {});
    if (result.error) return res.status(400).json({ message: result.error });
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
      pushNotification({
        teacherId,
        type: 'schedule_change',
        title: 'Timetable updated',
        message: 'New classes were imported into your weekly teaching schedule.',
      })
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

    const [timetable, classrooms, subjects, availability, announcements] = await Promise.all([
      db.read('timetable.json'),
      db.read('classrooms.json'),
      db.read('subjects.json'),
      db.read('teacher_availability.json'),
      db.read('announcements.json'),
    ]);
    const roomById = new Map((classrooms || []).map((r) => [r.id, r]));
    const subjectById = new Map((subjects || []).map((s) => [s.id, s.name]));
    const myClasses = (timetable || [])
      .filter((entry) => entry && entry.teacherId === context.teacher.id && entry.active !== false)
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
    const todayName = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date());
    const todayClasses = myClasses
      .filter((c) => c.day === todayName)
      .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));

    const myAvailability = (availability || [])
      .filter((slot) => slot && slot.teacherId === context.teacher.id && slot.active !== false)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));

    const visibleAnnouncements = (announcements || [])
      .filter((a) => a && a.active !== false && ['all', 'teachers'].includes(a.audience || 'all'))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    const notifications = await listNotificationsForActor({
      role: 'teacher',
      userId: req.user.id,
      teacherId: context.teacher.id,
    });

    res.json({
      profile: {
        ...context.teacher,
        department: context.departmentName,
      },
      timetable: myClasses,
      todayClasses,
      today: todayName,
      availability: myAvailability,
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
      await pushNotification({
        userId: actor.userId,
        studentId: actor.studentId,
        type: 'classroom_booking',
        title: 'Classroom reservation cancelled',
        message: `Cancelled classroom reservation on ${outcome.body.reservation.date} (${outcome.body.reservation.startTime}–${outcome.body.reservation.endTime}).`,
      });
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
      await pushNotification({
        userId: actor.userId,
        studentId: actor.studentId,
        type: 'lab_booking',
        title: 'Lab booking cancelled',
        message: `Cancelled ${booking.labName || 'lab'} slot on ${booking.date} (${booking.startTime}–${booking.endTime}).`,
      });
    }
    res.status(outcome.status).json(outcome.body);
  }));

  // ---------- Live Room / Lab Status (QR & Quick Check-In View) ----------
  router.get('/rooms/:id/status', handleAsync(async (req, res) => {
    const { id } = req.params;
    const [classrooms, labs, timetable, reservations, labBookings, maintenance, classroomMaintenance] = await Promise.all([
      db.read('classrooms.json'),
      db.read('laboratories.json'),
      db.read('timetable.json'),
      db.read('classroom_reservations.json'),
      db.read('lab_bookings.json'),
      db.read('maintenance.json'),
      db.read('classroom_maintenance.json'),
    ]);

    const now = new Date();
    const today = localDateKey(now);
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(now);
    const nowTime = currentHhMm(now);
    const nowMin = minuteOfDay(nowTime);

    const classroom = (classrooms || []).find((c) => c && c.id === id && c.active !== false);
    if (classroom) {
      const todayClasses = (timetable || [])
        .filter((e) => e && e.active !== false && e.classroomId === id && String(e.day || '').toLowerCase() === weekday.toLowerCase())
        .map((e) => ({
          kind: 'class',
          label: `${e.subjectName || 'Scheduled Class'}${e.subjectCode ? ` (${e.subjectCode})` : ''}`,
          startTime: e.startTime,
          endTime: e.endTime,
        }));
      const todayReservations = (reservations || [])
        .filter((r) => r && r.active !== false && r.classroomId === id && r.date === today && !['cancelled', 'rejected'].includes(String(r.status || '').toLowerCase()))
        .map((r) => ({
          kind: 'reservation',
          label: 'Student Reservation',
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

      let currentStatus = 'free';
      let currentDetail = 'Available right now';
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

  return router;
}
