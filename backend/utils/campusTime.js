import { getEnvVar } from '../runtimeEnv.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAY_INDEX = new Map(WEEKDAYS.map((day, index) => [day.toLowerCase(), index]));
const formatterCache = new Map();

function getFormatter(timeZone) {
  if (!formatterCache.has(timeZone)) {
    formatterCache.set(
      timeZone,
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      })
    );
  }
  return formatterCache.get(timeZone);
}

/**
 * Returns the IANA timezone used for live campus date/time evaluations.
 * Defaults to Asia/Kolkata in production/Vercel, while keeping local Date
 * semantics under `node --test` unless CAMPUS_TIMEZONE or VERCEL is set.
 */
export function defaultCampusTimeZone() {
  const configured = getEnvVar('CAMPUS_TIMEZONE').trim();
  if (configured) return configured;

  const isNodeTestRunner =
    !process.env.VERCEL &&
    (Boolean(process.env.NODE_TEST_CONTEXT) || (Array.isArray(process.execArgv) && process.execArgv.includes('--test')));
  if (isNodeTestRunner) return '';

  return 'Asia/Kolkata';
}

/**
 * Resolves calendar date, weekday, and 24-hour clock components for a moment
 * in the active campus timezone.
 */
export function getCampusNowParts(now = new Date(), timeZone = defaultCampusTimeZone()) {
  const date = now instanceof Date ? now : new Date(now);
  const tz = typeof timeZone === 'string' ? timeZone.trim() : '';

  if (!tz) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const dayIndex = date.getDay();
    const hhmm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    return {
      dateKey: `${year}-${month}-${day}`,
      weekday: WEEKDAYS[dayIndex],
      dayIndex,
      hours,
      minutes,
      hhmm,
      minutesOfDay: hours * 60 + minutes
    };
  }

  const parts = getFormatter(tz).formatToParts(date);
  const map = Object.create(null);
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }

  const rawHour = Number(map.hour);
  const hours = rawHour === 24 ? 0 : rawHour;
  const minutes = Number(map.minute);
  const weekday = map.weekday;
  const dayIndex = WEEKDAY_INDEX.get(String(weekday || '').toLowerCase()) ?? date.getUTCDay();
  const hhmm = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    weekday,
    dayIndex,
    hours,
    minutes,
    hhmm,
    minutesOfDay: hours * 60 + minutes
  };
}

export function campusLocalDateKey(now = new Date(), timeZone = defaultCampusTimeZone()) {
  return getCampusNowParts(now, timeZone).dateKey;
}

export function campusHhMm(now = new Date(), timeZone = defaultCampusTimeZone()) {
  return getCampusNowParts(now, timeZone).hhmm;
}

export function addDaysToDateKey(dateKey, deltaDays = 0) {
  const base = new Date(`${dateKey}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + deltaDays);
  const y = base.getUTCFullYear();
  const m = String(base.getUTCMonth() + 1).padStart(2, '0');
  const d = String(base.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function partsToUtcMs(parts) {
  const [year, month, day] = String(parts.dateKey || '').split('-').map(Number);
  return Date.UTC(year, month - 1, day, Number(parts.hours || 0), Number(parts.minutes || 0), 0, 0);
}

/**
 * Converts a YYYY-MM-DD + HH:MM campus slot into epoch milliseconds in the
 * active campus IANA timezone (so UTC servers evaluate IST slots accurately).
 */
export function campusDateTimeMs(dateKey, hhmm, timeZone = defaultCampusTimeZone()) {
  const dParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || '').trim());
  const tParts = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!dParts || !tParts) return null;

  const year = Number(dParts[1]);
  const month = Number(dParts[2]);
  const day = Number(dParts[3]);
  const hour = Number(tParts[1]);
  const minute = Number(tParts[2]);

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  const tz = typeof timeZone === 'string' ? timeZone.trim() : '';
  if (!tz) {
    return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  }

  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const firstPass = getCampusNowParts(new Date(targetUtcMs), tz);
  let candidateMs = targetUtcMs - (partsToUtcMs(firstPass) - targetUtcMs);
  const secondPass = getCampusNowParts(new Date(candidateMs), tz);
  const drift = targetUtcMs - partsToUtcMs(secondPass);
  if (drift !== 0) {
    candidateMs += drift;
  }
  return candidateMs;
}
