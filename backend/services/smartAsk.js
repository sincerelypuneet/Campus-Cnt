// backend/services/smartAsk.js — Deterministic natural-language query parser & live CampusSpace advisor

import db from '../db.js';
import { isValidDateKey, minuteOfDay } from './classroomAvailability.js';
import { currentAvailability } from './teacherAvailability.js';
import { findActiveBlackoutForDate } from './policyAndNotifications.js';
import { expandApprovedEventsToReservations } from './smartCampusOps.js';
import { searchUnifiedResources, validateUnifiedSearch } from './unifiedSearch.js';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysKey(date, deltaDays) {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate() + deltaDays);
  return localDateKey(copy);
}

function nextWeekdayDateKey(now, targetWeekdayIdx) {
  const cur = now.getDay();
  let diff = (targetWeekdayIdx - cur + 7) % 7;
  if (diff === 0) diff = 7;
  return addDaysKey(now, diff);
}

function to24Hour(hourRaw, minRaw, meridiem) {
  let h = Number(hourRaw);
  const m = Number(minRaw || 0);
  if (Number.isNaN(h) || Number.isNaN(m) || m < 0 || m > 59) return null;
  if (meridiem) {
    const mer = meridiem.toUpperCase();
    if (h < 1 || h > 12) return null;
    h %= 12;
    if (mer === 'PM') h += 12;
  } else if (h < 0 || h > 23) {
    return null;
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function defaultUpcomingWindow(now) {
  const curMin = now.getHours() * 60 + now.getMinutes();
  const roundedStartMin = Math.max(8 * 60, Math.min(19 * 60, Math.ceil((curMin + 5) / 30) * 30));
  const startH = Math.floor(roundedStartMin / 60);
  const startM = roundedStartMin % 60;
  const endMin = Math.min(20 * 60, roundedStartMin + 60);
  const endH = Math.floor(endMin / 60);
  const endM = endMin % 60;
  return {
    startTime: `${String(startH).padStart(2, '0')}:${String(startM).padStart(2, '0')}`,
    endTime: `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`,
  };
}

export function parseSmartAskQuery(rawQuery, { now = new Date(), buildings = [], facilities = [] } = {}) {
  const query = String(rawQuery || '').trim();
  const lower = query.toLowerCase();

  // 1. Date extraction
  let date = localDateKey(now);
  let dateLabel = 'today';
  const explicitDateMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(lower);
  if (explicitDateMatch && isValidDateKey(explicitDateMatch[1])) {
    date = explicitDateMatch[1];
    dateLabel = date;
  } else if (/\btomorrow\b|\btmrw\b/.test(lower)) {
    date = addDaysKey(now, 1);
    dateLabel = 'tomorrow';
  } else {
    for (let i = 0; i < WEEKDAYS.length; i += 1) {
      if (new RegExp(`\\b${WEEKDAYS[i]}\\b`, 'i').test(lower)) {
        date = nextWeekdayDateKey(now, i);
        dateLabel = WEEKDAYS[i];
        break;
      }
    }
  }

  // 2. Time range extraction
  let startTime = null;
  let endTime = null;
  const rangePattern = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|to|–|until|till)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
  const rangeMatch = rangePattern.exec(lower);
  if (rangeMatch) {
    // Infer meridiem from second operand if first omits it (e.g. "2 to 4pm")
    const mer1 = rangeMatch[3] || (rangeMatch[6] && Number(rangeMatch[1]) <= Number(rangeMatch[4]) ? rangeMatch[6] : '');
    const mer2 = rangeMatch[6] || rangeMatch[3] || '';
    const s = to24Hour(rangeMatch[1], rangeMatch[2], mer1);
    const e = to24Hour(rangeMatch[4], rangeMatch[5], mer2);
    if (s && e && minuteOfDay(s) < minuteOfDay(e)) {
      startTime = s;
      endTime = e;
    }
  } else {
    const singlePattern = /\b(?:at|from|after)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
    const singleMatch = singlePattern.exec(lower);
    if (singleMatch) {
      const s = to24Hour(singleMatch[1], singleMatch[2], singleMatch[3]);
      if (s) {
        const sMin = minuteOfDay(s);
        const eMin = Math.min(22 * 60, sMin + 60);
        startTime = s;
        endTime = `${String(Math.floor(eMin / 60)).padStart(2, '0')}:${String(eMin % 60).padStart(2, '0')}`;
      }
    } else if (/\bmorning\b/.test(lower)) {
      startTime = '09:00';
      endTime = '12:00';
    } else if (/\bafternoon\b/.test(lower)) {
      startTime = '14:00';
      endTime = '17:00';
    } else if (/\bevening\b/.test(lower)) {
      startTime = '17:00';
      endTime = '19:30';
    }
  }

  const timeProvided = Boolean(startTime && endTime);
  if (!timeProvided) {
    const fallback = defaultUpcomingWindow(now);
    startTime = fallback.startTime;
    endTime = fallback.endTime;
  }

  // 3. Seating capacity extraction
  let minCapacity = 1;
  const capMatch = /\b(?:for|capacity|seats?|students?|people)\s*(\d{1,4})\b|\b(\d{1,4})\s*(?:seats?|students?|capacity|\+)\b/i.exec(lower);
  if (capMatch) {
    const parsedCap = Number(capMatch[1] || capMatch[2]);
    if (Number.isInteger(parsedCap) && parsedCap >= 1 && parsedCap <= 2000) {
      minCapacity = parsedCap;
    }
  }

  // 4. Building extraction
  let building = '';
  for (const b of buildings) {
    if (b && lower.includes(b.toLowerCase())) {
      building = b;
      break;
    }
  }
  if (!building) {
    if (/\bai\s*building\b|\bin\s+ai\b|\bai\s+block\b|\bai\s+lab\b/.test(lower)) {
      building = buildings.find((b) => /ai/i.test(b)) || 'AI Building';
    } else if (/\bmain\b/.test(lower)) {
      building = buildings.find((b) => /main/i.test(b)) || 'Main Building';
    } else if (/\btech|\bcomplex\b/.test(lower)) {
      building = buildings.find((b) => /tech/i.test(b)) || 'Technology Complex';
    }
  }

  // 5. Facility / equipment keyword extraction
  const matchedFacilities = [];
  const commonFacilities = ['ac', 'projector', 'whiteboard', 'smart board', 'microphone', 'audio', 'gpu', 'linux', 'printer'];
  const allFacilityTokens = [...new Set([...commonFacilities, ...facilities.map((f) => String(f).toLowerCase())])];
  for (const fac of allFacilityTokens) {
    if (!fac) continue;
    const escaped = fac.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
      matchedFacilities.push(fac);
    }
  }

  // 6. Intent determination
  let intent = 'classroom_search';
  if (/\bmap\b|\bdirection|\blocate\b|\bwhere is\b|\bunimap\b|\bfloor\b/.test(lower)) {
    intent = 'map';
  } else if (/\bbroken\b|\bissue\b|\breport\b|\bfix\b|\bmaintenance\b/.test(lower)) {
    intent = 'report_issue';
  } else if (/\brecurring\b|\bevery week\b|\bweekly\b|\bbiweekly\b|\bseries\b/.test(lower)) {
    intent = 'recurring';
  } else if (/\bteacher\b|\bprof\b|\bfaculty\b|\bsir\b|\bmadam\b|\bma'?am\b|\bdr\.\s|\bdr\b|\boffice\s*hours?\b/.test(lower)) {
    intent = 'teacher_search';
  } else if (/\bhpc\b|\blpc\b|\bcomputer\b|\bpc\b|\bworkstation|\blab\b/.test(lower) && !/\bclassroom\b|\blecture\b|\bhall\b/.test(lower)) {
    intent = 'lab_search';
  } else if (!/\broom\b|\bclassroom\b|\bhall\b|\bauditorium\b|\bfree\b|\bavailable\b|\bbook\b|\bseats?\b/.test(lower) && !timeProvided && !building && !matchedFacilities.length && minCapacity === 1) {
    intent = 'teacher_search';
  }

  const labCategory = /\bhpc\b|\bhigh performance\b|\bgpu\b/.test(lower)
    ? 'HPC'
    : /\blpc\b|\blow performance\b/.test(lower)
      ? 'LPC'
      : '';

  const resourceType = intent === 'lab_search'
    ? (labCategory === 'LPC' || /\bpc\b|\bworkstation/.test(lower) ? 'computer' : 'computer_lab')
    : 'classroom';

  return {
    query,
    intent,
    date,
    dateLabel,
    startTime,
    endTime,
    timeProvided,
    minCapacity,
    building,
    facilities: matchedFacilities,
    labCategory,
    resourceType,
  };
}

export async function executeSmartAsk({ query, now = new Date() }) {
  const [classrooms, laboratories, timetable, classroomReservations, classroomMaintenance, maintenance, labBookings, eventRequests, blackouts, teachers, departments, subjects] = await Promise.all([
    db.read('classrooms.json'),
    db.read('laboratories.json'),
    db.read('timetable.json'),
    db.read('classroom_reservations.json'),
    db.read('classroom_maintenance.json'),
    db.read('maintenance.json'),
    db.read('lab_bookings.json'),
    db.read('event_requests.json'),
    db.read('blackouts.json'),
    db.read('teachers.json'),
    db.read('departments.json'),
    db.read('subjects.json'),
  ]);

  const knownBuildings = [...new Set([
    ...(classrooms || []).map((c) => c?.building).filter(Boolean),
    ...(laboratories || []).map((l) => l?.building).filter(Boolean),
  ])];
  const knownFacilities = [...new Set([
    ...(classrooms || []).flatMap((c) => c?.facilities || c?.resources || []).filter(Boolean),
    ...(laboratories || []).flatMap((l) => l?.equipment || l?.resources || []).filter(Boolean),
  ])];

  const parsed = parseSmartAskQuery(query, { now, buildings: knownBuildings, facilities: knownFacilities });
  const activeTeachers = (teachers || []).filter((t) => t && t.active !== false);

  if (parsed.intent === 'map') {
    return {
      intent: 'map',
      parsed,
      summary: parsed.building
        ? `Open the interactive campus map filtered to ${parsed.building}.`
        : 'Open the MITS Gwalior interactive floor-by-floor availability map.',
      recommendations: [],
      quickAction: {
        label: 'Open Live Floor Map',
        view: 'map',
        href: `campus-map.html?from=student${parsed.building ? `&building=${encodeURIComponent(parsed.building)}` : ''}`,
      },
    };
  }

  if (parsed.intent === 'report_issue') {
    return {
      intent: 'report_issue',
      parsed,
      summary: 'Submit a facility or equipment issue ticket to Campus Admin.',
      recommendations: [],
      quickAction: { label: 'Open Issue Reporter', view: 'requests' },
    };
  }

  if (parsed.intent === 'recurring') {
    return {
      intent: 'recurring',
      parsed,
      summary: 'Use the Recurring Weekly Series planner in My Bookings & Requests to reserve across multiple weeks.',
      recommendations: [],
      quickAction: { label: 'Open Recurring Planner', view: 'requests' },
    };
  }

  // Teacher lookup if intent is teacher_search (or if a teacher's name strongly matches)
  const stopWords = /\b(find|teacher|prof|professor|faculty|sir|madam|maam|who|is|free|today|tomorrow|available|office|hours|for|me|the|in|at|on|right|now)\b/gi;
  const cleanSearchWords = query.toLowerCase().replace(stopWords, ' ').replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter((w) => w.length >= 2);
  const deptById = new Map((departments || []).map((d) => [d.id, d.name]));
  const subjById = new Map((subjects || []).map((s) => [s.id, s.name]));

  if (parsed.intent === 'teacher_search') {
    const scored = activeTeachers.map((t) => {
      const tt = (timetable || []).filter((e) => e && e.active !== false && e.teacherId === t.id);
      const dept = t.department || deptById.get(t.departmentId) || '';
      const subjs = [
        ...(Array.isArray(t.subjectsTaught) ? t.subjectsTaught : [t.subjectsTaught]),
        ...tt.map((e) => e.subjectName || subjById.get(e.subjectId)),
      ].filter(Boolean);
      const hay = [t.fullName, t.email, dept, t.designation, t.specialization, ...subjs].join(' ').toLowerCase();
      let score = 0;
      cleanSearchWords.forEach((w) => {
        if (hay.includes(w)) score += 1;
      });
      if (!cleanSearchWords.length) score = 1;
      const status = currentAvailability(tt, parsed.date, now);
      return { teacher: t, dept, subjs: [...new Set(subjs)], status, score };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.teacher.fullName.localeCompare(b.teacher.fullName));

    const recommendations = scored.slice(0, 6).map(({ teacher, dept, subjs, status }) => ({
      kind: 'teacher',
      id: teacher.id,
      title: teacher.fullName,
      subtitle: [teacher.designation || 'Faculty', dept].filter(Boolean).join(' · '),
      detail: subjs.slice(0, 3).join(', ') || 'View profile & office hours',
      status: status.status || 'Not scheduled',
      actionLabel: 'View Profile',
      teacherId: teacher.id,
    }));

    return {
      intent: 'teacher_search',
      parsed,
      summary: recommendations.length
        ? `Found ${recommendations.length} matching faculty member(s).`
        : 'No matching faculty found — try another name, subject, or search classrooms instead.',
      recommendations,
      quickAction: { label: 'Browse All Faculty', view: 'teachers', href: 'find-teacher.html' },
    };
  }

  // Unified space search (Classrooms / Computer Labs / Workstations)
  const pauseClasses = Boolean(findActiveBlackoutForDate(parsed.date, blackouts, { requireClassPause: true }));
  const mergedReservations = [
    ...(Array.isArray(classroomReservations) ? classroomReservations : []),
    ...expandApprovedEventsToReservations(eventRequests),
  ];

  const facilityQuery = parsed.facilities.filter((f) => !['hpc', 'lpc'].includes(f)).join(' ');
  const criteriaValidation = validateUnifiedSearch({
    resourceType: parsed.resourceType,
    date: parsed.date,
    startTime: parsed.startTime,
    endTime: parsed.endTime,
    minCapacity: parsed.minCapacity,
    building: parsed.building,
    facilities: facilityQuery,
    availableOnly: true,
    sortBy: parsed.minCapacity > 1 ? 'capacity' : 'name',
    sortOrder: 'asc',
  });
  if (criteriaValidation.error) {
    return {
      intent: parsed.intent,
      parsed,
      summary: criteriaValidation.error,
      recommendations: [],
    };
  }
  const results = searchUnifiedResources({
    criteria: criteriaValidation.value,
    classrooms,
    timetable: pauseClasses ? [] : timetable,
    classroomReservations: mergedReservations,
    classroomMaintenance,
    maintenance,
    laboratories,
    labBookings,
  });

  const filteredByCategory = parsed.labCategory
    ? results.filter((r) => String(r.category || '').toUpperCase() === parsed.labCategory)
    : results;

  const recommendations = filteredByCategory.slice(0, 6).map((item) => ({
    kind: item.resourceType,
    id: item.id,
    labId: item.labId || (item.resourceType === 'computer_lab' ? item.id : ''),
    computerId: item.computerId || '',
    title: item.name,
    subtitle: [item.building, item.floor !== '' && item.floor !== undefined ? `Floor ${item.floor}` : '', item.capacity ? `${item.capacity} seats` : ''].filter(Boolean).join(' · '),
    detail: (item.facilities || []).slice(0, 4).join(' · ') || item.statusDetail || 'Available',
    status: item.statusLabel || 'Available',
    date: parsed.date,
    startTime: parsed.startTime,
    endTime: parsed.endTime,
    canInstantBookClassroom: item.resourceType === 'classroom',
    canInstantBookLpc: item.resourceType === 'computer',
  }));

  const criteriaSummary = [
    parsed.resourceType === 'classroom' ? 'free classrooms' : parsed.labCategory ? `${parsed.labCategory} labs` : 'labs & workstations',
    parsed.building ? `in ${parsed.building}` : '',
    parsed.minCapacity > 1 ? `for ${parsed.minCapacity}+ seats` : '',
    facilityQuery ? `with ${facilityQuery}` : '',
    `on ${parsed.date} (${parsed.startTime}–${parsed.endTime})`,
  ].filter(Boolean).join(' ');

  return {
    intent: parsed.intent,
    parsed,
    summary: recommendations.length
      ? `Found ${filteredByCategory.length} available match(es) for ${criteriaSummary}.`
      : `No available matches found for ${criteriaSummary}. Try another time window or fewer filters.`,
    recommendations,
    quickAction: {
      label: parsed.resourceType === 'classroom' ? 'Open Classroom Finder' : 'Open Unified Search',
      href: parsed.resourceType === 'classroom' ? 'find-classroom.html' : 'find-resource.html',
    },
  };
}
