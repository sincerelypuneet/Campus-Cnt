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
  const configured = typeof process.env.CAMPUS_TIMEZONE === 'string' ? process.env.CAMPUS_TIMEZONE.trim() : '';
  if (configured) return configured;

  const isNodeTestRunner =
    !process.env.VERCEL &&
    (Boolean(process.env.NODE_TEST_CONTEXT) || process.execArgv.includes('--test'));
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
