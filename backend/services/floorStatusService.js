// backend/services/floorStatusService.js — Shared live floor & kiosk room availability engine

import db from '../db.js';
import { isValidDateKey, minuteOfDay } from './classroomAvailability.js';
import { getMaintenanceStatus } from './labMaintenance.js';
import { findActiveBlackoutForDate } from './policyAndNotifications.js';
import { expandApprovedEventsToReservations, intervalsOverlap } from './smartCampusOps.js';
import { applyTimetableOverridesForDate } from './timetableOverrides.js';
import { campusHhMm, getCampusNowParts } from '../utils/campusTime.js';

export function normalizeFloorKey(rawFloor) {
  if (rawFloor === undefined || rawFloor === null) return '0';
  const clean = String(rawFloor).trim();
  return clean === '' ? '0' : clean;
}

export function formatFloorLabel(floorKey) {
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

function currentHhMm(now = new Date()) {
  return campusHhMm(now);
}

function findNextClassroomActivity({ roomId, queryDate, weekday, afterMin, timetable, reservations, pauseClasses }) {
  const candidates = [];
  if (!pauseClasses) {
    (timetable || []).forEach((e) => {
      if (!e || e.active === false || e.classroomId !== roomId) return;
      if (e.date && e.date !== queryDate) return;
      if (String(e.day || '').toLowerCase() !== weekday.toLowerCase()) return;
      const s = minuteOfDay(e.startTime);
      if (s !== null && s >= afterMin) {
        candidates.push({
          startMin: s,
          startTime: e.startTime,
          endTime: e.endTime,
          label: `${e.subjectName || 'Class'} at ${e.startTime}`,
        });
      }
    });
  }
  (reservations || []).forEach((r) => {
    if (!r || r.active === false || r.classroomId !== roomId || r.date !== queryDate) return;
    if (['cancelled', 'rejected', 'released'].includes(String(r.status || '').toLowerCase())) return;
    const s = minuteOfDay(r.startTime);
    if (s !== null && s >= afterMin) {
      candidates.push({
        startMin: s,
        startTime: r.startTime,
        endTime: r.endTime,
        label: r.isEvent ? `Event: ${r.title || 'Campus Event'} at ${r.startTime}` : `Reserved at ${r.startTime}`,
      });
    }
  });
  candidates.sort((a, b) => a.startMin - b.startMin);
  return candidates[0] ? candidates[0].label : null;
}

export async function computeFloorStatusSnapshot({
  date = '',
  startTime = '',
  endTime = '',
  building = '',
  floor = '',
  localDateKey,
  includeNext = false,
  now = new Date(),
} = {}) {
  const { dateKey: fallbackToday, hhmm: defaultStart, minutesOfDay: nowMin } = getCampusNowParts(now);
  const today = typeof localDateKey === 'function'
    ? localDateKey(now)
    : fallbackToday;
  const queryDate = typeof date === 'string' && date.trim() ? date.trim() : today;
  if (!isValidDateKey(queryDate)) {
    return { errorStatus: 400, errorMessage: 'Invalid date format (expected YYYY-MM-DD).' };
  }
  const qStart = typeof startTime === 'string' ? startTime.trim() : '';
  const qEnd = typeof endTime === 'string' ? endTime.trim() : '';
  const isCustomWindow = Boolean(qStart && qEnd);

  let winStartMin = nowMin;
  let winEndMin = Math.min(24 * 60, nowMin + 1);
  let winStart = defaultStart;
  let winEnd = currentHhMm(new Date(now.getTime() + 60 * 60000));

  if (isCustomWindow) {
    const sMin = minuteOfDay(qStart);
    const eMin = minuteOfDay(qEnd);
    if (sMin === null || eMin === null || eMin <= sMin) {
      return { errorStatus: 400, errorMessage: 'Provide valid startTime and endTime with endTime after startTime.' };
    }
    winStartMin = sMin;
    winEndMin = eMin;
    winStart = qStart;
    winEnd = qEnd;
  }

  const [classrooms, labs, rawTimetable, reservations, labBookings, maintenance, classroomMaintenance, eventRequests, blackouts, timetableOverrides] = await Promise.all([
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
  const timetable = applyTimetableOverridesForDate(rawTimetable, timetableOverrides, queryDate);

  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${queryDate}T00:00:00.000Z`));
  const filterBuilding = typeof building === 'string' ? building.trim().toLowerCase() : '';
  const filterFloor = floor !== undefined && floor !== null ? String(floor).trim() : '';
  const activeBlackout = findActiveBlackoutForDate(queryDate, blackouts);
  const pauseClasses = Boolean(activeBlackout?.pauseRegularClasses);
  const mergedReservations = [
    ...(Array.isArray(reservations) ? reservations : []),
    ...expandApprovedEventsToReservations(eventRequests),
  ];

  const activeRooms = (classrooms || []).filter((c) => c && c.active !== false);
  const activeLabs = (labs || []).filter((l) => l && l.active !== false);

  const mappedClassrooms = activeRooms.map((room) => {
    const bld = String(room.building || 'Campus').trim() || 'Campus';
    const floorKey = normalizeFloorKey(room.floor ?? room.floorNumber);
    const maintList = [
      ...(Array.isArray(maintenance) ? maintenance.filter((m) => m && m.type === 'classroom' && m.classroomId === room.id) : []),
      ...(Array.isArray(classroomMaintenance) ? classroomMaintenance.filter((m) => m && m.classroomId === room.id) : []),
    ].filter((m) => {
      if (!m || m.active === false) return false;
      const st = getMaintenanceStatus(m, now);
      if (st === 'cancelled' || st === 'completed') return false;
      if (m.date && m.date !== queryDate) return false;
      const ms = minuteOfDay(m.startTime);
      const me = minuteOfDay(m.endTime);
      return ms === null || me === null || intervalsOverlap(winStartMin, winEndMin, ms, me);
    });

    const classHit = pauseClasses ? null : (timetable || []).find((e) => {
      if (!e || e.active === false || e.classroomId !== room.id) return false;
      if (e.date && e.date !== queryDate) return false;
      if (String(e.day || '').toLowerCase() !== weekday.toLowerCase()) return false;
      const cs = minuteOfDay(e.startTime);
      const ce = minuteOfDay(e.endTime);
      return cs !== null && ce !== null && intervalsOverlap(winStartMin, winEndMin, cs, ce);
    });

    const resHit = mergedReservations.find((r) => {
      if (!r || r.active === false || r.classroomId !== room.id || r.date !== queryDate) return false;
      if (['cancelled', 'rejected', 'released'].includes(String(r.status || '').toLowerCase())) return false;
      const rs = minuteOfDay(r.startTime);
      const re = minuteOfDay(r.endTime);
      return rs !== null && re !== null && intervalsOverlap(winStartMin, winEndMin, rs, re);
    });

    let status = 'free';
    let detail = isCustomWindow ? `Free during ${winStart}–${winEnd}` : 'Free right now';
    if (maintList.length) {
      status = 'maintenance';
      detail = `Maintenance${maintList[0].reason ? `: ${maintList[0].reason}` : ''}`;
    } else if (classHit) {
      status = 'in_class';
      detail = `${classHit.subjectName || 'Class'} (${classHit.startTime}–${classHit.endTime})`;
    } else if (resHit) {
      status = 'reserved';
      detail = resHit.isEvent
        ? `Event: ${resHit.title} (${resHit.startTime}–${resHit.endTime})`
        : `Reserved (${resHit.startTime}–${resHit.endTime})`;
    }

    const base = {
      id: room.id,
      kind: 'classroom',
      name: room.name || room.roomNumber || 'Classroom',
      roomNumber: room.roomNumber || room.classroomNumber || room.name || '',
      building: bld,
      floor: floorKey,
      floorLabel: formatFloorLabel(floorKey),
      capacity: room.capacity ?? room.seatingCapacity ?? 0,
      roomType: room.roomType || 'Classroom',
      facilities: Array.isArray(room.facilities) ? room.facilities : (room.resources || []),
      status,
      detail,
    };

    if (includeNext) {
      base.nextScheduled = findNextClassroomActivity({
        roomId: room.id,
        queryDate,
        weekday,
        afterMin: winEndMin,
        timetable,
        reservations: mergedReservations,
        pauseClasses,
      });
    }
    return base;
  });

  const mappedLabs = activeLabs.map((lab) => {
    const bld = String(lab.building || 'Campus').trim() || 'Campus';
    const floorKey = normalizeFloorKey(lab.floor ?? lab.floorNumber);
    const maintHit = (maintenance || []).find((m) => {
      if (!m || m.type !== 'lab' || m.labId !== lab.id || m.active === false || m.computerId) return false;
      const st = getMaintenanceStatus(m, now);
      if (st === 'cancelled' || st === 'completed') return false;
      if (m.date !== queryDate) return false;
      const ms = minuteOfDay(m.startTime);
      const me = minuteOfDay(m.endTime);
      return ms === null || me === null || intervalsOverlap(winStartMin, winEndMin, ms, me);
    });

    const activePcCount = (Array.isArray(lab.computers) ? lab.computers : []).filter((p) => p && p.active !== false).length;
    const busyBookings = (labBookings || []).filter((b) => {
      if (!b || b.active === false || b.labId !== lab.id || b.date !== queryDate) return false;
      if (!['confirmed', 'approved'].includes(String(b.status || '').toLowerCase())) return false;
      const bs = minuteOfDay(b.startTime);
      const be = minuteOfDay(b.endTime);
      return bs !== null && be !== null && intervalsOverlap(winStartMin, winEndMin, bs, be);
    });

    let status = 'free';
    let detail = `${activePcCount} workstation(s) · Open`;
    if (maintHit) {
      status = 'maintenance';
      detail = `Lab maintenance (${maintHit.startTime}–${maintHit.endTime})`;
    } else if (activePcCount > 0 && busyBookings.length >= activePcCount) {
      status = 'reserved';
      detail = `All ${activePcCount} workstations reserved`;
    } else if (busyBookings.length > 0) {
      detail = `${activePcCount - busyBookings.length} of ${activePcCount} PCs free`;
    }

    return {
      id: lab.id,
      kind: 'lab',
      category: lab.category || lab.type || 'LPC',
      name: lab.name || 'Laboratory',
      roomNumber: lab.room || lab.name || '',
      building: bld,
      floor: floorKey,
      floorLabel: formatFloorLabel(floorKey),
      capacity: lab.capacity ?? activePcCount,
      roomType: `${lab.category || lab.type || 'LPC'} Laboratory`,
      facilities: Array.isArray(lab.equipment) ? lab.equipment : (lab.resources || []),
      status,
      detail,
      ...(includeNext ? { nextScheduled: null } : {}),
    };
  });

  const allSpaces = [...mappedClassrooms, ...mappedLabs].sort((a, b) =>
    a.building.localeCompare(b.building) ||
    a.floor.localeCompare(b.floor, undefined, { numeric: true }) ||
    String(a.roomNumber || a.name).localeCompare(String(b.roomNumber || b.name), undefined, { numeric: true })
  );

  const buildingsSummaryMap = new Map();
  allSpaces.forEach((space) => {
    if (!buildingsSummaryMap.has(space.building)) {
      buildingsSummaryMap.set(space.building, { building: space.building, floors: new Set(), total: 0, free: 0 });
    }
    const entry = buildingsSummaryMap.get(space.building);
    entry.floors.add(space.floor);
    entry.total += 1;
    if (space.status === 'free') entry.free += 1;
  });

  const buildings = [...buildingsSummaryMap.values()].map((b) => ({
    building: b.building,
    floors: [...b.floors].sort((x, y) => Number(x) - Number(y)).map((f) => ({ floor: f, label: formatFloorLabel(f) })),
    total: b.total,
    free: b.free,
  }));

  const filteredSpaces = allSpaces.filter((space) => {
    if (filterBuilding && space.building.toLowerCase() !== filterBuilding) return false;
    if (filterFloor !== '' && space.floor !== filterFloor) return false;
    return true;
  });

  const summary = {
    total: filteredSpaces.length,
    free: filteredSpaces.filter((s) => s.status === 'free').length,
    inClass: filteredSpaces.filter((s) => s.status === 'in_class').length,
    reserved: filteredSpaces.filter((s) => s.status === 'reserved').length,
    maintenance: filteredSpaces.filter((s) => s.status === 'maintenance').length,
  };

  return {
    date: queryDate,
    weekday,
    startTime: winStart,
    endTime: winEnd,
    isCustomWindow,
    blackout: activeBlackout ? { title: activeBlackout.title, kind: activeBlackout.kind } : null,
    buildings,
    summary,
    rooms: filteredSpaces,
  };
}
