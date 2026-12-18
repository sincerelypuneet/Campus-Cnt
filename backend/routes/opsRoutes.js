// backend/routes/opsRoutes.js — Realtime SSE, QR Check-In, No-Show Release, Waitlist, Issues, Events, Blackouts, Room-Swap & Audit Logs

import crypto from 'node:crypto';
import express from 'express';
import db from '../db.js';
import { getEnvVar } from '../runtimeEnv.js';
import {
  findAvailableClassrooms,
  isValidDateKey,
  minuteOfDay,
  reservationOverlaps,
} from '../services/classroomAvailability.js';
import {
  getMaintenanceStatus,
  maintenanceOverlapsWithExisting,
  validateMaintenanceInput,
} from '../services/labMaintenance.js';
import {
  findActiveBlackoutForDate,
  checkStudentBookingPolicy,
  notificationMatchesActor,
  pushNotification,
  sendActorEmailAlert,
} from '../services/policyAndNotifications.js';
import {
  isComputerLabBooking,
  reservationConflicts,
} from '../services/computerLabs.js';
import { isComputerUnderMaintenance, isLabUnderMaintenance } from '../services/labMaintenance.js';
import { publishCampusEvent, readEventSyncState, subscribeEventStream } from '../services/eventBus.js';
import { listAuditLogs, recordAuditLog } from '../services/auditService.js';
import {
  checkInBooking,
  extendBooking,
  releaseBookingEarly,
  enumerateDateRange,
  expandApprovedEventsToReservations,
  intervalsOverlap,
  markWaitlistEntriesClaimed,
  notifyWaitlistForFreedSlot,
  processExpiredWaitlistHolds,
  releaseExpiredNoShows,
} from '../services/smartCampusOps.js';
import {
  applyTimetableOverridesForDate,
  validateTimetableOverrideInput,
} from '../services/timetableOverrides.js';

function sanitizeText(value, maxLen = 200) {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : '';
}

function buildCombinedClassroomMaintenance(classroomMaintenance = [], generalMaintenance = []) {
  return [
    ...(Array.isArray(classroomMaintenance) ? classroomMaintenance : []),
    ...(Array.isArray(generalMaintenance) ? generalMaintenance.filter((m) => m && m.type === 'classroom') : []),
  ];
}

export function createOpsRouter({
  authenticate,
  requireRole,
  handleAsync,
  localDateKey,
  findTimetableConflict,
  resolveActor,
}) {
  const router = express.Router();

  // ---------- 1. Real-Time Server-Sent Events Stream ----------
  router.get('/events', authenticate, handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    subscribeEventStream(req, res, actor, notificationMatchesActor);
  }));

  router.get('/events/version', authenticate, handleAsync(async (req, res) => {
    res.json(await readEventSyncState());
  }));

  // ---------- 2. QR Code Check-In & No-Show Auto-Release ----------
  router.post('/bookings/check-in', authenticate, handleAsync(async (req, res) => {
    const { kind = 'classroom', bookingId, qrToken = '' } = req.body || {};
    if (typeof bookingId !== 'string' || !bookingId.trim()) {
      return res.status(400).json({ message: 'Provide a valid bookingId.' });
    }
    if (!['classroom', 'lab'].includes(kind)) {
      return res.status(400).json({ message: 'Booking kind must be classroom or lab.' });
    }
    const actor = await resolveActor(req);
    const outcome = await checkInBooking({
      kind,
      bookingId: bookingId.trim(),
      actor: { ...actor, email: req.user.email },
      qrToken: typeof qrToken === 'string' ? qrToken.trim() : '',
    });
    res.status(outcome.status).json(outcome.body);
  }));

  router.post('/bookings/:id/extend', authenticate, handleAsync(async (req, res) => {
    const kind = req.body?.kind === 'lab' ? 'lab' : 'classroom';
    const actor = await resolveActor(req);
    const outcome = await extendBooking({
      kind,
      bookingId: req.params.id,
      actor: { ...actor, email: req.user.email },
      minutes: req.body?.minutes !== undefined ? Number(req.body.minutes) : 30,
    });
    res.status(outcome.status).json(outcome.body);
  }));

  router.post('/bookings/:id/release', authenticate, handleAsync(async (req, res) => {
    const kind = req.body?.kind === 'lab' ? 'lab' : 'classroom';
    const actor = await resolveActor(req);
    const outcome = await releaseBookingEarly({
      kind,
      bookingId: req.params.id,
      actor: { ...actor, email: req.user.email },
    });
    res.status(outcome.status).json(outcome.body);
  }));

  router.post('/admin/no-shows/sweep', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const { graceMinutes, force = true } = req.body || {};
    const outcome = await releaseExpiredNoShows({
      graceMinutes: graceMinutes !== undefined ? Number(graceMinutes) : undefined,
      force: Boolean(force),
    });
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'no_show.manual_sweep',
      targetType: 'reservations',
      summary: `Admin triggered no-show sweep: ${outcome.releasedCount} reservation(s) released.`,
    });
    res.json(outcome);
  }));

  async function handleCronNoShowSweep(req, res) {
    const configuredSecret = getEnvVar('CRON_SECRET').trim();
    if (configuredSecret.length < 16) {
      return res.status(503).json({ message: 'CRON_SECRET (>= 16 chars) is not configured.' });
    }
    const authHeader = String(req.headers.authorization || '');
    const expected = `Bearer ${configuredSecret}`;
    const actualBuf = Buffer.from(authHeader);
    const expectedBuf = Buffer.from(expected);
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return res.status(401).json({ message: 'Invalid cron authorization.' });
    }
    const outcome = await releaseExpiredNoShows({ force: false });
    if (outcome.releasedCount > 0) {
      await recordAuditLog({
        actorId: 'system-cron',
        actorEmail: 'cron@campusspace.local',
        actorRole: 'system',
        action: 'no_show.cron_sweep',
        targetType: 'reservations',
        summary: `Scheduled cron sweep released ${outcome.releasedCount} no-show reservation(s).`,
      });
    }
    return res.json({ ok: true, ...outcome });
  }

  router.post('/cron/no-shows-sweep', handleAsync(handleCronNoShowSweep));
  router.get('/cron/no-shows-sweep', handleAsync(handleCronNoShowSweep));

  // ---------- 3. Resource Waitlist ----------
  router.get('/student/waitlist', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    await processExpiredWaitlistHolds();
    const actor = await resolveActor(req);
    const rows = await db.read('waitlist.json');
    const items = (Array.isArray(rows) ? rows : [])
      .filter((w) => w && w.active !== false && (w.userId === actor.userId || (actor.studentId && w.studentId === actor.studentId)))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ waitlist: items });
  }));

  router.post('/student/waitlist', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const { resourceKind = 'classroom', resourceId, date, startTime, endTime, note = '' } = req.body || {};
    if (!['classroom', 'lab'].includes(resourceKind)) {
      return res.status(400).json({ message: 'resourceKind must be classroom or lab.' });
    }
    if (typeof resourceId !== 'string' || !resourceId.trim()) {
      return res.status(400).json({ message: 'Select a valid resourceId.' });
    }
    const today = localDateKey(new Date());
    if (!isValidDateKey(date) || date < today) {
      return res.status(400).json({ message: 'Choose a valid waitlist date that is today or later.' });
    }
    const sMin = minuteOfDay(startTime);
    const eMin = minuteOfDay(endTime);
    if (sMin === null || eMin === null || eMin <= sMin) {
      return res.status(400).json({ message: 'Enter valid 24-hour times with end time after start time.' });
    }

    const [classrooms, labs] = await Promise.all([
      db.read('classrooms.json'),
      db.read('laboratories.json'),
    ]);
    const target = resourceKind === 'lab'
      ? (labs || []).find((l) => l && l.id === resourceId && l.active !== false)
      : (classrooms || []).find((c) => c && c.id === resourceId && c.active !== false);
    if (!target) {
      return res.status(404).json({ message: `${resourceKind === 'lab' ? 'Laboratory' : 'Classroom'} not found.` });
    }

    const resourceName = target.name || target.roomNumber || 'Campus Resource';
    const candidate = {
      resourceKind,
      resourceId,
      resourceName,
      building: target.building || '',
      userId: actor.userId,
      studentId: actor.studentId,
      email: req.user.email,
      date,
      startTime,
      endTime,
      note: sanitizeText(note, 250),
      status: 'waiting',
      active: true,
      createdAt: new Date().toISOString(),
    };

    const result = await db.addIf('waitlist.json', candidate, (existing) => {
      if (!existing || existing.active === false || existing.status !== 'waiting') return false;
      if (existing.userId !== actor.userId || existing.resourceKind !== resourceKind || existing.resourceId !== resourceId || existing.date !== date) {
        return false;
      }
      const es = minuteOfDay(existing.startTime);
      const ee = minuteOfDay(existing.endTime);
      return es !== null && ee !== null && intervalsOverlap(sMin, eMin, es, ee);
    });

    if (!result.inserted) {
      return res.status(409).json({ message: 'You are already on the waitlist for an overlapping slot on that resource.' });
    }
    res.status(201).json({ entry: result.record, message: `Added to waitlist for ${resourceName}.` });
  }));

  router.post('/student/waitlist/:id/claim', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    await processExpiredWaitlistHolds();
    const actor = await resolveActor(req);
    const entry = await db.getById('waitlist.json', req.params.id);
    if (!entry || entry.active === false || !(entry.userId === actor.userId || (actor.studentId && entry.studentId === actor.studentId))) {
      return res.status(404).json({ message: 'Waitlist entry not found.' });
    }
    if (entry.status !== 'notified') {
      return res.status(409).json({ message: `This waitlist entry is "${entry.status}" and is not currently holding an open slot.` });
    }
    if (entry.holdExpiresAt && Date.parse(entry.holdExpiresAt) <= Date.now()) {
      await processExpiredWaitlistHolds();
      return res.status(409).json({ message: 'Your 10-minute priority hold has expired and moved to the next student in queue.' });
    }

    const today = localDateKey(new Date());
    const policy = await checkStudentBookingPolicy({
      resourceKind: entry.resourceKind === 'lab' ? 'lab' : 'classroom',
      date: entry.date,
      startTime: entry.startTime,
      endTime: entry.endTime,
      userId: req.user.id,
      studentId: actor.studentId,
      todayKey: today,
    });
    if (!policy.allowed) {
      return res.status(policy.status).json({ message: policy.message });
    }

    if (entry.resourceKind === 'lab') {
      const [labs, maintenance] = await Promise.all([
        db.read('laboratories.json'),
        db.read('maintenance.json'),
      ]);
      const lab = (labs || []).find((l) => l && l.id === entry.resourceId && l.active !== false);
      if (!lab) return res.status(404).json({ message: 'Laboratory not found.' });
      const slot = { date: entry.date, startTime: entry.startTime, endTime: entry.endTime };
      if (isLabUnderMaintenance(lab.id, slot, maintenance)) {
        return res.status(409).json({ message: 'Laboratory is currently under maintenance for this slot.' });
      }
      const pcs = (Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [])
        .filter((p) => p && p.active !== false);
      const requestedComputerId = typeof req.body?.computerId === 'string' ? req.body.computerId.trim() : '';
      const candidatePcs = requestedComputerId ? pcs.filter((p) => p.id === requestedComputerId) : pcs;
      const allBookings = await db.read('lab_bookings.json');
      const freePc = candidatePcs.find((pc) =>
        !isComputerUnderMaintenance(pc.id, lab.id, slot, maintenance) &&
        !(allBookings || []).some((b) => isComputerLabBooking(b) && reservationConflicts(b, { ...slot, labId: lab.id, computerId: pc.id }))
      );
      if (!freePc) {
        return res.status(409).json({ message: 'No workstation is free in that lab for the waitlisted slot.' });
      }
      const newBooking = {
        labId: lab.id,
        labName: lab.name || entry.resourceName || 'Computer laboratory',
        category: lab.category || lab.type || 'LPC',
        computerId: freePc.id,
        computerName: freePc.name || freePc.label || 'Computer',
        userId: req.user.id,
        studentId: actor.studentId,
        studentName: req.user.email,
        date: entry.date,
        startTime: entry.startTime,
        endTime: entry.endTime,
        status: (lab.category || lab.type || 'LPC') === 'HPC' ? 'pending' : 'confirmed',
        claimedFromWaitlistId: entry.id,
        createdAt: new Date().toISOString(),
      };
      const added = await db.addIf(
        'lab_bookings.json',
        newBooking,
        (existing) => isComputerLabBooking(existing) && reservationConflicts(existing, newBooking)
      );
      if (!added.inserted) {
        return res.status(409).json({ message: 'Workstation was just reserved before your claim completed.' });
      }
      await markWaitlistEntriesClaimed({
        resourceKind: 'lab',
        resourceId: lab.id,
        date: entry.date,
        startTime: entry.startTime,
        endTime: entry.endTime,
        userId: req.user.id,
        studentId: actor.studentId,
        bookingId: added.record.id,
      });
      await pushNotification({
        userId: req.user.id,
        studentId: actor.studentId,
        type: 'lab_booking',
        title: 'Waitlist slot claimed',
        message: `Confirmed ${freePc.name || 'PC'} in ${lab.name} on ${entry.date} (${entry.startTime}–${entry.endTime}).`,
        meta: { bookingId: added.record.id, labId: lab.id },
      });
      publishCampusEvent('floor-status', { reason: 'waitlist_claimed', labId: lab.id });
      return res.status(201).json({ booking: added.record, waitlistId: entry.id, message: 'Priority hold claimed!' });
    }

    const [rooms, rawTimetable, timetableOverrides, classroomMaintenance, generalMaintenance, eventRequests, blackouts] = await Promise.all([
      db.read('classrooms.json'),
      db.read('timetable.json'),
      db.read('timetable_overrides.json'),
      db.read('classroom_maintenance.json'),
      db.read('maintenance.json'),
      db.read('event_requests.json'),
      db.read('blackouts.json'),
    ]);
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${entry.date}T00:00:00.000Z`));
    const pauseClasses = Boolean(findActiveBlackoutForDate(entry.date, blackouts, { requireClassPause: true }));
    const effectiveTimetable = pauseClasses ? [] : applyTimetableOverridesForDate(rawTimetable, timetableOverrides, entry.date);
    const available = findAvailableClassrooms({
      rooms,
      timetable: effectiveTimetable,
      reservations: expandApprovedEventsToReservations(eventRequests),
      maintenance: buildCombinedClassroomMaintenance(classroomMaintenance, generalMaintenance),
      date: entry.date,
      weekday,
      startTime: entry.startTime,
      endTime: entry.endTime,
      minCapacity: 1,
    }).some((r) => r.id === entry.resourceId);

    if (!available) {
      return res.status(409).json({ message: 'This classroom slot is no longer available.' });
    }

    const reservation = {
      classroomId: entry.resourceId,
      studentId: req.user.id,
      date: entry.date,
      startTime: entry.startTime,
      endTime: entry.endTime,
      status: 'confirmed',
      claimedFromWaitlistId: entry.id,
      createdAt: new Date().toISOString(),
    };
    const result = await db.addIf(
      'classroom_reservations.json',
      reservation,
      (existing) => reservationOverlaps(existing, { ...reservation, weekday })
    );
    if (!result.inserted) {
      return res.status(409).json({ message: 'Another reservation already holds that classroom slot.' });
    }

    await markWaitlistEntriesClaimed({
      resourceKind: 'classroom',
      resourceId: entry.resourceId,
      date: entry.date,
      startTime: entry.startTime,
      endTime: entry.endTime,
      userId: req.user.id,
      studentId: actor.studentId,
      bookingId: result.record.id,
    });
    const room = (rooms || []).find((r) => r.id === entry.resourceId);
    const roomLabel = room?.name || room?.roomNumber || entry.resourceName || 'Classroom';
    await pushNotification({
      userId: req.user.id,
      studentId: actor.studentId,
      type: 'classroom_booking',
      title: 'Waitlist slot claimed',
      message: `Confirmed ${roomLabel} on ${entry.date} (${entry.startTime}–${entry.endTime}).`,
      meta: { reservationId: result.record.id, classroomId: entry.resourceId },
    });
    publishCampusEvent('floor-status', { reason: 'waitlist_claimed', classroomId: entry.resourceId });
    return res.status(201).json({ reservation: result.record, waitlistId: entry.id, message: `Claimed ${roomLabel}!` });
  }));

  router.post('/student/waitlist/:id/decline', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const outcome = await db.mutate('waitlist.json', (records) => {
      const target = records.find((w) =>
        w && w.id === req.params.id &&
        (w.userId === actor.userId || (actor.studentId && w.studentId === actor.studentId))
      );
      if (!target || target.active === false) {
        return { changed: false, value: { status: 404, body: { message: 'Waitlist entry not found.' } } };
      }
      const wasHolding = target.status === 'notified';
      target.active = false;
      target.status = 'declined';
      target.declinedAt = new Date().toISOString();
      return { changed: true, value: { status: 200, wasHolding, entry: { ...target }, body: { message: 'Waitlist priority hold declined.' } } };
    });
    if (outcome.status === 200 && outcome.wasHolding) {
      await notifyWaitlistForFreedSlot({
        resourceKind: outcome.entry.resourceKind,
        resourceId: outcome.entry.resourceId,
        date: outcome.entry.date,
        startTime: outcome.entry.startTime,
        endTime: outcome.entry.endTime,
        resourceLabel: outcome.entry.resourceName || '',
      });
    }
    res.status(outcome.status).json(outcome.body);
  }));

  router.delete('/student/waitlist/:id', authenticate, requireRole('student'), handleAsync(async (req, res) => {
    const actor = await resolveActor(req);
    const outcome = await db.mutate('waitlist.json', (records) => {
      const target = records.find((w) =>
        w && w.id === req.params.id &&
        (w.userId === actor.userId || (actor.studentId && w.studentId === actor.studentId))
      );
      if (!target || target.active === false) {
        return { changed: false, value: { status: 404, body: { message: 'Waitlist entry not found.' } } };
      }
      const wasHolding = target.status === 'notified';
      target.active = false;
      target.status = 'cancelled';
      target.cancelledAt = new Date().toISOString();
      return { changed: true, value: { status: 200, wasHolding, entry: { ...target }, body: { message: 'Removed from waitlist.' } } };
    });
    if (outcome.status === 200 && outcome.wasHolding) {
      await notifyWaitlistForFreedSlot({
        resourceKind: outcome.entry.resourceKind,
        resourceId: outcome.entry.resourceId,
        date: outcome.entry.date,
        startTime: outcome.entry.startTime,
        endTime: outcome.entry.endTime,
        resourceLabel: outcome.entry.resourceName || '',
      });
    }
    res.status(outcome.status).json(outcome.body);
  }));

  // ---------- 4. Facility & Equipment Issue Ticketing ----------
  router.get('/issues/mine', authenticate, handleAsync(async (req, res) => {
    const issues = await db.read('issues.json');
    const items = (Array.isArray(issues) ? issues : [])
      .filter((item) => item && item.active !== false && item.reporterUserId === req.user.id)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ issues: items });
  }));

  router.post('/issues', authenticate, handleAsync(async (req, res) => {
    const {
      resourceKind = 'classroom',
      resourceId = '',
      computerId = '',
      category = 'equipment',
      severity = 'medium',
      title,
      description,
    } = req.body || {};

    const cleanTitle = sanitizeText(title, 140);
    const cleanDesc = sanitizeText(description, 1000);
    if (!cleanTitle) return res.status(400).json({ message: 'Enter an issue title up to 140 characters.' });
    if (!cleanDesc) return res.status(400).json({ message: 'Describe the facility or equipment issue.' });
    const cleanKind = ['classroom', 'lab', 'computer', 'other'].includes(resourceKind) ? resourceKind : 'other';
    const cleanSeverity = ['low', 'medium', 'high'].includes(String(severity).toLowerCase()) ? String(severity).toLowerCase() : 'medium';

    let resourceName = '';
    let building = '';
    if (resourceId) {
      const [classrooms, labs] = await Promise.all([db.read('classrooms.json'), db.read('laboratories.json')]);
      if (cleanKind === 'classroom') {
        const room = (classrooms || []).find((c) => c && c.id === resourceId);
        resourceName = room?.name || room?.roomNumber || '';
        building = room?.building || '';
      } else if (cleanKind === 'lab' || cleanKind === 'computer') {
        const lab = (labs || []).find((l) => l && l.id === resourceId);
        resourceName = lab?.name || '';
        building = lab?.building || '';
      }
    }

    const record = await db.add('issues.json', {
      resourceKind: cleanKind,
      resourceId: sanitizeText(resourceId, 120),
      resourceName,
      building,
      computerId: sanitizeText(computerId, 120),
      category: sanitizeText(category, 60) || 'equipment',
      severity: cleanSeverity,
      title: cleanTitle,
      description: cleanDesc,
      status: 'open',
      reporterUserId: req.user.id,
      reporterEmail: req.user.email,
      reporterRole: req.user.role,
      active: true,
      createdAt: new Date().toISOString(),
    });

    await Promise.all([
      pushNotification({
        targetRole: 'admin',
        type: 'issue_reported',
        title: `[${cleanSeverity.toUpperCase()}] Issue: ${cleanTitle}`,
        message: `${req.user.email} reported an issue${resourceName ? ` for ${resourceName}` : ''}: ${cleanDesc}`,
        meta: { issueId: record.id, resourceId: record.resourceId },
      }),
      recordAuditLog({
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'issue.created',
        targetType: cleanKind,
        targetId: record.id,
        summary: `Reported issue "${cleanTitle}" (${cleanSeverity})`,
      }),
    ]);
    publishCampusEvent('issues', { action: 'created', issue: record });

    res.status(201).json({ issue: record, message: 'Issue ticket submitted to Campus Admin.' });
  }));

  router.get('/admin/issues', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const statusFilter = sanitizeText(req.query.status, 40).toLowerCase();
    const severityFilter = sanitizeText(req.query.severity, 40).toLowerCase();
    const issues = await db.read('issues.json');
    const filtered = (Array.isArray(issues) ? issues : [])
      .filter((item) => {
        if (!item || item.active === false) return false;
        if (statusFilter && statusFilter !== 'all' && String(item.status || '').toLowerCase() !== statusFilter) return false;
        if (severityFilter && severityFilter !== 'all' && String(item.severity || '').toLowerCase() !== severityFilter) return false;
        return true;
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ issues: filtered });
  }));

  router.patch('/admin/issues/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const existing = await db.getById('issues.json', req.params.id);
    if (!existing || existing.active === false) {
      return res.status(404).json({ message: 'Issue ticket not found.' });
    }
    const {
      status = existing.status,
      resolutionNote = '',
      createMaintenance = false,
      date,
      startTime,
      endTime,
    } = req.body || {};
    const nextStatus = ['open', 'in_progress', 'resolved', 'dismissed'].includes(status) ? status : null;
    if (!nextStatus) {
      return res.status(400).json({ message: 'Status must be open, in_progress, resolved, or dismissed.' });
    }

    let createdMaintenanceId = existing.maintenanceId || '';
    if (createMaintenance) {
      if (!existing.resourceId || !['classroom', 'lab', 'computer'].includes(existing.resourceKind)) {
        return res.status(400).json({ message: 'This ticket is not linked to a specific classroom or lab resource.' });
      }
      const maintType = existing.resourceKind === 'classroom' ? 'classroom' : 'lab';
      const maintValidation = validateMaintenanceInput({
        type: maintType,
        classroomId: maintType === 'classroom' ? existing.resourceId : undefined,
        labId: maintType === 'lab' ? existing.resourceId : undefined,
        computerId: existing.computerId || undefined,
        date,
        startTime,
        endTime,
        reason: existing.title,
        description: resolutionNote || existing.description,
      });
      if (maintValidation.error) {
        return res.status(400).json({ message: maintValidation.error });
      }

      const maintData = {
        ...maintValidation.value,
        createdBy: req.user.id,
        createdAt: new Date().toISOString(),
        status: 'scheduled',
        active: true,
        sourceIssueId: existing.id,
      };
      const addRes = await db.addIf('maintenance.json', maintData, (m) => {
        if (!m || m.active === false) return false;
        const st = getMaintenanceStatus(m, new Date());
        if (st === 'cancelled' || st === 'completed') return false;
        return maintenanceOverlapsWithExisting(maintData, [m]);
      });
      if (!addRes.inserted) {
        return res.status(409).json({ message: 'Maintenance overlaps an existing maintenance window on that resource.' });
      }
      createdMaintenanceId = addRes.record.id;
      publishCampusEvent('floor-status', { reason: 'maintenance_created', maintenanceId: createdMaintenanceId });
    }

    const updated = await db.update('issues.json', existing.id, {
      status: nextStatus,
      resolutionNote: sanitizeText(resolutionNote, 500),
      maintenanceId: createdMaintenanceId,
      resolvedAt: ['resolved', 'dismissed'].includes(nextStatus) ? new Date().toISOString() : null,
      updatedBy: req.user.id,
      updatedAt: new Date().toISOString(),
    });

    await Promise.all([
      pushNotification({
        userId: existing.reporterUserId,
        type: 'issue_updated',
        title: `Issue ticket ${nextStatus.replace('_', ' ')}: ${existing.title}`,
        message: `${resolutionNote ? `${resolutionNote} ` : ''}${createdMaintenanceId ? 'A maintenance window was scheduled.' : ''}`.trim() || `Status updated to ${nextStatus}.`,
        meta: { issueId: existing.id, maintenanceId: createdMaintenanceId },
      }),
      recordAuditLog({
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'issue.updated',
        targetType: 'issue',
        targetId: existing.id,
        summary: `Issue "${existing.title}" updated to ${nextStatus}${createdMaintenanceId ? ' + maintenance scheduled' : ''}`,
      }),
    ]);
    publishCampusEvent('issues', { action: 'updated', issue: updated });

    res.json({ issue: updated, maintenanceId: createdMaintenanceId || null });
  }));

  // ---------- 5. Academic Holidays & Exam Blackout Calendar ----------
  router.get('/blackouts', authenticate, handleAsync(async (req, res) => {
    const blackouts = await db.read('blackouts.json');
    const items = (Array.isArray(blackouts) ? blackouts : [])
      .filter((b) => b && b.active !== false)
      .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
    res.json({ blackouts: items });
  }));

  router.post('/admin/blackouts', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const {
      title,
      kind = 'holiday',
      startDate,
      endDate,
      blockStudentBookings = true,
      pauseRegularClasses = true,
      notes = '',
      building = '',
      mode = '',
    } = req.body || {};

    const cleanTitle = sanitizeText(title, 120);
    const cleanKind = ['holiday', 'exam', 'fest', 'maintenance_block'].includes(kind) ? kind : 'holiday';
    const cleanBuilding = sanitizeText(building, 120);
    const cleanMode = ['exam', 'fest'].includes(String(mode).toLowerCase()) ? String(mode).toLowerCase() : '';
    if (!cleanTitle) return res.status(400).json({ message: 'Enter a blackout/holiday title.' });
    if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || endDate < startDate) {
      return res.status(400).json({ message: 'Enter valid startDate and endDate (YYYY-MM-DD).' });
    }

    const record = await db.add('blackouts.json', {
      title: cleanTitle,
      kind: cleanKind,
      ...(cleanMode ? { mode: cleanMode } : {}),
      ...(cleanBuilding ? { building: cleanBuilding } : {}),
      startDate,
      endDate,
      blockStudentBookings: Boolean(blockStudentBookings),
      pauseRegularClasses: Boolean(pauseRegularClasses),
      notes: sanitizeText(notes, 400),
      createdBy: req.user.id,
      active: true,
      createdAt: new Date().toISOString(),
    });

    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'blackout.created',
      targetType: 'blackout',
      targetId: record.id,
      summary: `Created ${cleanKind} "${cleanTitle}" (${startDate} to ${endDate})`,
    });
    publishCampusEvent('blackouts', { action: 'created', blackout: record });
    publishCampusEvent('floor-status', { reason: 'blackout_created' });

    res.status(201).json({ blackout: record });
  }));

  router.post('/admin/building-modes', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const { building = '', mode = 'exam', startDate, endDate, title = '', notes = '' } = req.body || {};
    const cleanBuilding = sanitizeText(building, 120);
    const cleanMode = ['exam', 'fest'].includes(String(mode).toLowerCase()) ? String(mode).toLowerCase() : 'exam';
    if (!cleanBuilding) return res.status(400).json({ message: 'Select a building for Exam/Fest Mode.' });
    const today = localDateKey(new Date());
    const cleanStart = isValidDateKey(startDate) ? startDate : today;
    const cleanEnd = isValidDateKey(endDate) ? endDate : cleanStart;
    if (cleanEnd < cleanStart) return res.status(400).json({ message: 'End date must be on or after start date.' });
    const cleanTitle = sanitizeText(title, 120) || `${cleanBuilding} ${cleanMode === 'exam' ? 'Exam Mode' : 'Fest Mode'}`;

    const [rooms, labs] = await Promise.all([db.read('classrooms.json'), db.read('laboratories.json')]);
    const knownBuildings = new Set([...(rooms || []), ...(labs || [])].map((r) => String(r?.building || '').trim()).filter(Boolean));
    if (knownBuildings.size && ![...knownBuildings].some((b) => b.toLowerCase() === cleanBuilding.toLowerCase())) {
      return res.status(400).json({ message: `Building "${cleanBuilding}" was not found. Choose an existing campus building.` });
    }
    const canonicalBuilding = [...knownBuildings].find((b) => b.toLowerCase() === cleanBuilding.toLowerCase()) || cleanBuilding;

    const record = await db.add('blackouts.json', {
      title: cleanTitle,
      kind: cleanMode === 'exam' ? 'exam' : 'fest',
      mode: cleanMode,
      building: canonicalBuilding,
      startDate: cleanStart,
      endDate: cleanEnd,
      blockStudentBookings: true,
      pauseRegularClasses: cleanMode === 'exam',
      notes: sanitizeText(notes, 400),
      createdBy: req.user.id,
      active: true,
      createdAt: new Date().toISOString(),
    });

    const [reservations, labBookings] = await Promise.all([
      db.read('classroom_reservations.json'),
      db.read('lab_bookings.json'),
    ]);
    const roomBuilding = new Map((rooms || []).map((r) => [r.id, String(r.building || '')]));
    const labBuilding = new Map((labs || []).map((l) => [l.id, String(l.building || '')]));
    const affected = [];
    (reservations || []).forEach((r) => {
      if (!r || r.active === false) return;
      if (!['confirmed', 'approved'].includes(String(r.status || '').toLowerCase())) return;
      if (r.date < cleanStart || r.date > cleanEnd) return;
      if (roomBuilding.get(r.classroomId)?.toLowerCase() !== canonicalBuilding.toLowerCase()) return;
      affected.push({ kind: 'classroom', booking: r, label: r.roomName || r.roomNumber || 'Classroom' });
    });
    (labBookings || []).forEach((b) => {
      if (!b || b.active === false) return;
      if (!['confirmed', 'approved', 'pending'].includes(String(b.status || '').toLowerCase())) return;
      if (b.date < cleanStart || b.date > cleanEnd) return;
      if (labBuilding.get(b.labId)?.toLowerCase() !== canonicalBuilding.toLowerCase()) return;
      affected.push({ kind: 'lab', booking: b, label: b.labName || 'Computer Lab' });
    });

    await Promise.all(affected.map((item) => pushNotification({
      userId: item.booking.userId || item.booking.studentId || '',
      studentId: item.booking.studentId || '',
      type: 'building_mode',
      title: `${canonicalBuilding} entered ${cleanMode === 'exam' ? 'Exam' : 'Fest'} Mode`,
      message: `${cleanTitle} (${cleanStart} to ${cleanEnd}) affects your booking: ${item.label} on ${item.booking.date} (${item.booking.startTime}–${item.booking.endTime}). Please check the Live Kiosk Board / Classroom Finder for updated arrangements.`,
      meta: { blackoutId: record.id, bookingId: item.booking.id, building: canonicalBuilding, mode: cleanMode },
    })));

    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'building_mode.enabled',
      targetType: 'building',
      targetId: record.id,
      summary: `Enabled ${cleanMode} mode for ${canonicalBuilding} (${cleanStart} to ${cleanEnd}); notified ${affected.length} affected booking(s).`,
    });
    publishCampusEvent('blackouts', { action: 'building_mode_created', blackout: record });
    publishCampusEvent('floor-status', { reason: 'building_mode_created', building: canonicalBuilding });

    res.status(201).json({ blackout: record, buildingMode: record, notifiedCount: affected.length, affectedBookings: affected.map((a) => a.booking.id) });
  }));

  router.delete('/admin/blackouts/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const existing = await db.getById('blackouts.json', req.params.id);
    if (!existing || existing.active === false) {
      return res.status(404).json({ message: 'Blackout period not found.' });
    }
    await db.update('blackouts.json', existing.id, {
      active: false,
      deletedAt: new Date().toISOString(),
      deletedBy: req.user.id,
    });
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'blackout.deleted',
      targetType: 'blackout',
      targetId: existing.id,
      summary: `Removed ${existing.kind || 'blackout'} "${existing.title}"`,
    });
    publishCampusEvent('blackouts', { action: 'deleted', id: existing.id });
    publishCampusEvent('floor-status', { reason: 'blackout_deleted' });
    res.json({ message: 'Blackout period removed.' });
  }));

  // ---------- 6. Seminar Hall / Event & Multi-Day Reservations ----------
  async function findEventConflicts({ classroomIds, dates, startTime, endTime, ignoreEventId = '' }) {
    const [timetable, reservations, classroomMaintenance, generalMaintenance, existingEvents, blackouts, classrooms] = await Promise.all([
      db.read('timetable.json'),
      db.read('classroom_reservations.json'),
      db.read('classroom_maintenance.json'),
      db.read('maintenance.json'),
      db.read('event_requests.json'),
      db.read('blackouts.json'),
      db.read('classrooms.json'),
    ]);
    const roomById = new Map((classrooms || []).map((c) => [c.id, c]));
    const combinedMaint = buildCombinedClassroomMaintenance(classroomMaintenance, generalMaintenance);
    const otherApproved = (existingEvents || []).filter((e) => e && e.id !== ignoreEventId && e.active !== false && String(e.status).toLowerCase() === 'approved');
    const mergedReservations = [...(Array.isArray(reservations) ? reservations : []), ...expandApprovedEventsToReservations(otherApproved)];

    for (const date of dates) {
      const blockingBlackout = findActiveBlackoutForDate(date, blackouts, { requireBookingBlock: true });
      if (blockingBlackout) {
        return `${date} is blocked by ${blockingBlackout.kind || 'blackout'}: ${blockingBlackout.title}.`;
      }
      const pauseClasses = Boolean(findActiveBlackoutForDate(date, blackouts, { requireClassPause: true }));
      const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));

      const scopedRooms = (classrooms || []).filter((c) => c && c.active !== false && classroomIds.includes(c.id));
      const freeRooms = findAvailableClassrooms({
        rooms: scopedRooms,
        timetable: pauseClasses ? [] : timetable,
        reservations: mergedReservations,
        maintenance: combinedMaint,
        date,
        weekday,
        startTime,
        endTime,
        minCapacity: 1,
      });
      const freeSet = new Set(freeRooms.map((r) => r.id));
      const missingId = classroomIds.find((id) => !freeSet.has(id));
      if (missingId) {
        const rm = roomById.get(missingId);
        return `${rm?.name || rm?.roomNumber || 'Requested room'} has a class, reservation, event, or maintenance conflict on ${date} (${startTime}–${endTime}).`;
      }
    }
    return null;
  }

  router.get('/event-requests', authenticate, handleAsync(async (req, res) => {
    const items = await db.read('event_requests.json');
    const list = (Array.isArray(items) ? items : [])
      .filter((e) => e && e.active !== false && (req.user.role === 'admin' || e.requesterUserId === req.user.id))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ events: list });
  }));

  router.post('/event-requests', authenticate, handleAsync(async (req, res) => {
    const {
      title,
      clubOrDepartment = '',
      classroomIds: rawRoomIds,
      classroomId,
      dates: rawDates,
      startDate,
      endDate,
      startTime,
      endTime,
      expectedAttendees = 30,
      purpose,
    } = req.body || {};

    const cleanTitle = sanitizeText(title, 140);
    const cleanPurpose = sanitizeText(purpose, 500);
    if (!cleanTitle) return res.status(400).json({ message: 'Enter an event or seminar title.' });
    if (!cleanPurpose) return res.status(400).json({ message: 'Enter event purpose or details.' });

    const classroomIds = [...new Set(
      (Array.isArray(rawRoomIds) ? rawRoomIds : (classroomId ? [classroomId] : []))
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )];
    if (!classroomIds.length || classroomIds.length > 10) {
      return res.status(400).json({ message: 'Select 1 to 10 classrooms or halls for the event.' });
    }

    let dates = [];
    if (Array.isArray(rawDates) && rawDates.length) {
      dates = [...new Set(rawDates.map((d) => String(d || '').trim()).filter(Boolean))].sort();
      if (dates.some((d) => !isValidDateKey(d)) || dates.length > 14) {
        return res.status(400).json({ message: 'Provide up to 14 valid YYYY-MM-DD dates.' });
      }
    } else if (startDate) {
      const range = enumerateDateRange(startDate, endDate || startDate, 14);
      if (range.error) return res.status(400).json({ message: range.error });
      dates = range.dates;
    } else {
      return res.status(400).json({ message: 'Provide startDate (and optional endDate) or dates array.' });
    }

    const today = localDateKey(new Date());
    if (dates.some((d) => d < today)) {
      return res.status(400).json({ message: 'Event dates must be today or later.' });
    }
    const sMin = minuteOfDay(startTime);
    const eMin = minuteOfDay(endTime);
    if (sMin === null || eMin === null || eMin <= sMin) {
      return res.status(400).json({ message: 'Enter valid 24-hour times with end time after start time.' });
    }

    const classrooms = await db.read('classrooms.json');
    const roomMap = new Map((classrooms || []).filter((c) => c && c.active !== false).map((c) => [c.id, c]));
    if (classroomIds.some((id) => !roomMap.has(id))) {
      return res.status(404).json({ message: 'One or more selected classrooms/halls were not found.' });
    }

    const conflict = await findEventConflicts({ classroomIds, dates, startTime, endTime });
    if (conflict) {
      return res.status(409).json({ message: conflict });
    }

    const roomNames = classroomIds.map((id) => roomMap.get(id)?.name || roomMap.get(id)?.roomNumber || id);
    const created = await db.add('event_requests.json', {
      title: cleanTitle,
      clubOrDepartment: sanitizeText(clubOrDepartment, 120),
      classroomIds,
      roomNames,
      dates,
      startDate: dates[0],
      endDate: dates[dates.length - 1],
      startTime,
      endTime,
      expectedAttendees: Math.max(1, Number(expectedAttendees) || 30),
      purpose: cleanPurpose,
      requesterUserId: req.user.id,
      requesterEmail: req.user.email,
      requesterRole: req.user.role,
      status: 'pending',
      active: true,
      createdAt: new Date().toISOString(),
    });

    await Promise.all([
      pushNotification({
        targetRole: 'admin',
        type: 'event_request',
        title: `New Event Booking Request: ${cleanTitle}`,
        message: `${req.user.email} requested ${roomNames.join(', ')} (${dates[0]}${dates.length > 1 ? `..${dates[dates.length - 1]}` : ''}, ${startTime}–${endTime}).`,
        meta: { eventRequestId: created.id },
      }),
      recordAuditLog({
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'event_request.created',
        targetType: 'event_request',
        targetId: created.id,
        summary: `Submitted event request "${cleanTitle}" for ${roomNames.join(', ')}`,
      }),
    ]);
    publishCampusEvent('events-booking', { action: 'created', event: created });

    res.status(201).json({ event: created, message: 'Event booking request submitted for approval.' });
  }));

  router.post('/admin/event-requests/:id/decision', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const decision = String(req.body?.decision || '').trim().toLowerCase();
    const note = sanitizeText(req.body?.note, 300);
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ message: 'Decision must be approved or rejected.' });
    }

    const existing = await db.getById('event_requests.json', req.params.id);
    if (!existing || existing.active === false) {
      return res.status(404).json({ message: 'Event booking request not found.' });
    }
    if (String(existing.status || '').toLowerCase() !== 'pending') {
      return res.status(409).json({ message: 'This event request has already been reviewed.' });
    }

    if (decision === 'approved') {
      const conflict = await findEventConflicts({
        classroomIds: existing.classroomIds || [],
        dates: existing.dates || [],
        startTime: existing.startTime,
        endTime: existing.endTime,
        ignoreEventId: existing.id,
      });
      if (conflict) {
        return res.status(409).json({ message: `Cannot approve: ${conflict}` });
      }
    }

    const updated = await db.update('event_requests.json', existing.id, {
      status: decision,
      decisionNote: note,
      reviewedBy: req.user.id,
      reviewedAt: new Date().toISOString(),
    });

    const msg = `Event request "${existing.title}" (${(existing.roomNames || []).join(', ')}) was ${decision}${note ? `: ${note}` : '.'}`;
    await Promise.all([
      pushNotification({
        userId: existing.requesterUserId,
        type: `event_${decision}`,
        title: `Event booking ${decision}`,
        message: msg,
        meta: { eventRequestId: existing.id },
      }),
      sendActorEmailAlert({
        userId: existing.requesterUserId,
        email: existing.requesterEmail,
        subject: `CampusSpace: Event Booking ${decision}`,
        text: msg,
      }),
      recordAuditLog({
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: `event_request.${decision}`,
        targetType: 'event_request',
        targetId: existing.id,
        summary: `Admin ${decision} event "${existing.title}"`,
      }),
    ]);
    publishCampusEvent('events-booking', { action: decision, event: updated });
    if (decision === 'approved') publishCampusEvent('floor-status', { reason: 'event_approved', eventId: existing.id });

    res.json({ event: updated });
  }));

  router.delete('/event-requests/:id', authenticate, handleAsync(async (req, res) => {
    const existing = await db.getById('event_requests.json', req.params.id);
    if (!existing || existing.active === false) {
      return res.status(404).json({ message: 'Event booking request not found.' });
    }
    if (req.user.role !== 'admin' && existing.requesterUserId !== req.user.id) {
      return res.status(403).json({ message: 'You can only cancel your own event requests.' });
    }
    const updated = await db.update('event_requests.json', existing.id, {
      status: 'cancelled',
      active: false,
      cancelledAt: new Date().toISOString(),
    });
    publishCampusEvent('events-booking', { action: 'cancelled', event: updated });
    publishCampusEvent('floor-status', { reason: 'event_cancelled' });
    res.json({ message: 'Event booking cancelled.', event: updated });
  }));

  // ---------- 7. Faculty Substitute / Room-Swap Finder & Makeup Holds ----------
  router.post('/teacher/room-finder', authenticate, requireRole('teacher', 'admin'), handleAsync(async (req, res) => {
    const { date, startTime, endTime, minCapacity = 1, building = '' } = req.body || {};
    const today = localDateKey(new Date());
    if (!isValidDateKey(date) || date < today) {
      return res.status(400).json({ message: 'Choose a valid date that is today or later.' });
    }
    const sMin = minuteOfDay(startTime);
    const eMin = minuteOfDay(endTime);
    if (sMin === null || eMin === null || eMin <= sMin) {
      return res.status(400).json({ message: 'Enter valid startTime and endTime with endTime after startTime.' });
    }
    const cap = Math.max(1, Number(minCapacity) || 1);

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

    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));
    const pauseClasses = Boolean(findActiveBlackoutForDate(date, blackouts, { requireClassPause: true }));
    const effectiveTimetable = pauseClasses ? [] : applyTimetableOverridesForDate(rawTimetable, timetableOverrides, date);
    const mergedReservations = [
      ...(Array.isArray(reservations) ? reservations : []),
      ...expandApprovedEventsToReservations(eventRequests),
    ];
    const available = findAvailableClassrooms({
      rooms,
      timetable: effectiveTimetable,
      reservations: mergedReservations,
      maintenance: buildCombinedClassroomMaintenance(classroomMaintenance, generalMaintenance),
      date,
      weekday,
      startTime,
      endTime,
      minCapacity: cap,
      building: sanitizeText(building, 100),
    });

    res.json({ rooms: available, total: available.length });
  }));

  router.post('/teacher/makeup-sessions', authenticate, requireRole('teacher'), handleAsync(async (req, res) => {
    const { classroomId, date, startTime, endTime, subjectName = 'Extra / Makeup Class' } = req.body || {};
    const today = localDateKey(new Date());
    if (typeof classroomId !== 'string' || !classroomId.trim()) {
      return res.status(400).json({ message: 'Select a valid classroom.' });
    }
    if (!isValidDateKey(date) || date < today) {
      return res.status(400).json({ message: 'Choose a valid date today or later.' });
    }
    const sMin = minuteOfDay(startTime);
    const eMin = minuteOfDay(endTime);
    if (sMin === null || eMin === null || eMin <= sMin) {
      return res.status(400).json({ message: 'Enter valid startTime and endTime with endTime after startTime.' });
    }

    const [users, classrooms, rawTimetable, timetableOverrides, classroomMaintenance, generalMaintenance, eventRequests, blackouts] = await Promise.all([
      db.read('users.json'),
      db.read('classrooms.json'),
      db.read('timetable.json'),
      db.read('timetable_overrides.json'),
      db.read('classroom_maintenance.json'),
      db.read('maintenance.json'),
      db.read('event_requests.json'),
      db.read('blackouts.json'),
    ]);
    const account = (users || []).find((u) => u && u.id === req.user.id);
    const teacherId = account?.teacherId || '';
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00.000Z`));
    const pauseClasses = Boolean(findActiveBlackoutForDate(date, blackouts, { requireClassPause: true }));
    const timetable = pauseClasses ? [] : applyTimetableOverridesForDate(rawTimetable, timetableOverrides, date);

    if (!pauseClasses && teacherId) {
      const teacherClash = (timetable || []).find((e) => {
        if (!e || e.active === false || e.teacherId !== teacherId) return false;
        if (e.date && e.date !== date) return false;
        if (String(e.day || '').toLowerCase() !== weekday.toLowerCase()) return false;
        const ts = minuteOfDay(e.startTime);
        const te = minuteOfDay(e.endTime);
        return ts !== null && te !== null && intervalsOverlap(sMin, eMin, ts, te);
      });
      if (teacherClash) {
        return res.status(409).json({
          message: `You already have a scheduled class (${teacherClash.subjectName || 'Class'} ${teacherClash.startTime}–${teacherClash.endTime}) at that time.`,
        });
      }
    }

    const freeCheck = findAvailableClassrooms({
      rooms: classrooms,
      timetable,
      reservations: expandApprovedEventsToReservations(eventRequests),
      maintenance: buildCombinedClassroomMaintenance(classroomMaintenance, generalMaintenance),
      date,
      weekday,
      startTime,
      endTime,
      minCapacity: 1,
    });
    if (!freeCheck.some((r) => r.id === classroomId)) {
      return res.status(409).json({ message: 'This classroom is not available during the requested slot.' });
    }

    const room = (classrooms || []).find((c) => c.id === classroomId);
    const candidate = {
      classroomId,
      studentId: req.user.id,
      teacherId,
      bookingKind: 'faculty_makeup',
      purpose: sanitizeText(subjectName, 200) || 'Extra / Makeup Class',
      date,
      startTime,
      endTime,
      status: 'confirmed',
      active: true,
      createdAt: new Date().toISOString(),
    };
    const result = await db.addIf(
      'classroom_reservations.json',
      candidate,
      (existing) => reservationOverlaps(existing, { ...candidate, weekday })
    );
    if (!result.inserted) {
      return res.status(409).json({ message: 'Another reservation already holds that classroom during this slot.' });
    }

    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'teacher.makeup_booked',
      targetType: 'classroom',
      targetId: classroomId,
      summary: `Faculty booked ${room?.name || room?.roomNumber || classroomId} for "${candidate.purpose}" on ${date} (${startTime}–${endTime})`,
    });
    publishCampusEvent('floor-status', { reason: 'faculty_makeup', classroomId });

    res.status(201).json({ reservation: result.record, roomName: room?.name || room?.roomNumber || 'Classroom' });
  }));

  // ---------- 8. Immutable Admin Audit Logs & Session Revocation ----------
  router.get('/admin/audit-logs', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const logs = await listAuditLogs({
      action: req.query.action,
      search: req.query.search,
      limit: req.query.limit,
    });
    res.json({ logs });
  }));

  router.post('/admin/users/:id/revoke-sessions', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const target = await db.getById('users.json', req.params.id);
    if (!target) return res.status(404).json({ message: 'User account not found.' });
    const nextVersion = Number(target.tokenVersion || 0) + 1;
    await db.update('users.json', target.id, {
      tokenVersion: nextVersion,
      sessionsRevokedAt: new Date().toISOString(),
    });
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'security.revoke_sessions',
      targetType: 'user',
      targetId: target.id,
      summary: `Revoked active sessions for ${target.email} (token v${nextVersion})`,
    });
    res.json({ message: `All active sessions revoked for ${target.email}.`, tokenVersion: nextVersion });
  }));

  // ---------- 9. Temporary Timetable Overrides (Exams / Relocations / Cancellations) ----------
  router.get('/timetable-overrides', authenticate, handleAsync(async (req, res) => {
    const rows = await db.read('timetable_overrides.json');
    const items = (Array.isArray(rows) ? rows : [])
      .filter((o) => o && o.active !== false)
      .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    res.json({ overrides: items });
  }));

  router.get('/admin/timetable-overrides', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const rows = await db.read('timetable_overrides.json');
    const items = (Array.isArray(rows) ? rows : [])
      .filter((o) => o && o.active !== false)
      .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    res.json({ overrides: items });
  }));

  router.post('/admin/timetable-overrides', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const validation = validateTimetableOverrideInput(req.body || {});
    if (validation.error) {
      return res.status(400).json({ message: validation.error });
    }
    const payload = validation.value;
    let roomMeta = {};
    if (payload.classroomId) {
      const room = await db.getById('classrooms.json', payload.classroomId);
      if (!room || room.active === false) {
        return res.status(404).json({ message: 'Selected classroom not found.' });
      }
      roomMeta = {
        classroomNumber: room.roomNumber || room.classroomNumber || room.name || '',
        building: room.building || '',
        floor: room.floor ?? room.floorNumber ?? '',
      };
    }

    const created = await db.add('timetable_overrides.json', {
      ...payload,
      ...roomMeta,
      active: true,
      createdBy: req.user.id,
      createdAt: new Date().toISOString(),
    });
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'timetable_override.created',
      targetType: 'timetable_override',
      targetId: created.id,
      summary: `Created ${created.mode} override "${created.title}" (${created.startDate}..${created.endDate} ${created.startTime}–${created.endTime})`,
    });
    publishCampusEvent('floor-status', { reason: 'timetable_override_created', overrideId: created.id });
    res.status(201).json({ override: created });
  }));

  router.delete('/admin/timetable-overrides/:id', authenticate, requireRole('admin'), handleAsync(async (req, res) => {
    const existing = await db.getById('timetable_overrides.json', req.params.id);
    if (!existing || existing.active === false) {
      return res.status(404).json({ message: 'Timetable override not found.' });
    }
    await db.update('timetable_overrides.json', existing.id, {
      active: false,
      deletedAt: new Date().toISOString(),
      deletedBy: req.user.id,
    });
    await recordAuditLog({
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      action: 'timetable_override.deleted',
      targetType: 'timetable_override',
      targetId: existing.id,
      summary: `Removed timetable override "${existing.title}"`,
    });
    publishCampusEvent('floor-status', { reason: 'timetable_override_deleted', overrideId: existing.id });
    res.json({ message: 'Timetable override removed.' });
  }));

  return router;
}
