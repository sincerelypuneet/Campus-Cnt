// backend/services/recurringBookings.js — Weekly & bi-weekly recurring booking engine with conflict preview and atomic batch reserve

import db from '../db.js';
import {
  findAvailableClassrooms,
  isValidDateKey,
  minuteOfDay,
  reservationOverlaps,
} from './classroomAvailability.js';
import {
  overlaps as computerLabOverlaps,
  reservationConflicts,
  reservesComputer,
} from './computerLabs.js';
import { isComputerUnderMaintenance } from './labMaintenance.js';
import {
  checkStudentBookingPolicy,
  findActiveBlackoutForDate,
  pushNotification,
} from './policyAndNotifications.js';
import {
  expandApprovedEventsToReservations,
  notifyWaitlistForFreedSlot,
} from './smartCampusOps.js';
import { applyTimetableOverridesForDate } from './timetableOverrides.js';
import { publishCampusEvent } from './eventBus.js';
import { recordAuditLog } from './auditService.js';

const MAX_OCCURRENCES = 12;
const SERIES_FILE = 'recurring_series.json';

function weekdayUtc(dateKey) {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${dateKey}T00:00:00.000Z`));
}

export function enumerateRecurringDates({ startDate, frequency = 'weekly', occurrences = 4 }) {
  if (!isValidDateKey(startDate)) {
    return { error: 'Choose a valid start date (YYYY-MM-DD).' };
  }
  const cleanFreq = String(frequency || 'weekly').trim().toLowerCase();
  if (!['weekly', 'biweekly'].includes(cleanFreq)) {
    return { error: 'Frequency must be weekly or biweekly.' };
  }
  const count = Number(occurrences);
  if (!Number.isInteger(count) || count < 2 || count > MAX_OCCURRENCES) {
    return { error: `Occurrences must be a whole number between 2 and ${MAX_OCCURRENCES}.` };
  }

  const stepDays = cleanFreq === 'biweekly' ? 14 : 7;
  const startMs = new Date(`${startDate}T00:00:00.000Z`).getTime();
  const dates = [];
  for (let i = 0; i < count; i += 1) {
    dates.push(new Date(startMs + i * stepDays * 86400000).toISOString().slice(0, 10));
  }
  return { frequency: cleanFreq, occurrences: count, dates };
}

function sameStudentHasConflict({
  existingRoomReservations,
  existingLabBookings,
  userId,
  studentId,
  date,
  startTime,
  endTime,
}) {
  const sMin = minuteOfDay(startTime);
  const eMin = minuteOfDay(endTime);
  if (sMin === null || eMin === null) return null;

  const overlapsSlot = (rec) => {
    const rs = minuteOfDay(rec.startTime);
    const re = minuteOfDay(rec.endTime);
    return rs !== null && re !== null && sMin < re && eMin > rs;
  };

  const roomConflict = (existingRoomReservations || []).find((r) =>
    r &&
    r.active !== false &&
    String(r.status || 'confirmed').toLowerCase() === 'confirmed' &&
    (r.studentId === userId || (studentId && r.studentId === studentId)) &&
    r.date === date &&
    overlapsSlot(r)
  );
  if (roomConflict) {
    return `You already have a classroom reservation on ${date} (${roomConflict.startTime}–${roomConflict.endTime}).`;
  }

  const labConflict = (existingLabBookings || []).find((b) =>
    b &&
    b.active !== false &&
    ['confirmed', 'approved'].includes(String(b.status || '').toLowerCase()) &&
    (b.userId === userId || (studentId && b.studentId === studentId)) &&
    b.date === date &&
    overlapsSlot(b)
  );
  if (labConflict) {
    return `You already have a lab booking (${labConflict.labName || 'Lab'}) on ${date} (${labConflict.startTime}–${labConflict.endTime}).`;
  }
  return null;
}

function validateCommonInput(input = {}, todayKey) {
  const {
    resourceKind = 'classroom',
    classroomId,
    labId,
    computerId,
    resourceId,
    startDate,
    startTime,
    endTime,
    frequency = 'weekly',
    occurrences = 4,
    title = '',
  } = input;

  if (!['classroom', 'lab'].includes(resourceKind)) {
    return { error: 'resourceKind must be classroom or lab.' };
  }
  if (!isValidDateKey(startDate) || startDate < todayKey) {
    return { error: 'Choose a valid start date that is today or later.' };
  }
  const sMin = minuteOfDay(startTime);
  const eMin = minuteOfDay(endTime);
  if (sMin === null || eMin === null || eMin <= sMin) {
    return { error: 'Enter valid 24-hour times with end time after start time.' };
  }

  const enumRes = enumerateRecurringDates({ startDate, frequency, occurrences });
  if (enumRes.error) return { error: enumRes.error };

  const targetClassroomId = resourceKind === 'classroom' ? String(classroomId || resourceId || '').trim() : '';
  const targetLabId = resourceKind === 'lab' ? String(labId || resourceId || '').trim() : '';
  const targetComputerId = resourceKind === 'lab' ? String(computerId || '').trim() : '';

  if (resourceKind === 'classroom' && !targetClassroomId) {
    return { error: 'Select a valid classroom.' };
  }
  if (resourceKind === 'lab' && (!targetLabId || !targetComputerId)) {
    return { error: 'Select a valid LPC laboratory and workstation.' };
  }

  return {
    value: {
      resourceKind,
      classroomId: targetClassroomId,
      labId: targetLabId,
      computerId: targetComputerId,
      startDate,
      startTime,
      endTime,
      frequency: enumRes.frequency,
      occurrences: enumRes.occurrences,
      dates: enumRes.dates,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : 'Recurring Study Session',
    },
  };
}

export async function previewRecurringBooking(input, { user, studentIdentity, localDateKey }) {
  const todayKey = localDateKey(new Date());
  const parsed = validateCommonInput(input, todayKey);
  if (parsed.error) return { status: 400, body: { message: parsed.error } };
  const params = parsed.value;

  const [classrooms, labs, timetable, roomReservations, labBookings, maintenance, classroomMaintenance, eventRequests, blackouts, timetableOverrides] = await Promise.all([
    db.read('classrooms.json'),
    db.read('laboratories.json'),
    db.read('timetable.json'),
    db.read('classroom_reservations.json'),
    db.read('lab_bookings.json'),
    db.read('maintenance.json'),
    db.read('classroom_maintenance.json'),
    db.read('event_requests.json'),
    db.read('blackouts.json'),
    db.read('timetable_overrides.json'),
  ]);

  let target = null;
  let resourceLabel = '';
  let building = '';
  let computerName = '';

  if (params.resourceKind === 'classroom') {
    const room = (classrooms || []).find((r) => r && r.id === params.classroomId && r.active !== false);
    if (!room) return { status: 404, body: { message: 'Classroom not found.' } };
    target = room;
    resourceLabel = room.name || room.roomNumber || 'Classroom';
    building = room.building || '';
  } else {
    const lab = (labs || []).find((l) => l && l.id === params.labId && l.active !== false);
    if (!lab) return { status: 404, body: { message: 'Computer laboratory not found.' } };
    if ((lab.category || lab.type || 'LPC') !== 'LPC') {
      return { status: 400, body: { message: 'Recurring workstation series is available for LPC labs. Submit HPC requests individually.' } };
    }
    const pcs = Array.isArray(lab.computers) ? lab.computers : Array.isArray(lab.pcs) ? lab.pcs : [];
    const pc = pcs.find((p) => p && p.id === params.computerId && p.active !== false);
    if (!pc) return { status: 404, body: { message: 'Computer workstation not found in this laboratory.' } };
    target = lab;
    resourceLabel = `${lab.name || 'Lab'} · ${pc.name || pc.label || 'PC'}`;
    building = lab.building || '';
    computerName = pc.name || pc.label || 'Computer';
  }

  const combinedClassroomMaint = [
    ...(Array.isArray(classroomMaintenance) ? classroomMaintenance : []),
    ...(Array.isArray(maintenance) ? maintenance.filter((m) => m && m.type === 'classroom') : []),
  ];
  const mergedRoomReservations = [
    ...(Array.isArray(roomReservations) ? roomReservations : []),
    ...expandApprovedEventsToReservations(eventRequests),
  ];

  const schedule = [];
  for (let idx = 0; idx < params.dates.length; idx += 1) {
    const date = params.dates[idx];
    const weekday = weekdayUtc(date);

    // Policy check (operating hours, student booking allowance, blackouts, quota)
    const policy = await checkStudentBookingPolicy({
      resourceKind: params.resourceKind,
      date,
      startTime: params.startTime,
      endTime: params.endTime,
      userId: user.id,
      studentId: studentIdentity.studentId,
      todayKey,
    });
    if (!policy.allowed) {
      schedule.push({ date, weekday, status: 'policy_blocked', reason: policy.message });
      continue;
    }

    const studentClash = sameStudentHasConflict({
      existingRoomReservations: roomReservations,
      existingLabBookings: labBookings,
      userId: user.id,
      studentId: studentIdentity.studentId,
      date,
      startTime: params.startTime,
      endTime: params.endTime,
    });
    if (studentClash) {
      schedule.push({ date, weekday, status: 'conflict', reason: studentClash });
      continue;
    }

    if (params.resourceKind === 'classroom') {
      const pauseClasses = Boolean(findActiveBlackoutForDate(date, blackouts, { requireClassPause: true }));
      const effectiveTimetable = pauseClasses ? [] : applyTimetableOverridesForDate(timetable, timetableOverrides, date);
      const freeList = findAvailableClassrooms({
        rooms: [target],
        timetable: effectiveTimetable,
        reservations: mergedRoomReservations,
        maintenance: combinedClassroomMaint,
        date,
        startTime: params.startTime,
        endTime: params.endTime,
        minCapacity: 1,
        weekday,
      });
      if (!freeList.some((r) => r.id === target.id)) {
        // Determine exact reason for helpful UX
        const ttClash = !pauseClasses && (effectiveTimetable || []).find((e) =>
          e && e.active !== false && e.classroomId === target.id &&
          (!e.date || e.date === date) &&
          String(e.day || '').toLowerCase() === weekday.toLowerCase() &&
          minuteOfDay(e.startTime) < minuteOfDay(params.endTime) &&
          minuteOfDay(e.endTime) > minuteOfDay(params.startTime)
        );
        const maintClash = combinedClassroomMaint.find((m) =>
          m && m.active !== false && m.classroomId === target.id &&
          (!m.date || m.date === date) &&
          (minuteOfDay(m.startTime) === null || (minuteOfDay(m.startTime) < minuteOfDay(params.endTime) && minuteOfDay(m.endTime) > minuteOfDay(params.startTime)))
        );
        const reason = maintClash
          ? `Classroom maintenance (${maintClash.reason || 'scheduled'})`
          : ttClash
            ? `Scheduled class: ${ttClash.subjectName || 'Class'} (${ttClash.startTime}–${ttClash.endTime})`
            : `Existing reservation or campus event during ${params.startTime}–${params.endTime}`;
        schedule.push({ date, weekday, status: 'conflict', reason });
        continue;
      }
    } else {
      const slot = { date, startTime: params.startTime, endTime: params.endTime };
      if (isComputerUnderMaintenance(params.computerId, params.labId, slot, maintenance)) {
        schedule.push({ date, weekday, status: 'conflict', reason: 'Workstation/lab scheduled for maintenance.' });
        continue;
      }
      const existingPcClash = (labBookings || []).find((b) =>
        b && b.active !== false && reservesComputer(b) &&
        b.labId === params.labId && b.computerId === params.computerId &&
        computerLabOverlaps(b, slot)
      );
      if (existingPcClash) {
        schedule.push({
          date,
          weekday,
          status: 'conflict',
          reason: `Workstation already booked (${existingPcClash.startTime}–${existingPcClash.endTime}).`,
        });
        continue;
      }
    }

    schedule.push({ date, weekday, status: 'available', reason: 'Ready to book' });
  }

  const availableDates = schedule.filter((d) => d.status === 'available').map((d) => d.date);
  const conflicts = schedule.filter((d) => d.status !== 'available');

  return {
    status: 200,
    body: {
      params,
      target: {
        resourceKind: params.resourceKind,
        resourceId: params.resourceKind === 'classroom' ? params.classroomId : params.labId,
        computerId: params.computerId || '',
        computerName,
        resourceLabel,
        building,
      },
      totalDates: schedule.length,
      availableCount: availableDates.length,
      conflictCount: conflicts.length,
      availableDates,
      conflicts,
      schedule,
    },
  };
}

export async function createRecurringBookingSeries(input, { user, studentIdentity, localDateKey }) {
  const preview = await previewRecurringBooking(input, { user, studentIdentity, localDateKey });
  if (preview.status !== 200) return preview;

  const { params, target, availableDates, conflicts } = preview.body;
  const skipConflicts = Boolean(input?.skipConflicts);

  if (!skipConflicts && conflicts.length > 0) {
    const sample = conflicts.slice(0, 3).map((c) => `${c.date}: ${c.reason}`).join('; ');
    return {
      status: 409,
      body: {
        message: `${conflicts.length} date(s) have conflicts (${sample}). Enable "Skip conflicting dates" or choose another slot.`,
        conflicts,
        schedule: preview.body.schedule,
      },
    };
  }

  if (availableDates.length === 0) {
    return {
      status: 409,
      body: {
        message: 'None of the recurring dates are available for this slot.',
        conflicts,
        schedule: preview.body.schedule,
      },
    };
  }

  const seriesId = db.generateId();
  const nowIso = new Date().toISOString();

  if (params.resourceKind === 'classroom') {
    const outcome = await db.mutate('classroom_reservations.json', (records) => {
      for (const date of availableDates) {
        const probe = {
          classroomId: params.classroomId,
          date,
          startTime: params.startTime,
          endTime: params.endTime,
          weekday: weekdayUtc(date),
        };
        const raced = records.find((existing) => reservationOverlaps(existing, probe));
        if (raced) {
          return {
            changed: false,
            value: { status: 409, body: { message: `Slot on ${date} was just reserved by another student.` } },
          };
        }
      }
      const created = availableDates.map((date) => ({
        id: db.generateId(),
        classroomId: params.classroomId,
        studentId: user.id,
        date,
        startTime: params.startTime,
        endTime: params.endTime,
        status: 'confirmed',
        seriesId,
        seriesTitle: params.title,
        frequency: params.frequency,
        createdAt: nowIso,
      }));
      records.push(...created);
      return { changed: true, value: { status: 201, created } };
    });

    if (outcome.status !== 201) return outcome;

    const seriesRecord = await db.add(SERIES_FILE, {
      id: seriesId,
      userId: user.id,
      studentId: studentIdentity.studentId,
      resourceKind: 'classroom',
      resourceId: params.classroomId,
      resourceLabel: target.resourceLabel,
      building: target.building,
      title: params.title,
      frequency: params.frequency,
      startDate: params.startDate,
      startTime: params.startTime,
      endTime: params.endTime,
      occurrencesRequested: params.occurrences,
      bookedDates: availableDates,
      skippedDates: conflicts.map((c) => ({ date: c.date, reason: c.reason })),
      reservationIds: outcome.created.map((r) => r.id),
      status: 'active',
      createdAt: nowIso,
    });

    await Promise.all([
      pushNotification({
        userId: user.id,
        studentId: studentIdentity.studentId,
        type: 'classroom_booking',
        title: `Recurring classroom series booked (${outcome.created.length} dates)`,
        message: `${params.title} in ${target.resourceLabel} (${params.startTime}–${params.endTime}, ${params.frequency}).`,
        meta: { seriesId, classroomId: params.classroomId },
      }),
      recordAuditLog({
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'recurring_series.created',
        targetType: 'classroom',
        targetId: params.classroomId,
        summary: `Booked ${outcome.created.length} recurring sessions for ${target.resourceLabel} (${params.startTime}–${params.endTime})`,
      }),
    ]);
    publishCampusEvent('floor-status', { reason: 'recurring_series_created', classroomId: params.classroomId });

    return {
      status: 201,
      body: {
        message: `Booked ${outcome.created.length} recurring classroom session(s).`,
        series: seriesRecord,
        reservations: outcome.created,
        skippedCount: conflicts.length,
      },
    };
  }

  // Lab workstation recurring booking
  const outcome = await db.mutate('lab_bookings.json', (records) => {
    for (const date of availableDates) {
      const probe = {
        labId: params.labId,
        computerId: params.computerId,
        date,
        startTime: params.startTime,
        endTime: params.endTime,
        status: 'confirmed',
        active: true,
      };
      const raced = records.find((existing) =>
        existing && existing.active !== false && reservesComputer(existing) && reservationConflicts(existing, probe)
      );
      if (raced) {
        return {
          changed: false,
          value: { status: 409, body: { message: `Workstation on ${date} was just reserved by another student.` } },
        };
      }
    }
    const created = availableDates.map((date) => ({
      id: db.generateId(),
      labId: params.labId,
      labName: target.resourceLabel.split(' · ')[0] || 'Computer Lab',
      category: 'LPC',
      computerId: params.computerId,
      computerName: target.computerName,
      userId: user.id,
      studentId: studentIdentity.studentId,
      studentName: studentIdentity.name,
      date,
      startTime: params.startTime,
      endTime: params.endTime,
      purpose: params.title,
      status: 'confirmed',
      seriesId,
      seriesTitle: params.title,
      frequency: params.frequency,
      createdAt: nowIso,
    }));
    records.push(...created);
    return { changed: true, value: { status: 201, created } };
  });

  if (outcome.status !== 201) return outcome;

  const seriesRecord = await db.add(SERIES_FILE, {
    id: seriesId,
    userId: user.id,
    studentId: studentIdentity.studentId,
    resourceKind: 'lab',
    resourceId: params.labId,
    computerId: params.computerId,
    resourceLabel: target.resourceLabel,
    building: target.building,
    title: params.title,
    frequency: params.frequency,
    startDate: params.startDate,
    startTime: params.startTime,
    endTime: params.endTime,
    occurrencesRequested: params.occurrences,
    bookedDates: availableDates,
    skippedDates: conflicts.map((c) => ({ date: c.date, reason: c.reason })),
    reservationIds: outcome.created.map((r) => r.id),
    status: 'active',
    createdAt: nowIso,
  });

  await Promise.all([
    pushNotification({
      userId: user.id,
      studentId: studentIdentity.studentId,
      type: 'lab_booking',
      title: `Recurring lab series booked (${outcome.created.length} dates)`,
      message: `${params.title} at ${target.resourceLabel} (${params.startTime}–${params.endTime}, ${params.frequency}).`,
      meta: { seriesId, labId: params.labId },
    }),
    recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'recurring_series.created',
      targetType: 'lab',
      targetId: params.labId,
      summary: `Booked ${outcome.created.length} recurring lab slots at ${target.resourceLabel} (${params.startTime}–${params.endTime})`,
    }),
  ]);
  publishCampusEvent('floor-status', { reason: 'recurring_series_created', labId: params.labId });

  return {
    status: 201,
    body: {
      message: `Booked ${outcome.created.length} recurring lab workstation session(s).`,
      series: seriesRecord,
      bookings: outcome.created,
      skippedCount: conflicts.length,
    },
  };
}

export async function listStudentRecurringSeries({ userId, studentId }) {
  const [seriesList, roomReservations, labBookings] = await Promise.all([
    db.read(SERIES_FILE),
    db.read('classroom_reservations.json'),
    db.read('lab_bookings.json'),
  ]);

  const roomById = new Map((Array.isArray(roomReservations) ? roomReservations : []).map((r) => [r.id, r]));
  const labById = new Map((Array.isArray(labBookings) ? labBookings : []).map((b) => [b.id, b]));

  return (Array.isArray(seriesList) ? seriesList : [])
    .filter((s) => s && (s.userId === userId || (studentId && s.studentId === studentId)))
    .map((s) => {
      const lookup = s.resourceKind === 'lab' ? labById : roomById;
      const occurrences = (s.reservationIds || [])
        .map((id) => lookup.get(id))
        .filter(Boolean)
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
      const activeCount = occurrences.filter((o) =>
        o.active !== false && ['confirmed', 'approved'].includes(String(o.status || 'confirmed').toLowerCase())
      ).length;
      return {
        ...s,
        activeCount,
        occurrences: occurrences.map((o) => ({
          id: o.id,
          date: o.date,
          startTime: o.startTime,
          endTime: o.endTime,
          status: o.status || 'confirmed',
          checkedInAt: o.checkedInAt || null,
        })),
      };
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function cancelRecurringBookingSeries({ seriesId, user, studentIdentity, todayKey }) {
  const allSeries = await db.read(SERIES_FILE);
  const series = (Array.isArray(allSeries) ? allSeries : []).find((s) =>
    s && s.id === seriesId && (s.userId === user.id || (studentIdentity.studentId && s.studentId === studentIdentity.studentId))
  );
  if (!series) {
    return { status: 404, body: { message: 'Recurring booking series not found.' } };
  }

  const fileName = series.resourceKind === 'lab' ? 'lab_bookings.json' : 'classroom_reservations.json';
  const nowIso = new Date().toISOString();
  const freedSlots = await db.mutate(fileName, (records) => {
    const released = [];
    records.forEach((rec) => {
      if (!rec || rec.seriesId !== seriesId) return;
      if (rec.active === false || !['confirmed', 'approved', 'pending'].includes(String(rec.status || 'confirmed').toLowerCase())) {
        return;
      }
      if (rec.date && rec.date < todayKey) return;
      rec.status = 'cancelled';
      rec.active = false;
      rec.cancelledAt = nowIso;
      released.push({ ...rec });
    });
    return { changed: released.length > 0, value: released };
  });

  await db.update(SERIES_FILE, seriesId, {
    status: 'cancelled',
    cancelledAt: nowIso,
  });

  await Promise.all([
    ...freedSlots.map((slot) =>
      notifyWaitlistForFreedSlot({
        resourceKind: series.resourceKind,
        resourceId: series.resourceId,
        date: slot.date,
        startTime: slot.startTime,
        endTime: slot.endTime,
        resourceLabel: series.resourceLabel,
      })
    ),
    pushNotification({
      userId: user.id,
      studentId: studentIdentity.studentId,
      type: series.resourceKind === 'lab' ? 'lab_booking' : 'classroom_booking',
      title: 'Recurring booking series cancelled',
      message: `Cancelled ${freedSlots.length} upcoming slot(s) for "${series.title}" in ${series.resourceLabel}.`,
    }),
    recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'recurring_series.cancelled',
      targetType: series.resourceKind,
      targetId: series.resourceId,
      summary: `Cancelled recurring series "${series.title}" (${freedSlots.length} upcoming session(s) freed)`,
    }),
  ]);
  publishCampusEvent('floor-status', { reason: 'recurring_series_cancelled', seriesId });

  return {
    status: 200,
    body: {
      message: `Cancelled ${freedSlots.length} upcoming occurrence(s) in "${series.title}".`,
      cancelledCount: freedSlots.length,
    },
  };
}
