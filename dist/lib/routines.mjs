import { addDays, zonedDateTime } from './dates.mjs';

const MINUTE = 60_000;
const KINDS = new Set(['work', 'personal', 'commute', 'class', 'other']);
const MAX_ROUTINES = 100;
const DEFAULT_AVAILABILITY = {
  0: [], 1: [{ start: '19:00', end: '22:00' }], 2: [{ start: '19:00', end: '22:00' }],
  3: [{ start: '19:00', end: '22:00' }], 4: [{ start: '19:00', end: '22:00' }],
  5: [{ start: '19:00', end: '22:00' }], 6: [],
};

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
  return value;
}

function text(value, label, max = 300) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new TypeError(`${label} must be nonempty text of at most ${max} characters.`);
  }
  return value.trim();
}

function calendarDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError(`${label} must be a real YYYY-MM-DD date.`);
  try { return addDays(value, 0); }
  catch { throw new RangeError(`${label} must be a real YYYY-MM-DD date.`); }
}

function timezoneName(value) {
  const zone = text(value, 'Timezone', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0); }
  catch { throw new RangeError(`Unknown timezone: ${zone}. Use a supported IANA timezone such as America/Phoenix.`); }
  return zone;
}

function clock(value, label, allowMidnightEnd = false) {
  if (typeof value !== 'string' || (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && !(allowMidnightEnd && value === '24:00'))) {
    throw new RangeError(`${label} must use HH:mm from 00:00 to ${allowMidnightEnd ? '24:00 (midnight)' : '23:59'}.`);
  }
  return value;
}

function minuteNumber(value, label, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${label} must be a whole number of minutes from 0 to ${max}.`);
  }
  return value;
}

function weekday(date) {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** Validate a single recurring commitment without adding absent date bounds. */
export function sanitizeRoutine(input, index = 0) {
  const label = `Routine ${index + 1}`;
  const raw = object(input, label);
  const id = text(raw.id, `${label} ID`, 200);
  const title = text(raw.title, `${label} title`);
  if (!KINDS.has(raw.kind)) throw new RangeError(`${label} kind must be work, personal, commute, class, or other.`);
  if (!Array.isArray(raw.days) || raw.days.length > 7 || raw.days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new RangeError(`${label} days must be weekday numbers from 0 (Sunday) to 6 (Saturday).`);
  }
  const start = clock(raw.start, `${label} start`);
  const end = clock(raw.end, `${label} end`, true);
  if (end <= start) throw new RangeError(`${label} must end after it starts on the same day. Split an overnight commitment into separate days.`);
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') throw new TypeError(`${label} enabled must be true or false.`);
  const result = { id, title, kind: raw.kind, days: [...new Set(raw.days)].sort((a, b) => a - b), start, end, enabled: raw.enabled ?? true };
  if (Object.hasOwn(raw, 'startDate')) result.startDate = calendarDate(raw.startDate, `${label} start date`);
  if (Object.hasOwn(raw, 'endDate')) result.endDate = calendarDate(raw.endDate, `${label} end date`);
  if (result.startDate && result.endDate && result.startDate > result.endDate) throw new RangeError(`${label} end date must be on or after its start date.`);
  if (Object.hasOwn(raw, 'excludedDates')) {
    if (!Array.isArray(raw.excludedDates) || raw.excludedDates.length > 1000) throw new RangeError(`${label} excluded dates must be an array of at most 1,000 dates.`);
    result.excludedDates = [...new Set(raw.excludedDates.map(date => calendarDate(date, `${label} excluded date`)))].sort();
  }
  return result;
}

function routineList(value) {
  if (!Array.isArray(value) || value.length > MAX_ROUTINES) throw new RangeError(`Recurring commitments must be an array of at most ${MAX_ROUTINES} routines.`);
  const routines = value.map(sanitizeRoutine);
  const ids = new Set();
  for (const routine of routines) {
    if (ids.has(routine.id)) throw new RangeError(`Duplicate routine ID: ${routine.id}. Each routine needs its own ID.`);
    ids.add(routine.id);
  }
  return routines;
}

/**
 * Expand local weekday routines into ordinary busy calendar events.
 * IDs depend on routine identity and local occurrence date, not the horizon.
 * Date bounds are inclusive. DST resolution follows dates.mjs.
 */
export function expandRoutines(routines = [], { startDate, days = 7, timezone = 'America/Phoenix' } = {}) {
  const firstDate = calendarDate(startDate, 'Expansion start date');
  const zone = timezoneName(timezone);
  if (!Number.isInteger(days) || days < 0 || days > 366) throw new RangeError('Routine expansion must cover 0 to 366 whole days.');
  const clean = routineList(routines);
  const excludedDates = new Map(clean.map(routine => [routine.id, new Set(routine.excludedDates || [])]));
  const events = [];
  for (let offset = 0; offset < days; offset++) {
    const date = addDays(firstDate, offset);
    const day = weekday(date);
    for (const routine of clean) {
      if (!routine.enabled || !routine.days.includes(day) || (routine.startDate && date < routine.startDate) || (routine.endDate && date > routine.endDate) || excludedDates.get(routine.id).has(date)) continue;
      const start = zonedDateTime(date, routine.start, zone);
      const end = zonedDateTime(date, routine.end, zone);
      if (Date.parse(end) <= Date.parse(start)) {
        throw new RangeError(`Routine "${routine.title}" has no valid duration on ${date} after a timezone clock change. Adjust that routine's times.`);
      }
      const id = `routine:${encodeURIComponent(routine.id)}:${date}`;
      events.push({ id, uid: id, sourceId: 'routine', routineId: routine.id, kind: routine.kind,
        title: routine.title, start, end, allDay: false, transparent: false });
    }
  }
  return events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

function weekdayMap(value, label) {
  object(value, label);
  for (const key of Object.keys(value)) if (!/^[0-6]$/.test(key)) throw new RangeError(`${label} keys must be weekday numbers 0 to 6.`);
  return value;
}

/** Match common course-code spelling while still allowing full course names. */
export function normalizeCourseCode(value) {
  const raw = String(value ?? '').normalize('NFKC').trim().toUpperCase();
  const code = /(?:^|[^A-Z0-9])([A-Z]{2,6})[\s-]*(\d{2,4}[A-Z]?)(?=$|[^A-Z0-9])/.exec(raw);
  return code ? `${code[1]}${code[2]}` : raw.replace(/[^A-Z0-9]/g, '');
}

/** Validate an imported planning setup. This never applies it to saved state. */
export function validatePlanningSetup(input) {
  const raw = object(input, 'Planning setup');
  if (raw.type !== 'nextstep-planning-setup' || raw.version !== 1) throw new RangeError('Use a nextstep-planning-setup file with version 1.');
  const result = { type: raw.type, version: 1, timezone: timezoneName(raw.timezone), routines: routineList(raw.routines),
    availability: {}, dailyMaxByDay: {}, weeklyTargets: [] };
  const availability = weekdayMap(raw.availability, 'Availability');
  for (let day = 0; day < 7; day++) {
    const windows = availability[day] ?? [];
    if (!Array.isArray(windows) || windows.length > 5) throw new RangeError(`Availability for weekday ${day} must contain at most five windows.`);
    result.availability[day] = windows.map((inputWindow, index) => {
      const label = `Availability window ${index + 1} for weekday ${day}`;
      const window = object(inputWindow, label);
      const start = clock(window.start, `${label} start`), end = clock(window.end, `${label} end`, true);
      if (end <= start) throw new RangeError(`${label} must end after it starts on the same day.`);
      return { start, end };
    });
  }
  for (const [day, value] of Object.entries(weekdayMap(raw.dailyMaxByDay, 'Daily limits'))) {
    result.dailyMaxByDay[day] = minuteNumber(value, `Daily limit for weekday ${day}`, 720);
  }
  if (!Array.isArray(raw.weeklyTargets) || raw.weeklyTargets.length > 100) throw new RangeError('Weekly targets must be an array of at most 100 courses.');
  const targets = new Set();
  result.weeklyTargets = raw.weeklyTargets.map((inputTarget, index) => {
    const label = `Weekly target ${index + 1}`;
    const target = object(inputTarget, label);
    const course = text(target.course, `${label} course`);
    const key = normalizeCourseCode(course);
    if (!key) throw new RangeError(`${label} needs a course name or code.`);
    if (targets.has(key)) throw new RangeError(`Duplicate weekly target for ${course}.`);
    targets.add(key);
    return { course, minutes: minuteNumber(target.minutes, `${label} minutes`, 10080) };
  });
  if (Object.hasOwn(raw, 'label')) result.label = text(raw.label, 'Planning setup label');
  if (Object.hasOwn(raw, 'notes')) {
    if (!Array.isArray(raw.notes) || raw.notes.length > 50 || raw.notes.some(note => typeof note !== 'string' || note.length > 2000)) {
      throw new TypeError('Planning setup notes must be an array of at most 50 short text notes.');
    }
    result.notes = raw.notes.map(note => note.trim());
  }
  return result;
}

/**
 * Replace routines and schedule preferences only after validating the whole file.
 * Unmatched target courses are reported; assignments and history are untouched.
 */
export function applyPlanningSetup(state, input) {
  object(state, 'Planner state');
  const setup = validatePlanningSetup(input);
  const courses = Array.isArray(state.courses) ? state.courses : [];
  const targets = new Map();
  const warnings = [];
  for (const target of setup.weeklyTargets) {
    const key = normalizeCourseCode(target.course);
    const matches = courses.map((course, index) => ({ course, index })).filter(({ course }) =>
      [course.name, course.code, course.sourceCourseCode].filter(value => typeof value === 'string' && value.trim())
        .some(value => normalizeCourseCode(value) === key));
    if (matches.length > 1) throw new RangeError(`Weekly target "${target.course}" matches more than one course. Rename or identify the intended course before applying this setup.`);
    if (!matches.length) {
      warnings.push(`No saved course matches "${target.course}". Its weekly target was not applied; add or rename the course and reapply the setup.`);
      continue;
    }
    const index = matches[0].index;
    if (targets.has(index)) throw new RangeError(`More than one weekly target matches "${matches[0].course.name}". Keep only one target for that course.`);
    targets.set(index, target.minutes);
  }
  const next = structuredClone(state);
  next.routines = setup.routines;
  next.prefs = { ...(next.prefs ?? {}), timezone: setup.timezone, availability: setup.availability, dailyMaxByDay: setup.dailyMaxByDay };
  next.courses = courses.map((course, index) => ({ ...structuredClone(course), ...(targets.has(index) ? { weeklyTargetMinutes: targets.get(index) } : {}) }));
  return { state: next, warnings };
}

function instant(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

function mergeIntervals(intervals) {
  const sorted = intervals.filter(item => item.end > item.start).map(item => ({ ...item })).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const item of sorted) {
    const previous = merged.at(-1);
    if (previous && item.start <= previous.end) previous.end = Math.max(previous.end, item.end);
    else merged.push(item);
  }
  return merged;
}

function subtractIntervals(windows, busy) {
  const free = [];
  for (const window of windows) {
    let cursor = window.start;
    for (const item of busy) {
      if (item.end <= cursor) continue;
      if (item.start >= window.end) break;
      if (item.start > cursor) free.push({ start: cursor, end: Math.min(item.start, window.end) });
      cursor = Math.max(cursor, item.end);
      if (cursor >= window.end) break;
    }
    if (cursor < window.end) free.push({ start: cursor, end: window.end });
  }
  return free;
}

function flexibleClock(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value));
  if (!match) return NaN;
  const hour = Number(match[1]), minute = Number(match[2]);
  return hour > 24 || minute > 59 || (hour === 24 && minute !== 0) ? NaN : hour * 60 + minute;
}

/**
 * Capacity for seven local dates, before individual task deadlines/releases.
 * availableMinutes is free window time. usableMinutes applies daily limits and
 * focus/break packing. Fragments shorter than minBlockMinutes are not counted.
 * This is an estimate of new study capacity, not a promise every task will fit.
 */
export function weeklyCapacity({ routines = [], events = [], prefs = {}, weekStart } = {}) {
  const firstDate = calendarDate(weekStart, 'Week start');
  const zone = timezoneName(prefs.timezone || 'America/Phoenix');
  const warnings = [];
  const warn = message => { if (!warnings.includes(message)) warnings.push(message); };
  const pref = (name, fallback, minimum, maximum = Infinity) => {
    const value = prefs[name];
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum) return value;
    warn(`Invalid ${name}; the default ${fallback} was used for the capacity estimate.`);
    return fallback;
  };
  const sessionMs = Math.round(pref('sessionMinutes', 60, 5) * MINUTE);
  const minimumMs = Math.min(sessionMs, Math.round(pref('minBlockMinutes', 15, 5) * MINUTE));
  const breakMs = Math.round(pref('breakMinutes', 15, 0) * MINUTE);
  const defaultCap = Math.round(pref('dailyMaxMinutes', 180, 0) * MINUTE);
  const caps = {};
  if (prefs.dailyMaxByDay && typeof prefs.dailyMaxByDay === 'object' && !Array.isArray(prefs.dailyMaxByDay)) {
    for (let day = 0; day < 7; day++) {
      if (!Object.hasOwn(prefs.dailyMaxByDay, day)) continue;
      const value = prefs.dailyMaxByDay[day];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 720) caps[day] = Math.round(value * MINUTE);
      else warn(`Invalid daily limit for weekday ${day}; the default daily limit was used.`);
    }
  }
  let availability = prefs.availability ?? DEFAULT_AVAILABILITY;
  if (!availability || typeof availability !== 'object' || Array.isArray(availability)) {
    warn('Invalid availability; default study windows were used for the capacity estimate.');
    availability = DEFAULT_AVAILABILITY;
  }
  const windowsByDay = {};
  for (let day = 0; day < 7; day++) {
    windowsByDay[day] = [];
    const entries = availability[day] ?? [];
    if (!Array.isArray(entries)) { warn(`Invalid availability for weekday ${day} was ignored.`); continue; }
    for (const window of entries) {
      const start = flexibleClock(window?.start), end = flexibleClock(window?.end);
      if (![start, end].every(Number.isFinite) || start >= 1440 || start === end) {
        warn(`An invalid availability window for weekday ${day} was ignored.`);
        continue;
      }
      windowsByDay[day].push({ start: window.start, end: window.end, overnight: end < start });
    }
  }
  if (!Array.isArray(events)) throw new TypeError('Calendar events must be an array.');
  const busy = [];
  const routineEvents = expandRoutines(routines, { startDate: firstDate, days: 7, timezone: zone });
  const overlapPairs = new Set();
  for (let i = 0; i < routineEvents.length; i++) {
    const current = routineEvents[i];
    for (let j = i + 1; j < routineEvents.length; j++) {
      const other = routineEvents[j];
      if (Date.parse(other.start) >= Date.parse(current.end)) break;
      const pair = [current.routineId, other.routineId].sort().join('\u0000');
      if (current.routineId !== other.routineId && !overlapPairs.has(pair)) {
        warn(`Recurring commitments "${current.title}" and "${other.title}" overlap. Their shared time is counted only once; review the commitment times.`);
        overlapPairs.add(pair);
      }
    }
  }
  for (const event of [...events, ...routineEvents]) {
    if (!event || event.transparent) continue;
    const start = instant(event.start), end = instant(event.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      warn(`Calendar event "${event.title || event.id || 'Untitled'}" has invalid times and could not reduce capacity.`);
      continue;
    }
    if (end > start) busy.push({ start, end });
  }
  const occupied = mergeIntervals(busy);
  const byDay = [];
  let nextAllowed = -Infinity;
  for (let offset = 0; offset < 7; offset++) {
    const date = addDays(firstDate, offset);
    const dayStart = Date.parse(zonedDateTime(date, '00:00', zone));
    const dayEnd = Date.parse(zonedDateTime(addDays(date, 1), '00:00', zone));
    const windows = [];
    for (const origin of [addDays(date, -1), date]) {
      for (const window of windowsByDay[weekday(origin)]) {
        if (origin !== date && !window.overnight) continue;
        const start = Math.max(dayStart, Date.parse(zonedDateTime(origin, window.start, zone)));
        const end = Math.min(dayEnd, Date.parse(zonedDateTime(window.overnight ? addDays(origin, 1) : origin, window.end, zone)));
        if (end > start) windows.push({ start, end });
        else if (origin === date) warn(`A study window has no duration on ${date} after a timezone clock change.`);
      }
    }
    const merged = mergeIntervals(windows);
    const free = subtractIntervals(merged, occupied);
    const windowMs = merged.reduce((sum, window) => sum + window.end - window.start, 0);
    const availableMs = free.reduce((sum, window) => sum + window.end - window.start, 0);
    const cap = caps[weekday(date)] ?? defaultCap;
    let used = 0;
    for (const window of free) {
      let cursor = Math.max(window.start, nextAllowed);
      while (cursor < window.end && used < cap) {
        const length = Math.min(sessionMs, window.end - cursor, cap - used);
        if (length < minimumMs) break;
        used += length;
        nextAllowed = cursor + length + breakMs;
        cursor = nextAllowed;
      }
    }
    byDay.push({ date, windowMinutes: windowMs / MINUTE, busyMinutes: (windowMs - availableMs) / MINUTE,
      availableMinutes: availableMs / MINUTE, usableMinutes: used / MINUTE });
  }
  return { availableMinutes: byDay.reduce((sum, day) => sum + day.availableMinutes, 0),
    usableMinutes: byDay.reduce((sum, day) => sum + day.usableMinutes, 0), byDay, warnings };
}
