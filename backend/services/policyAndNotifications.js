import db from '../db.js';
import { isValidDateKey, minuteOfDay } from './classroomAvailability.js';
import { createMailTransporter, getSmtpConfig, normalizeEmail } from './emailOtpAuth.js';
import { publishCampusEvent } from './eventBus.js';
import { sendWebPushForNotification } from './webPushService.js';

export const DEFAULT_CAMPUS_SETTINGS = Object.freeze({
  operatingHours: {
    startTime: '08:00',
    endTime: '20:00',
    enforceOperatingHours: false,
  },
  reservations: {
    allowStudentClassrooms: true,
    allowStudentLabs: true,
    maxActiveBookingsPerStudent: 5,
    enforceBookingQuota: false,
    autoReleaseNoShows: false,
    noShowGraceMinutes: 15,
    requirePhysicalQrToken: false,
  },
  campusName: 'MITS Gwalior CampusSpace',
});

export function normalizeCampusSettings(raw = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawHours = input.operatingHours && typeof input.operatingHours === 'object' ? input.operatingHours : {};
  const rawRes = input.reservations && typeof input.reservations === 'object' ? input.reservations : {};

  const startTime = minuteOfDay(rawHours.startTime) !== null ? rawHours.startTime : DEFAULT_CAMPUS_SETTINGS.operatingHours.startTime;
  const endTime = minuteOfDay(rawHours.endTime) !== null ? rawHours.endTime : DEFAULT_CAMPUS_SETTINGS.operatingHours.endTime;
  const validRange = minuteOfDay(startTime) < minuteOfDay(endTime);

  const quota = Number(rawRes.maxActiveBookingsPerStudent);
  const maxActiveBookingsPerStudent = Number.isInteger(quota) && quota >= 1 && quota <= 50
    ? quota
    : DEFAULT_CAMPUS_SETTINGS.reservations.maxActiveBookingsPerStudent;

  const grace = Number(rawRes.noShowGraceMinutes);
  const noShowGraceMinutes = Number.isInteger(grace) && grace >= 5 && grace <= 120
    ? grace
    : DEFAULT_CAMPUS_SETTINGS.reservations.noShowGraceMinutes;

  return {
    campusName: typeof input.campusName === 'string' && input.campusName.trim()
      ? input.campusName.trim().slice(0, 120)
      : DEFAULT_CAMPUS_SETTINGS.campusName,
    operatingHours: {
      startTime: validRange ? startTime : DEFAULT_CAMPUS_SETTINGS.operatingHours.startTime,
      endTime: validRange ? endTime : DEFAULT_CAMPUS_SETTINGS.operatingHours.endTime,
      enforceOperatingHours: Boolean(rawHours.enforceOperatingHours),
    },
    reservations: {
      allowStudentClassrooms: rawRes.allowStudentClassrooms !== false,
      allowStudentLabs: rawRes.allowStudentLabs !== false,
      maxActiveBookingsPerStudent,
      enforceBookingQuota: Boolean(rawRes.enforceBookingQuota),
      autoReleaseNoShows: Boolean(rawRes.autoReleaseNoShows),
      noShowGraceMinutes,
      requirePhysicalQrToken: Boolean(rawRes.requirePhysicalQrToken),
    },
    updatedAt: input.updatedAt || null,
  };
}

export function validateCampusSettingsPatch(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Settings payload must be an object.' };
  }
  const normalized = normalizeCampusSettings(input);
  const rawHours = input.operatingHours;
  if (rawHours) {
    if (minuteOfDay(rawHours.startTime) === null || minuteOfDay(rawHours.endTime) === null) {
      return { error: 'Operating hours require valid 24-hour HH:MM start and end times.' };
    }
    if (minuteOfDay(rawHours.startTime) >= minuteOfDay(rawHours.endTime)) {
      return { error: 'Campus closing time must be after opening time.' };
    }
  }
  if (input.reservations && input.reservations.maxActiveBookingsPerStudent !== undefined) {
    const q = Number(input.reservations.maxActiveBookingsPerStudent);
    if (!Number.isInteger(q) || q < 1 || q > 50) {
      return { error: 'Max active bookings per student must be a whole number from 1 to 50.' };
    }
  }
  return { value: normalized };
}

export async function getCampusSettings() {
  const stored = await db.read('settings.json');
  return normalizeCampusSettings(stored);
}

export async function saveCampusSettings(patch) {
  const current = await getCampusSettings();
  const merged = {
    campusName: patch.campusName !== undefined ? patch.campusName : current.campusName,
    operatingHours: {
      ...current.operatingHours,
      ...(patch.operatingHours && typeof patch.operatingHours === 'object' ? patch.operatingHours : {}),
    },
    reservations: {
      ...current.reservations,
      ...(patch.reservations && typeof patch.reservations === 'object' ? patch.reservations : {}),
    },
    updatedAt: new Date().toISOString(),
  };
  const validation = validateCampusSettingsPatch(merged);
  if (validation.error) return validation;
  await db.write('settings.json', validation.value);
  return validation;
}

export function findActiveBlackoutForDate(dateKey, blackouts = [], { requireBookingBlock = false, requireClassPause = false, building = '', includeScoped = false } = {}) {
  if (!isValidDateKey(dateKey)) return null;
  const wantedBuilding = String(building || '').trim().toLowerCase();
  return (Array.isArray(blackouts) ? blackouts : []).find((b) => {
    if (!b || b.active === false) return false;
    if (!b.startDate || !b.endDate) return false;
    if (dateKey < b.startDate || dateKey > b.endDate) return false;
    if (requireBookingBlock && b.blockStudentBookings === false) return false;
    if (requireClassPause && !b.pauseRegularClasses) return false;
    const scopedBuilding = String(b.building || '').trim().toLowerCase();
    if (scopedBuilding) {
      if (wantedBuilding) {
        if (scopedBuilding !== wantedBuilding) return false;
      } else if (!includeScoped) {
        return false;
      }
    }
    return true;
  }) || null;
}

export function listActiveBuildingModes(dateKey, blackouts = []) {
  if (!isValidDateKey(dateKey)) return [];
  return (Array.isArray(blackouts) ? blackouts : [])
    .filter((b) => b && b.active !== false && b.building && b.startDate && b.endDate && dateKey >= b.startDate && dateKey <= b.endDate)
    .map((b) => ({
      id: b.id,
      building: b.building,
      mode: b.mode || b.kind || 'exam',
      kind: b.kind || b.mode || 'exam',
      title: b.title || '',
      startDate: b.startDate,
      endDate: b.endDate,
      blockStudentBookings: b.blockStudentBookings !== false,
      pauseRegularClasses: Boolean(b.pauseRegularClasses),
    }));
}

export async function checkStudentBookingPolicy({ resourceKind, date, startTime, endTime, userId, studentId, todayKey, building = '' }) {
  const [settings, blackouts] = await Promise.all([
    getCampusSettings(),
    db.read('blackouts.json'),
  ]);
  if (resourceKind === 'classroom' && !settings.reservations.allowStudentClassrooms) {
    return { allowed: false, status: 403, message: 'Student classroom reservations are currently disabled by administration.' };
  }
  if (resourceKind === 'lab' && !settings.reservations.allowStudentLabs) {
    return { allowed: false, status: 403, message: 'Student computer lab bookings are currently disabled by administration.' };
  }

  const activeBlackout = findActiveBlackoutForDate(date, blackouts, { requireBookingBlock: true, building });
  if (activeBlackout) {
    return {
      allowed: false,
      status: 409,
      message: `Student bookings are blocked on ${date} due to campus ${activeBlackout.kind || 'blackout'}: ${activeBlackout.title}.`,
    };
  }

  if (settings.operatingHours.enforceOperatingHours) {
    const opStart = minuteOfDay(settings.operatingHours.startTime);
    const opEnd = minuteOfDay(settings.operatingHours.endTime);
    const reqStart = minuteOfDay(startTime);
    const reqEnd = minuteOfDay(endTime);
    if (reqStart === null || reqEnd === null || reqStart < opStart || reqEnd > opEnd) {
      return {
        allowed: false,
        status: 400,
        message: `Bookings are allowed only during configured operating hours (${settings.operatingHours.startTime}–${settings.operatingHours.endTime}).`,
      };
    }
  }

  if (settings.reservations.enforceBookingQuota) {
    const [classroomReservations, labBookings] = await Promise.all([
      db.read('classroom_reservations.json'),
      db.read('lab_bookings.json'),
    ]);
    const activeRoomCount = (Array.isArray(classroomReservations) ? classroomReservations : []).filter((item) =>
      item &&
      item.studentId === userId &&
      String(item.date || '') >= todayKey &&
      !['cancelled', 'rejected'].includes(String(item.status || '').toLowerCase())
    ).length;
    const activeLabCount = (Array.isArray(labBookings) ? labBookings : []).filter((item) =>
      item &&
      (item.userId === userId || (studentId && item.studentId === studentId)) &&
      item.active !== false &&
      String(item.date || '') >= todayKey &&
      ['pending', 'approved', 'confirmed'].includes(String(item.status || '').toLowerCase())
    ).length;
    const totalActive = activeRoomCount + activeLabCount;
    if (totalActive >= settings.reservations.maxActiveBookingsPerStudent) {
      return {
        allowed: false,
        status: 409,
        message: `Booking limit reached (${settings.reservations.maxActiveBookingsPerStudent} active upcoming bookings allowed). Cancel an existing booking first.`,
      };
    }
  }

  return { allowed: true, settings };
}

export async function pushNotification({
  targetRole = '',
  userId = '',
  studentId = '',
  teacherId = '',
  type = 'system',
  title = 'Campus update',
  message = '',
  meta = null,
}) {
  try {
    const record = await db.add('notifications.json', {
      targetRole,
      userId,
      studentId,
      teacherId,
      type,
      title,
      message,
      meta,
      read: false,
      active: true,
      createdAt: new Date().toISOString(),
    });
    publishCampusEvent('notification', { notification: record });
    sendWebPushForNotification(record).catch(() => {});
    return record;
  } catch (err) {
    console.warn('Unable to store notification:', err.message);
    return null;
  }
}

function isPersonalNotification(item) {
  return Boolean(item.userId || item.studentId || item.teacherId);
}

export function notificationMatchesActor(item, { role, userId, studentId, teacherId }) {
  if (!item || item.active === false) return false;
  if (!isPersonalNotification(item) && Array.isArray(item.deletedBy) && userId && item.deletedBy.includes(userId)) {
    return false;
  }
  if (role === 'admin') {
    return item.targetRole === 'admin' || item.targetRole === 'all' || item.userId === userId;
  }
  if (role === 'teacher') {
    return (
      (teacherId && item.teacherId === teacherId) ||
      item.userId === userId ||
      item.targetRole === 'teacher' ||
      item.targetRole === 'teachers' ||
      item.targetRole === 'all'
    );
  }
  return (
    (studentId && item.studentId === studentId) ||
    item.userId === userId ||
    item.targetRole === 'student' ||
    item.targetRole === 'students' ||
    item.targetRole === 'all'
  );
}

function projectNotificationForActor(item, actor) {
  if (isPersonalNotification(item)) return item;
  const read = Array.isArray(item.readBy) && actor.userId ? item.readBy.includes(actor.userId) : Boolean(item.read);
  return { ...item, read };
}

export async function listNotificationsForActor(actor) {
  const notifications = await db.read('notifications.json');
  return (Array.isArray(notifications) ? notifications : [])
    .filter((item) => notificationMatchesActor(item, actor))
    .map((item) => projectNotificationForActor(item, actor))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function setNotificationRead(id, actor, read = true) {
  return db.mutate('notifications.json', (records) => {
    const item = records.find((entry) => entry && entry.id === id && notificationMatchesActor(entry, actor));
    if (!item) return { changed: false, value: null };
    if (isPersonalNotification(item)) {
      if (Boolean(item.read) === Boolean(read)) return { changed: false, value: item };
      item.read = Boolean(read);
      item.readAt = read ? new Date().toISOString() : null;
      return { changed: true, value: item };
    }
    const readBy = new Set(Array.isArray(item.readBy) ? item.readBy : []);
    const before = readBy.size;
    if (read && actor.userId) readBy.add(actor.userId);
    else if (!read && actor.userId) readBy.delete(actor.userId);
    if (readBy.size === before) return { changed: false, value: projectNotificationForActor(item, actor) };
    item.readBy = [...readBy];
    return { changed: true, value: projectNotificationForActor(item, actor) };
  });
}

export async function markAllNotificationsRead(actor) {
  return db.mutate('notifications.json', (records) => {
    let count = 0;
    const now = new Date().toISOString();
    for (const item of records) {
      if (!notificationMatchesActor(item, actor)) continue;
      if (isPersonalNotification(item)) {
        if (!item.read) {
          item.read = true;
          item.readAt = now;
          count += 1;
        }
      } else if (actor.userId) {
        const readBy = new Set(Array.isArray(item.readBy) ? item.readBy : []);
        if (!readBy.has(actor.userId)) {
          readBy.add(actor.userId);
          item.readBy = [...readBy];
          count += 1;
        }
      }
    }
    return { changed: count > 0, value: count };
  });
}

export async function deleteNotificationForActor(id, actor) {
  return db.mutate('notifications.json', (records) => {
    const idx = records.findIndex((entry) => entry && entry.id === id && notificationMatchesActor(entry, actor));
    if (idx === -1) return { changed: false, value: false };
    const item = records[idx];
    if (isPersonalNotification(item)) {
      records.splice(idx, 1);
      return { changed: true, value: true };
    }
    if (!actor.userId) return { changed: false, value: false };
    const deletedBy = new Set(Array.isArray(item.deletedBy) ? item.deletedBy : []);
    deletedBy.add(actor.userId);
    item.deletedBy = [...deletedBy];
    return { changed: true, value: true };
  });
}

export async function sendEmailAlertIfConfigured({ to, subject, text, html }, env = process.env) {
  const cleanTo = normalizeEmail(to);
  if (!cleanTo || !getSmtpConfig(env).configured) {
    return { sent: false, skipped: true };
  }
  const transporter = createMailTransporter(env);
  if (!transporter) return { sent: false, skipped: true };
  const config = getSmtpConfig(env);
  try {
    await transporter.sendMail({
      from: config.from,
      to: cleanTo,
      subject: String(subject || 'CampusSpace Notification'),
      text: String(text || ''),
      html: html || undefined,
    });
    return { sent: true };
  } catch (err) {
    return { sent: false, error: err?.message || 'Email delivery failed' };
  }
}

export async function sendActorEmailAlert({ email, userId, teacherId, studentId, subject, text }) {
  if (!getSmtpConfig().configured) return { sent: false, skipped: true };
  let recipient = normalizeEmail(email);
  if (!recipient) {
    const [users, teachers, students] = await Promise.all([
      db.read('users.json'),
      teacherId ? db.read('teachers.json') : Promise.resolve([]),
      studentId ? db.read('students.json') : Promise.resolve([]),
    ]);
    const userMatch = (users || []).find((u) =>
      u && u.active !== false && (
        (userId && u.id === userId) ||
        (teacherId && u.teacherId === teacherId) ||
        (studentId && u.studentId === studentId)
      )
    );
    recipient = normalizeEmail(userMatch?.email);
    if (!recipient && teacherId) {
      const tMatch = (teachers || []).find((t) => t && t.id === teacherId);
      recipient = normalizeEmail(tMatch?.email);
    }
    if (!recipient && studentId) {
      const sMatch = (students || []).find((s) => s && s.id === studentId);
      recipient = normalizeEmail(sMatch?.email);
    }
  }
  if (!recipient) return { sent: false, skipped: true };
  return sendEmailAlertIfConfigured({ to: recipient, subject, text });
}
