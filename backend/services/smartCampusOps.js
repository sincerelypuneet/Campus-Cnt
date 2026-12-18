// backend/services/smartCampusOps.js — QR check-in, physical QR verification, no-show release, FIFO waitlist holds, blackouts & events

import crypto from 'node:crypto';
import db from '../db.js';
import { isValidDateKey, minuteOfDay } from './classroomAvailability.js';
import { publishCampusEvent } from './eventBus.js';
import { recordAuditLog } from './auditService.js';
import {
  findActiveBlackoutForDate,
  getCampusSettings,
  pushNotification,
  sendActorEmailAlert,
} from './policyAndNotifications.js';
import { campusDateTimeMs, defaultCampusTimeZone } from '../utils/campusTime.js';
import { getEnvVar } from '../runtimeEnv.js';

export { findActiveBlackoutForDate as findActiveBlackout };

export const WAITLIST_HOLD_MINUTES = 10;

function getQrSigningSecret() {
  return getEnvVar('QR_CHECKIN_SECRET').trim() || getEnvVar('JWT_SECRET').trim() || 'change_this_secret';
}

export function createRoomQrToken(kind, resourceId) {
  const cleanKind = kind === 'lab' ? 'lab' : 'classroom';
  const cleanId = String(resourceId || '').trim();
  if (!cleanId) return '';
  return crypto
    .createHmac('sha256', getQrSigningSecret())
    .update(`${cleanKind}:${cleanId}`)
    .digest('hex')
    .slice(0, 24);
}

export function verifyRoomQrToken(kind, resourceId, token) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  const expected = createRoomQrToken(kind, resourceId);
  if (!cleanToken || !expected || cleanToken.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(cleanToken, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}

export async function resolveActor(req) {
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

export function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && aEnd > bStart;
}

export function enumerateDateRange(startDate, endDate, maxDays = 14) {
  if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || endDate < startDate) {
    return { error: 'Enter valid start and end dates with end date on or after start date.' };
  }
  const dates = [];
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  const diffDays = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  if (diffDays > maxDays) {
    return { error: `Date range cannot exceed ${maxDays} days per request.` };
  }
  for (let i = 0; i < diffDays; i += 1) {
    dates.push(new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10));
  }
  return { dates };
}

export function expandApprovedEventsToReservations(eventRequests = []) {
  const expanded = [];
  (Array.isArray(eventRequests) ? eventRequests : []).forEach((evt) => {
    if (!evt || evt.active === false) return;
    if (String(evt.status || '').toLowerCase() !== 'approved') return;
    const dates = Array.isArray(evt.dates) ? evt.dates : (evt.date ? [evt.date] : []);
    const roomIds = Array.isArray(evt.classroomIds) ? evt.classroomIds : (evt.classroomId ? [evt.classroomId] : []);
    dates.forEach((date) => {
      roomIds.forEach((classroomId) => {
        expanded.push({
          id: `event-${evt.id}-${date}-${classroomId}`,
          eventRequestId: evt.id,
          classroomId,
          date,
          startTime: evt.startTime,
          endTime: evt.endTime,
          status: 'confirmed',
          title: evt.title || 'Approved Event',
          isEvent: true,
        });
      });
    });
  });
  return expanded;
}

export function eventRequestOverlaps(evt, { classroomId, date, startTime, endTime }) {
  if (!evt || evt.active === false) return false;
  if (String(evt.status || '').toLowerCase() !== 'approved') return false;
  const roomIds = Array.isArray(evt.classroomIds) ? evt.classroomIds : (evt.classroomId ? [evt.classroomId] : []);
  if (!roomIds.includes(classroomId)) return false;
  const dates = Array.isArray(evt.dates) ? evt.dates : (evt.date ? [evt.date] : []);
  if (!dates.includes(date)) return false;
  const qStart = minuteOfDay(startTime);
  const qEnd = minuteOfDay(endTime);
  const eStart = minuteOfDay(evt.startTime);
  const eEnd = minuteOfDay(evt.endTime);
  if (qStart === null || qEnd === null || eStart === null || eEnd === null) return false;
  return intervalsOverlap(qStart, qEnd, eStart, eEnd);
}

function waitlistEntryMatchesSlot(item, { resourceKind, resourceId, date, reqStart, reqEnd }) {
  if (!item || item.active === false) return false;
  if (item.resourceKind !== resourceKind || item.resourceId !== resourceId || item.date !== date) return false;
  const ws = minuteOfDay(item.startTime);
  const we = minuteOfDay(item.endTime);
  return ws !== null && we !== null && intervalsOverlap(reqStart, reqEnd, ws, we);
}

export async function notifyWaitlistForFreedSlot({
  resourceKind,
  resourceId,
  date,
  startTime,
  endTime,
  resourceLabel = '',
  now = new Date(),
  holdMinutes = WAITLIST_HOLD_MINUTES,
}) {
  const reqStart = minuteOfDay(startTime);
  const reqEnd = minuteOfDay(endTime);
  if (!resourceId || !date || reqStart === null || reqEnd === null) return [];

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const safeHoldMins = Math.max(1, Math.min(60, Number(holdMinutes || WAITLIST_HOLD_MINUTES)));
  const holdExpiresAt = new Date(nowMs + safeHoldMins * 60_000).toISOString();

  const matched = await db.mutate('waitlist.json', (records) => {
    let changed = false;

    records.forEach((item) => {
      if (
        item &&
        item.active !== false &&
        item.status === 'notified' &&
        item.holdExpiresAt &&
        Date.parse(item.holdExpiresAt) <= nowMs
      ) {
        item.status = 'expired';
        item.active = false;
        item.expiredAt = nowIso;
        changed = true;
      }
    });

    const alreadyHeld = records.some((item) =>
      item.status === 'notified' &&
      (!item.holdExpiresAt || Date.parse(item.holdExpiresAt) > nowMs) &&
      waitlistEntryMatchesSlot(item, { resourceKind, resourceId, date, reqStart, reqEnd })
    );
    if (alreadyHeld) {
      return { changed, value: [] };
    }

    const candidates = records
      .filter((item) =>
        item.status === 'waiting' &&
        waitlistEntryMatchesSlot(item, { resourceKind, resourceId, date, reqStart, reqEnd })
      )
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

    const winner = candidates[0];
    if (!winner) {
      return { changed, value: [] };
    }

    winner.status = 'notified';
    winner.notifiedAt = nowIso;
    winner.holdExpiresAt = holdExpiresAt;
    changed = true;
    return { changed, value: [{ ...winner }] };
  });

  if (matched.length) {
    await Promise.all(matched.map((w) => {
      const label = resourceLabel || w.resourceName || (resourceKind === 'lab' ? 'Computer Lab' : 'Classroom');
      const text = `${label} opened up on ${date} (${w.startTime}–${w.endTime}). You have a ${safeHoldMins}-minute priority hold—claim it in My Bookings & Requests before it passes to the next student.`;
      return Promise.all([
        pushNotification({
          userId: w.userId,
          studentId: w.studentId,
          type: 'waitlist_opened',
          title: 'Priority waitlist hold is ready',
          message: text,
          meta: { waitlistId: w.id, resourceKind, resourceId, date, holdExpiresAt: w.holdExpiresAt },
        }),
        sendActorEmailAlert({
          userId: w.userId,
          studentId: w.studentId,
          subject: `CampusSpace Priority Hold: ${label} is reserved for you (${safeHoldMins} min)`,
          text,
        }),
      ]);
    }));
  }

  return matched;
}

export async function processExpiredWaitlistHolds({ now = new Date() } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  const expiredSlots = await db.mutate('waitlist.json', (records) => {
    const expired = [];
    records.forEach((item) => {
      if (
        item &&
        item.active !== false &&
        item.status === 'notified' &&
        item.holdExpiresAt &&
        Date.parse(item.holdExpiresAt) <= nowMs
      ) {
        item.status = 'expired';
        item.active = false;
        item.expiredAt = nowIso;
        expired.push({ ...item });
      }
    });
    return { changed: expired.length > 0, value: expired };
  });

  if (expiredSlots.length) {
    await Promise.all(expiredSlots.map((item) =>
      notifyWaitlistForFreedSlot({
        resourceKind: item.resourceKind,
        resourceId: item.resourceId,
        date: item.date,
        startTime: item.startTime,
        endTime: item.endTime,
        resourceLabel: item.resourceName || '',
        now: nowDate,
      })
    ));
  }
  return { expiredCount: expiredSlots.length, expired: expiredSlots };
}

export async function findActiveWaitlistHoldConflict({
  resourceKind,
  resourceId,
  date,
  startTime,
  endTime,
  userId = '',
  studentId = '',
  now = new Date(),
}) {
  await processExpiredWaitlistHolds({ now });
  const reqStart = minuteOfDay(startTime);
  const reqEnd = minuteOfDay(endTime);
  if (!resourceId || !date || reqStart === null || reqEnd === null) return null;

  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const rows = await db.read('waitlist.json');
  const activeHold = (Array.isArray(rows) ? rows : []).find((w) => {
    if (!w || w.active === false || w.status !== 'notified') return false;
    if (w.holdExpiresAt && Date.parse(w.holdExpiresAt) <= nowMs) return false;
    if (!waitlistEntryMatchesSlot(w, { resourceKind, resourceId, date, reqStart, reqEnd })) return false;
    const isSameOwner = (userId && w.userId)
      ? w.userId === userId
      : Boolean(studentId && w.studentId === studentId);
    return !isSameOwner;
  });
  return activeHold || null;
}

export async function markWaitlistEntriesClaimed({
  resourceKind,
  resourceId,
  date,
  startTime,
  endTime,
  userId = '',
  studentId = '',
  bookingId = '',
}) {
  const reqStart = minuteOfDay(startTime);
  const reqEnd = minuteOfDay(endTime);
  if (!resourceId || !date || reqStart === null || reqEnd === null) return 0;
  const nowIso = new Date().toISOString();
  return db.mutate('waitlist.json', (records) => {
    let count = 0;
    records.forEach((w) => {
      if (!w || w.active === false) return;
      if (!['waiting', 'notified'].includes(String(w.status || '').toLowerCase())) return;
      const isOwner = (userId && w.userId)
        ? w.userId === userId
        : Boolean(studentId && w.studentId === studentId);
      if (!isOwner) return;
      if (!waitlistEntryMatchesSlot(w, { resourceKind, resourceId, date, reqStart, reqEnd })) return;
      w.status = 'claimed';
      w.active = false;
      w.claimedAt = nowIso;
      if (bookingId) w.claimedBookingId = bookingId;
      count += 1;
    });
    return { changed: count > 0, value: count };
  });
}

export async function checkInBooking({
  kind,
  bookingId,
  actor,
  qrToken = '',
  now = new Date(),
  timeZone = defaultCampusTimeZone(),
}) {
  const cleanKind = kind === 'lab' ? 'lab' : 'classroom';
  const file = cleanKind === 'lab' ? 'lab_bookings.json' : 'classroom_reservations.json';
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const settings = await getCampusSettings();
  const requirePhysicalQrToken = Boolean(settings?.reservations?.requirePhysicalQrToken);
  const providedQr = typeof qrToken === 'string' ? qrToken.trim() : '';

  const outcome = await db.mutate(file, (records) => {
    const target = records.find((r) => r && r.id === bookingId);
    if (!target || target.active === false) {
      return { changed: false, value: { status: 404, body: { message: 'Reservation not found.' } } };
    }
    const isOwner =
      target.userId === actor.userId ||
      target.studentId === actor.userId ||
      (actor.studentId && target.studentId === actor.studentId);
    const isStaff = ['admin', 'teacher'].includes(actor.role);
    if (!isOwner && !isStaff) {
      return { changed: false, value: { status: 403, body: { message: 'You can only check in to your own reservation.' } } };
    }

    const resourceId = cleanKind === 'lab' ? target.labId : target.classroomId;
    if (providedQr) {
      if (!verifyRoomQrToken(cleanKind, resourceId, providedQr)) {
        return { changed: false, value: { status: 403, body: { message: 'Invalid room QR check-in token. Scan the QR poster displayed at the room.' } } };
      }
    } else if (requirePhysicalQrToken && !isStaff) {
      return { changed: false, value: { status: 403, body: { message: 'Physical room QR scan is required to check in. Scan the QR code posted in the room.' } } };
    }

    const st = String(target.status || '').toLowerCase();
    if (!['confirmed', 'approved'].includes(st)) {
      return { changed: false, value: { status: 409, body: { message: `Cannot check in to a ${st || 'inactive'} booking.` } } };
    }
    if (target.checkedInAt) {
      return { changed: false, value: { status: 200, body: { message: 'Already checked in.', booking: target, alreadyCheckedIn: true } } };
    }

    const startMs = campusDateTimeMs(target.date, target.startTime, timeZone);
    const endMs = campusDateTimeMs(target.date, target.endTime, timeZone);
    if (startMs !== null && endMs !== null) {
      if (nowMs < startMs - 30 * 60000) {
        return { changed: false, value: { status: 409, body: { message: 'Check-in opens 30 minutes before the reserved start time.' } } };
      }
      if (nowMs > endMs) {
        return { changed: false, value: { status: 409, body: { message: 'This booking window has already ended.' } } };
      }
    }

    target.checkedInAt = new Date(nowMs).toISOString();
    target.checkedInBy = actor.userId;
    if (providedQr) target.checkedInVia = 'qr_scan';
    return { changed: true, value: { status: 200, body: { message: 'Checked in successfully.', booking: target } } };
  });

  if (outcome.status === 200 && !outcome.body.alreadyCheckedIn) {
    await recordAuditLog({
      actorId: actor.userId,
      actorEmail: actor.email || '',
      actorRole: actor.role || 'student',
      action: 'booking.check_in',
      targetType: cleanKind,
      targetId: bookingId,
      summary: `Checked in to ${cleanKind} booking ${bookingId}${providedQr ? ' (QR verified)' : ''}`,
    });
    publishCampusEvent('floor-status', { reason: 'check_in', bookingId });
  }

  return outcome;
}

export function noShowDeadlineMs(booking, graceMinutes = 15, timeZone = defaultCampusTimeZone()) {
  if (!booking) return null;
  const startMs = campusDateTimeMs(booking.date, booking.startTime, timeZone);
  if (startMs === null) return null;
  const grace = Math.max(1, Math.min(120, Number(graceMinutes ?? 15) || 15));
  return startMs + grace * 60000;
}

function formatMinuteOfDay(totalMinutes) {
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function isBookingOwner(target, actor) {
  return target.userId === actor.userId ||
    target.studentId === actor.userId ||
    (actor.studentId && target.studentId === actor.studentId);
}

export async function extendBooking({
  kind,
  bookingId,
  actor,
  minutes = 30,
  now = new Date(),
  timeZone = defaultCampusTimeZone(),
}) {
  const cleanKind = kind === 'lab' ? 'lab' : 'classroom';
  const file = cleanKind === 'lab' ? 'lab_bookings.json' : 'classroom_reservations.json';
  const addMinutes = Math.max(5, Math.min(120, Number(minutes) || 30));
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  const competitors = (await db.read(file)) || [];
  const outcome = await db.mutate(file, (records) => {
    const target = records.find((r) => r && r.id === bookingId);
    if (!target || target.active === false) {
      return { changed: false, value: { status: 404, body: { message: 'Reservation not found.' } } };
    }
    const isStaff = ['admin', 'teacher'].includes(actor.role);
    if (!isBookingOwner(target, actor) && !isStaff) {
      return { changed: false, value: { status: 403, body: { message: 'You can only extend your own reservation.' } } };
    }
    const st = String(target.status || '').toLowerCase();
    if (!['confirmed', 'approved'].includes(st)) {
      return { changed: false, value: { status: 409, body: { message: `Cannot extend a ${st || 'inactive'} booking.` } } };
    }
    if (Number(target.extensionCount || 0) >= 2) {
      return { changed: false, value: { status: 409, body: { message: 'This booking has reached the maximum of 2 extensions.' } } };
    }
    const endMs = campusDateTimeMs(target.date, target.endTime, timeZone);
    if (endMs !== null && nowMs > endMs) {
      return { changed: false, value: { status: 409, body: { message: 'This booking window has already ended and cannot be extended.' } } };
    }
    const currentEnd = minuteOfDay(target.endTime);
    if (currentEnd === null) {
      return { changed: false, value: { status: 400, body: { message: 'Booking end time is invalid.' } } };
    }
    const newEnd = currentEnd + addMinutes;
    if (newEnd >= 24 * 60) {
      return { changed: false, value: { status: 409, body: { message: 'Extension would cross midnight. Book a new slot after midnight instead.' } } };
    }
    const newEndTime = formatMinuteOfDay(newEnd);
    const conflict = competitors.some((other) => {
      if (!other || other.id === target.id || other.active === false) return false;
      if (!['confirmed', 'approved'].includes(String(other.status || '').toLowerCase())) return false;
      if (other.date !== target.date) return false;
      if (cleanKind === 'lab') {
        if (other.labId !== target.labId || other.computerId !== target.computerId) return false;
      } else if (other.classroomId !== target.classroomId) return false;
      const os = minuteOfDay(other.startTime);
      const oe = minuteOfDay(other.endTime);
      return os !== null && oe !== null && intervalsOverlap(currentEnd, newEnd, os, oe);
    });
    if (conflict) {
      return { changed: false, value: { status: 409, body: { message: 'The extended time overlaps another booking on this resource.' } } };
    }
    target.endTime = newEndTime;
    target.extensionCount = Number(target.extensionCount || 0) + 1;
    target.extendedAt = new Date(nowMs).toISOString();
    target.updatedAt = new Date(nowMs).toISOString();
    return { changed: true, value: { status: 200, body: { message: `Booking extended by ${addMinutes} minutes to ${newEndTime}.`, booking: { ...target } } } };
  });

  if (outcome.status === 200) {
    await recordAuditLog({
      actorId: actor.userId,
      actorEmail: actor.email || '',
      actorRole: actor.role || 'student',
      action: 'booking.extended',
      targetType: cleanKind,
      targetId: bookingId,
      summary: `Extended ${cleanKind} booking ${bookingId} by ${addMinutes} min to ${outcome.body.booking.endTime}`,
    });
    publishCampusEvent('floor-status', { reason: 'booking_extended', bookingId });
  }
  return outcome;
}

export async function releaseBookingEarly({
  kind,
  bookingId,
  actor,
  now = new Date(),
}) {
  const cleanKind = kind === 'lab' ? 'lab' : 'classroom';
  const file = cleanKind === 'lab' ? 'lab_bookings.json' : 'classroom_reservations.json';
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();

  const outcome = await db.mutate(file, (records) => {
    const target = records.find((r) => r && r.id === bookingId);
    if (!target || target.active === false) {
      return { changed: false, value: { status: 404, body: { message: 'Reservation not found.' } } };
    }
    const isStaff = ['admin', 'teacher'].includes(actor.role);
    if (!isBookingOwner(target, actor) && !isStaff) {
      return { changed: false, value: { status: 403, body: { message: 'You can only release your own reservation.' } } };
    }
    const st = String(target.status || '').toLowerCase();
    if (!['confirmed', 'approved', 'pending'].includes(st)) {
      return { changed: false, value: { status: 409, body: { message: `Cannot release a ${st || 'inactive'} booking.` } } };
    }
    target.status = 'released';
    target.active = false;
    target.releasedReason = 'early_release';
    target.releasedAt = nowIso;
    return { changed: true, value: { status: 200, body: { message: 'Room released early. It is available again in Classroom Finder.', booking: { ...target } } } };
  });

  if (outcome.status === 200) {
    const booking = outcome.body.booking;
    await Promise.all([
      notifyWaitlistForFreedSlot({
        resourceKind: cleanKind,
        resourceId: cleanKind === 'lab' ? booking.labId : booking.classroomId,
        date: booking.date,
        startTime: booking.startTime,
        endTime: booking.endTime,
        resourceLabel: booking.labName || '',
        now: nowDate,
      }),
      recordAuditLog({
        actorId: actor.userId,
        actorEmail: actor.email || '',
        actorRole: actor.role || 'student',
        action: 'booking.released_early',
        targetType: cleanKind,
        targetId: bookingId,
        summary: `Released ${cleanKind} booking ${bookingId} early (${booking.date} ${booking.startTime}–${booking.endTime})`,
      }),
    ]);
    publishCampusEvent('floor-status', { reason: 'booking_released_early', bookingId });
  }
  return outcome;
}

export async function releaseExpiredNoShows({
  now = new Date(),
  graceMinutes,
  force = false,
  timeZone = defaultCampusTimeZone(),
} = {}) {
  const settingsRaw = await db.read('settings.json');
  const resSettings = settingsRaw?.reservations || {};
  const nowDate = now instanceof Date ? now : new Date(now);
  await processExpiredWaitlistHolds({ now: nowDate });

  if (!force && !resSettings.autoReleaseNoShows) {
    return { releasedCount: 0, released: [] };
  }
  const grace = Math.max(1, Math.min(120, Number(graceMinutes ?? resSettings.noShowGraceMinutes ?? 15)));
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  const releasedRooms = await db.mutate('classroom_reservations.json', (records) => {
    const freed = [];
    records.forEach((r) => {
      if (!r || r.active === false || r.checkedInAt) return;
      if (String(r.status || '').toLowerCase() !== 'confirmed') return;
      const startMs = campusDateTimeMs(r.date, r.startTime, timeZone);
      if (startMs === null || nowMs < startMs + grace * 60000) return;
      r.status = 'released';
      r.active = false;
      r.releasedReason = 'no_show';
      r.releasedAt = nowIso;
      freed.push({ ...r, kind: 'classroom' });
    });
    return { changed: freed.length > 0, value: freed };
  });

  const releasedLabs = await db.mutate('lab_bookings.json', (records) => {
    const freed = [];
    records.forEach((b) => {
      if (!b || b.active === false || b.checkedInAt) return;
      const st = String(b.status || '').toLowerCase();
      if (!['confirmed', 'approved'].includes(st)) return;
      const startMs = campusDateTimeMs(b.date, b.startTime, timeZone);
      if (startMs === null || nowMs < startMs + grace * 60000) return;
      b.status = 'released';
      b.active = false;
      b.releasedReason = 'no_show';
      b.releasedAt = nowIso;
      freed.push({ ...b, kind: 'lab' });
    });
    return { changed: freed.length > 0, value: freed };
  });

  const allFreed = [...releasedRooms, ...releasedLabs];
  if (allFreed.length) {
    await Promise.all(allFreed.map(async (item) => {
      await pushNotification({
        userId: item.userId || (item.kind === 'classroom' ? item.studentId : ''),
        studentId: item.studentId,
        type: 'no_show_released',
        title: 'Reservation released (no check-in)',
        message: `Your reservation on ${item.date} (${item.startTime}–${item.endTime}) was automatically released after ${grace} minutes without QR check-in.`,
        meta: { bookingId: item.id, kind: item.kind },
      });
      await notifyWaitlistForFreedSlot({
        resourceKind: item.kind,
        resourceId: item.kind === 'lab' ? item.labId : item.classroomId,
        date: item.date,
        startTime: item.startTime,
        endTime: item.endTime,
        resourceLabel: item.labName || '',
        now: nowDate,
      });
    }));

    await recordAuditLog({
      actorId: 'system',
      actorEmail: 'system',
      actorRole: 'system',
      action: 'no_show.sweep',
      targetType: 'reservations',
      summary: `Auto-released ${allFreed.length} unchecked booking(s) past ${grace}-minute grace period.`,
    });
    publishCampusEvent('floor-status', { reason: 'no_show_release', releasedCount: allFreed.length });
  }

  return { releasedCount: allFreed.length, released: allFreed };
}
