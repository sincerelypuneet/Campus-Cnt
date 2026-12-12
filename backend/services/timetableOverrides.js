// backend/services/timetableOverrides.js — Date-bounded exam holds, room reassignments, and temporary class cancellations
import { isValidDateKey, minuteOfDay } from './classroomAvailability.js';

export const OVERRIDE_MODES = ['exam', 'reassign_room', 'cancel_class'];

function weekdayName(dateKey) {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' })
    .format(new Date(`${dateKey}T00:00:00.000Z`));
}

function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && aEnd > bStart;
}

export function validateTimetableOverrideInput(input = {}) {
  const mode = String(input.mode || 'exam').trim().toLowerCase();
  if (!OVERRIDE_MODES.includes(mode)) {
    return { error: `Mode must be one of: ${OVERRIDE_MODES.join(', ')}.` };
  }
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 140) : '';
  if (!title) {
    return { error: 'Enter an override title (e.g. Mid-Sem Exam or Class Relocation).' };
  }
  const startDate = String(input.startDate || input.date || '').trim();
  const endDate = String(input.endDate || startDate).trim();
  if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || endDate < startDate) {
    return { error: 'Enter valid YYYY-MM-DD start and end dates with endDate on or after startDate.' };
  }
  const startTime = String(input.startTime || '').trim();
  const endTime = String(input.endTime || '').trim();
  const sMin = minuteOfDay(startTime);
  const eMin = minuteOfDay(endTime);
  if (sMin === null || eMin === null || eMin <= sMin) {
    return { error: 'Enter valid 24-hour start and end times with endTime after startTime.' };
  }
  const classroomId = typeof input.classroomId === 'string' ? input.classroomId.trim() : '';
  if ((mode === 'exam' || mode === 'reassign_room') && !classroomId) {
    return { error: 'Select a classroom for exam or room-reassignment overrides.' };
  }
  const targetTimetableId = typeof input.targetTimetableId === 'string' ? input.targetTimetableId.trim() : '';
  const teacherId = typeof input.teacherId === 'string' ? input.teacherId.trim() : '';
  if (mode === 'cancel_class' && !classroomId && !targetTimetableId && !teacherId) {
    return { error: 'Select a classroom, teacher, or timetable entry to cancel for this window.' };
  }

  return {
    value: {
      mode,
      title,
      startDate,
      endDate,
      startTime,
      endTime,
      classroomId,
      teacherId,
      targetTimetableId,
      subjectName: typeof input.subjectName === 'string' ? input.subjectName.trim().slice(0, 120) : '',
      subjectCode: typeof input.subjectCode === 'string' ? input.subjectCode.trim().slice(0, 40) : '',
      classOrSemester: typeof input.classOrSemester === 'string' ? input.classOrSemester.trim().slice(0, 80) : '',
      note: typeof input.note === 'string' ? input.note.trim().slice(0, 400) : '',
    },
  };
}

export function overrideAppliesToDate(override, dateKey) {
  if (!override || override.active === false || !isValidDateKey(dateKey)) return false;
  const start = override.startDate || override.date;
  const end = override.endDate || start;
  if (!start) return false;
  return start <= dateKey && dateKey <= end;
}

/**
 * Applies active date-specific timetable overrides (without mutating timetable.json)
 * returning a merged timetable list for `dateKey`.
 */
export function applyTimetableOverridesForDate(timetable = [], overrides = [], dateKey) {
  const activeOverrides = (Array.isArray(overrides) ? overrides : [])
    .filter((o) => overrideAppliesToDate(o, dateKey));
  if (activeOverrides.length === 0) {
    return Array.isArray(timetable) ? timetable : [];
  }

  const weekday = weekdayName(dateKey);
  const cancelRules = activeOverrides.filter((o) => o.mode === 'cancel_class' || (o.mode === 'reassign_room' && o.targetTimetableId));

  const filtered = (Array.isArray(timetable) ? timetable : []).filter((entry) => {
    if (!entry || entry.active === false) return false;
    if (String(entry.day || '').toLowerCase() !== weekday.toLowerCase()) return true;
    const es = minuteOfDay(entry.startTime);
    const ee = minuteOfDay(entry.endTime);

    for (const rule of cancelRules) {
      if (rule.targetTimetableId && entry.id === rule.targetTimetableId) {
        return false;
      }
      if (rule.mode === 'cancel_class' && !rule.targetTimetableId) {
        const rs = minuteOfDay(rule.startTime);
        const re = minuteOfDay(rule.endTime);
        const timeMatch = es === null || ee === null || rs === null || re === null || intervalsOverlap(es, ee, rs, re);
        const roomMatch = !rule.classroomId || entry.classroomId === rule.classroomId;
        const teacherMatch = !rule.teacherId || entry.teacherId === rule.teacherId;
        if (timeMatch && roomMatch && teacherMatch) {
          return false;
        }
      }
    }
    return true;
  });

  const additions = activeOverrides
    .filter((o) => o.mode === 'exam' || o.mode === 'reassign_room')
    .filter((o) => o.classroomId)
    .map((o) => ({
      id: `override-${o.id}-${dateKey}`,
      overrideId: o.id,
      overrideMode: o.mode,
      isOverride: true,
      date: dateKey,
      day: weekday,
      startTime: o.startTime,
      endTime: o.endTime,
      classroomId: o.classroomId,
      classroomNumber: o.classroomNumber || '',
      building: o.building || '',
      floor: o.floor ?? '',
      teacherId: o.teacherId || '',
      subjectName: o.mode === 'exam' ? `Exam: ${o.title}` : (o.subjectName || o.title),
      subjectCode: o.subjectCode || (o.mode === 'exam' ? 'EXAM' : 'OVR'),
      classOrSemester: o.classOrSemester || '',
      active: true,
    }));

  return [...filtered, ...additions];
}
