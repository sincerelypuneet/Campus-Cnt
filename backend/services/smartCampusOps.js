// backend/services/smartCampusOps.js — QR check-in, no-show release, waitlist, blackouts, and event expansion

import db from '../db.js';
import { isValidDateKey, minuteOfDay } from './classroomAvailability.js';
import { publishCampusEvent } from './eventBus.js';
import { recordAuditLog } from './auditService.js';
import {
  findActiveBlackoutForDate,
  pushNotification,
  sendActorEmailAlert,
} from './policyAndNotifications.js';

export { findActiveBlackoutForDate as findActiveBlackout };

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

function localTimestampForSlot(dateKey, hhmm) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  const tParts = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!parts || !tParts) return null;
  return new Date(
    Number(parts[1]),
    Number(parts[2]) - 1,
    Number(parts[3]),
    Number(tParts[1]),
    Number(tParts[2]),
    0,
    0
  ).getTime();
}

export async function notifyWaitlistForFreedSlot({
  resourceKind,
  resourceId,
  date,
  startTime,
  endTime,
  resourceLabel = '',
}) {
  const reqStart = minuteOfDay(startTime);
  const reqEnd = minuteOfDay(endTime);
  if (!resourceId || !date || reqStart === null || reqEnd === null) return [];

  const matched = await db.mutate('waitlist.json', (records) => {
    const notified = [];
    const nowIso = new Date().toISOString();
    records.forEach((item) => {
      if (!item || item.active === false || item.status !== 'waiting') return;
      if (item.resourceKind !== resourceKind || item.resourceId !== resourceId || item.date !== date) return;
      const ws = minuteOfDay(item.startTime);
      const we = minuteOfDay(item.endTime);
      if (ws !== null && we !== null && intervalsOverlap(reqStart, reqEnd, ws, we)) {
        item.status = 'notified';
        item.notifiedAt = nowIso;
        notified.push({ ...item });
      }
    });
    return { changed: notified.length > 0, value: notified };
  });

  if (matched.length) {
    await Promise.all(matched.map((w) => {
      const label = resourceLabel || w.resourceName || (resourceKind === 'lab' ? 'Computer Lab' : 'Classroom');
      const text = `${label} opened up on ${date} (${w.startTime}–${w.endTime}). Reserve now before another student books it.`;
      return Promise.all([
        pushNotification({
          userId: w.userId,
          studentId: w.studentId,
          type: 'waitlist_opened',
          title: 'Waitlisted resource is now available',
          message: text,
          meta: { waitlistId: w.id, resourceKind, resourceId, date },
        }),
        sendActorEmailAlert({
          userId: w.userId,
          studentId: w.studentId,
          subject: `CampusSpace Alert: ${label} is now open`,
          text,
        }),
      ]);
    }));
  }

  return matched;
}

export async function checkInBooking({ kind, bookingId, actor, now = new Date() }) {
  const cleanKind = kind === 'lab' ? 'lab' : 'classroom';
  const file = cleanKind === 'lab' ? 'lab_bookings.json' : 'classroom_reservations.json';
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  const outcome = await db.mutate(file, (records) => {
    const target = records.find((r) => r && r.id === bookingId);
    if (!target || target.active === false) {
      return { changed: false, value: { status: 404, body: { message: 'Reservation not found.' } } };
    }
    const isOwner =
      target.userId === actor.userId ||
      target.studentId === actor.userId ||
      (actor.studentId && target.studentId === actor.studentId);
    if (!isOwner && !['admin', 'teacher'].includes(actor.role)) {
      return { changed: false, value: { status: 403, body: { message: 'You can only check in to your own reservation.' } } };
    }
    const st = String(target.status || '').toLowerCase();
    if (!['confirmed', 'approved'].includes(st)) {
      return { changed: false, value: { status: 409, body: { message: `Cannot check in to a ${st || 'inactive'} booking.` } } };
    }
    if (target.checkedInAt) {
      return { changed: false, value: { status: 200, body: { message: 'Already checked in.', booking: target, alreadyCheckedIn: true } } };
    }

    const startMs = localTimestampForSlot(target.date, target.startTime);
    const endMs = localTimestampForSlot(target.date, target.endTime);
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
      summary: `Checked in to ${cleanKind} booking ${bookingId}`,
    });
    publishCampusEvent('floor-status', { reason: 'check_in', bookingId });
  }

  return outcome;
}

export async function releaseExpiredNoShows({ now = new Date(), graceMinutes, force = false } = {}) {
  const settingsRaw = await db.read('settings.json');
  const resSettings = settingsRaw?.reservations || {};
  if (!force && !resSettings.autoReleaseNoShows) {
    return { releasedCount: 0, released: [] };
  }
  const grace = Math.max(1, Math.min(120, Number(graceMinutes ?? resSettings.noShowGraceMinutes ?? 15)));
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  const releasedRooms = await db.mutate('classroom_reservations.json', (records) => {
    const freed = [];
    records.forEach((r) => {
      if (!r || r.active === false || r.checkedInAt) return;
      if (String(r.status || '').toLowerCase() !== 'confirmed') return;
      const startMs = localTimestampForSlot(r.date, r.startTime);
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
      const startMs = localTimestampForSlot(b.date, b.startTime);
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
