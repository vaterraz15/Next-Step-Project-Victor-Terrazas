import ICAL from '../vendor/ical.mjs';
import { localDateKey, zonedDateTime } from './dates.mjs';

const DEFAULT_ZONE = 'America/Phoenix';
const MAX_OCCURRENCES = 5000;
const MAX_RECURRENCE_STEPS = 25000;
const MONTH_NAMES = 'January February March April May June July August September October November December'.split(' ');
const MONTH_PATTERN = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_PATTERNS = [
  /\b(\d{4})-(\d{1,2})-(\d{1,2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/i,
  new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, 'i'),
  /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/,
  new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?(?:\\s+(\\d{4}))?`, 'i'),
];
const DURATION_PATTERN = /\b(\d+(?:\.\d+)?)\s*(hours?|hrs?|h)\s*(?:(?:and\s*)?(\d+(?:\.\d+)?)\s*(minutes?|mins?|m))?\b|\b(\d+(?:\.\d+)?)\s*(minutes?|mins?|m)\b/gi;
const TASK_PATTERN = /\b(?:assignments?|quizzes|quiz|exams?|discussions?|reflections?|projects?|read(?:ing)?|watch|videos?|activities|activity|labs?|worksheets?|essays?|papers?|case study|journals?|homework|presentations?|problem sets?|research|draft|submit|complete)\b/i;
const FIELD_PATTERN = /\b(due(?:\s+date)?|deadline|available(?:\s+(?:from|on|at))?|opens?|released?|estimated(?:\s+(?:time|duration|hours?|minutes?))?|estimate|duration|time required)\s*[:=]?\s*/gi;
const unique = values => [...new Set(values.filter(Boolean))];
const clean = value => String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const pad = value => String(value).padStart(2, '0');

function validZone(timezone) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0); return true; }
  catch { return false; }
}

function estimatedDuration(text) {
  DURATION_PATTERN.lastIndex = 0;
  const found = [...String(text).matchAll(DURATION_PATTERN)];
  if (!found.length) return null;
  // Multiple independently stated durations need review rather than an invented sum.
  if (found.length > 1) return { minutes: null, issue: 'More than one duration was found. Choose the total time needed.' };
  const m = found[0];
  const minutes = m[1] ? Number(m[1]) * 60 + Number(m[3] || 0) : Number(m[5]);
  return { minutes: minutes > 0 && Number.isFinite(minutes) ? Math.round(minutes) : null,
    issue: minutes > 0 ? null : 'The time estimate must be greater than zero.', text: m[0] };
}

function dateValue(value, { year, timezone }, kind = 'due') {
  const text = clean(value);
  if (!text) return { iso: null, issues: [] };
  let match, format;
  for (let i = 0; i < DATE_PATTERNS.length; i++) {
    match = DATE_PATTERNS[i].exec(text);
    if (match) { format = i; break; }
  }
  if (!match) return { iso: null, issues: [`Use an exact calendar date for ${kind === 'due' ? 'the deadline' : 'availability'}.`] };
  const issues = [];
  let y, m, d;
  if (format === 0) [, y, m, d] = match;
  if (format === 1) { m = MONTH_NAMES.findIndex(name => name.slice(0, 3).toLowerCase() === match[1].slice(0, 3).toLowerCase()) + 1; d = match[2]; y = match[3]; }
  if (format === 2) { m = match[1]; d = match[2]; y = match[3]; }
  if (format === 3) { d = match[1]; m = MONTH_NAMES.findIndex(name => name.slice(0, 3).toLowerCase() === match[2].slice(0, 3).toLowerCase()) + 1; y = match[3]; }
  if (!y) { y = year; issues.push(`The date has no year. Review the assumed year ${year}.`); }
  if (String(y).length === 2) y = 2000 + Number(y);
  const dateKey = `${y}-${pad(m)}-${pad(d)}`;
  try {
    // Validate even an offset-bearing ISO date: Date.parse alone normalizes February 30.
    zonedDateTime(dateKey, '00:00', timezone);
    if (format === 0 && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(match[0])) {
      const instant = new Date(match[0]);
      if (!Number.isFinite(instant.getTime())) throw new RangeError('Invalid date');
      return { iso: instant.toISOString(), issues, matched: match[0] };
    }
    const dateLength = format === 0 ? match[0].split('T')[0].length : match[0].length;
    const timeText = text.slice(0, match.index) + ' ' + text.slice(match.index + dateLength);
    const time = /(?:\b|T)(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*([ap]\.?m\.?)\b/i.exec(timeText)
      || /(?:\b|T)(\d{1,2}):(\d{2})(?::(\d{2}))?\b/.exec(timeText);
    let clock;
    if (time) {
      let hour = Number(time[1]);
      if (time[4]) {
        if (hour < 1 || hour > 12) throw new RangeError('Invalid time');
        hour = hour % 12 + (/^p/i.test(time[4]) ? 12 : 0);
      }
      clock = `${pad(hour)}:${time[2] || '00'}:${time[3] || '00'}`;
    } else if (/\bnoon\b/i.test(timeText)) clock = '12:00';
    else if (/\bmidnight\b/i.test(timeText)) {
      return { iso: null, issues: [...issues, 'Midnight can mean the start or end of a date. Confirm the exact deadline.'] };
    } else {
      clock = kind === 'due' ? '23:59' : '00:00';
      issues.push(kind === 'due' ? 'No due time was given. Review the assumed 11:59 p.m.' : 'No release time was given. Review the assumed start of the day.');
    }
    const zoneAbbr = /\b(UTC|GMT|MST|MDT|PST|PDT|CST|CDT|EST|EDT)\b/i.exec(timeText);
    if (zoneAbbr) {
      const offsets = { UTC: 0, GMT: 0, MST: -7, MDT: -6, PST: -8, PDT: -7, CST: -6, CDT: -5, EST: -5, EDT: -4 };
      const utc = Date.parse(zonedDateTime(dateKey, clock, 'UTC')) - offsets[zoneAbbr[1].toUpperCase()] * 3600000;
      return { iso: new Date(utc).toISOString(), issues, matched: match[0] };
    }
    return { iso: zonedDateTime(dateKey, clock, timezone), issues, matched: match[0] };
  } catch {
    return { iso: null, issues: [...issues, `The ${kind === 'due' ? 'due' : 'release'} date or time is invalid. Please check it.`] };
  }
}

function fieldsInLine(line, options) {
  const markers = [...line.matchAll(FIELD_PATTERN)];
  const result = { due: null, available: null, duration: estimatedDuration(line), firstMarker: markers[0]?.index ?? -1 };
  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i];
    const label = marker[1].toLowerCase();
    const value = line.slice(marker.index + marker[0].length, markers[i + 1]?.index ?? line.length).replace(/[|;]+$/, '').trim();
    if (/^(due|deadline)/.test(label)) result.due = dateValue(value, options);
    else if (/^(available|open|release)/.test(label)) result.available = dateValue(value, options, 'available');
    else if (/hours?/.test(label) && /^\d+(?:\.\d+)?(?:\s*[|;,.])?$/.test(value)) result.duration = estimatedDuration(`${parseFloat(value)} hours`);
    else if (/minutes?/.test(label) && /^\d+(?:\.\d+)?(?:\s*[|;,.])?$/.test(value)) result.duration = estimatedDuration(`${parseFloat(value)} minutes`);
  }
  if (!result.due && !result.available && DATE_PATTERNS.some(pattern => pattern.test(line))) {
    result.due = dateValue(line, options);
    if (result.due.iso) result.due.issues.push('An unlabeled date was treated as the due date. Please confirm it.');
  }
  return result;
}

function finishAssignment(row) {
  if (!row.title) return null;
  if (!row.dueAt) row.issues.push('Add or confirm the due date.');
  if (!row.estimateMinutes) row.issues.push('Add an estimate of the study time needed.');
  if (row.availableAt && row.dueAt && row.availableAt > row.dueAt) row.issues.push('The availability date is later than the deadline.');
  row.issues = unique(row.issues);
  return row;
}

function splitCSV(text, delimiter) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else if (quoted || !cell.trim()) quoted = !quoted;
      else cell += char;
    } else if (char === delimiter && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); if (row.some(value => value.trim())) rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  row.push(cell); if (row.some(value => value.trim())) rows.push(row);
  return { rows, unclosedQuote: quoted };
}

const HEADER_NAMES = {
  title: ['title', 'assignment', 'assignment_name', 'task', 'task_name', 'name'],
  module: ['module', 'week', 'unit'], course: ['course', 'class', 'course_name'],
  due: ['due', 'due_date', 'due_at', 'deadline'], available: ['available', 'available_at', 'available_date', 'release_date', 'opens'],
  minutes: ['estimated_minutes', 'estimate_minutes', 'duration_minutes', 'minutes'],
  hours: ['estimated_hours', 'estimate_hours', 'duration_hours', 'hours'],
  duration: ['estimated_time', 'estimate', 'duration', 'time_estimate'],
};

function csvSyllabus(text, options) {
  for (const delimiter of [',', '\t', ';']) {
    const parsed = splitCSV(text, delimiter);
    const header = (parsed.rows[0] || []).map(value => clean(value).toLowerCase().replace(/[\s-]+/g, '_'));
    const indexes = Object.fromEntries(Object.entries(HEADER_NAMES).map(([key, aliases]) => [key, header.findIndex(name => aliases.includes(name))]));
    if (indexes.title < 0 || header.length < 2 || Object.values(indexes).filter(index => index >= 0).length < 2) continue;
    const warnings = parsed.unclosedQuote ? ['The CSV has an unfinished quoted field. Review the final row.'] : [];
    const assignments = [];
    for (const [i, values] of parsed.rows.slice(1).entries()) {
      const read = key => indexes[key] < 0 ? '' : clean(values[indexes[key]]);
      if (!read('title')) { warnings.push(`CSV row ${i + 2} has no assignment title and was skipped.`); continue; }
      const due = dateValue(read('due'), options), available = dateValue(read('available'), options, 'available');
      const estimates = [];
      const issues = [...due.issues, ...available.issues];
      for (const [key, multiplier] of [['minutes', 1], ['hours', 60]]) {
        if (read(key)) {
          const value = Number(read(key));
          if (Number.isFinite(value) && value > 0) estimates.push(Math.round(value * multiplier));
          else issues.push(`Check the ${key} estimate. It must be a number greater than zero.`);
        }
      }
      if (read('duration')) {
        const duration = estimatedDuration(read('duration'));
        if (duration?.minutes) estimates.push(duration.minutes);
        else issues.push(duration?.issue || 'Include hours or minutes in the time estimate.');
      }
      const distinct = unique(estimates);
      if (distinct.length > 1) issues.push('The duration columns disagree. Choose one total estimate.');
      const row = finishAssignment({ title: read('title'), module: read('module'), course: read('course'),
        estimateMinutes: distinct.length === 1 ? distinct[0] : null, dueAt: due.iso, availableAt: available.iso,
        issues, sourceText: values.join(' | ') });
      assignments.push(row);
    }
    return { assignments, warnings };
  }
  return null;
}

/** Extract likely coursework for review. Missing dates and estimates stay empty. */
export function parseSyllabus(text, { year = 2026, timezone = DEFAULT_ZONE } = {}) {
  const warnings = [];
  if (!validZone(timezone)) { warnings.push(`The timezone was not recognized. Dates use ${DEFAULT_ZONE}; review them before importing.`); timezone = DEFAULT_ZONE; }
  if (!Number.isInteger(Number(year)) || Number(year) < 1900 || Number(year) > 9999) { year = 2026; warnings.push('The course year was invalid. Review dates using 2026.'); }
  const options = { year: Number(year), timezone };
  const source = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const csv = csvSyllabus(source, options);
  if (csv) return { ...csv, warnings: [...warnings, ...csv.warnings] };
  const assignments = [];
  let module = '', contextDue = null, contextAvailable = null, pending = null;
  for (const original of source.split('\n')) {
    let line = clean(original).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/^#{1,6}\s*/, '');
    if (!line) continue;
    const moduleMatch = /^(module|week|unit)\s+([\w.-]+)\b/i.exec(line);
    if (moduleMatch) {
      module = `${moduleMatch[1][0].toUpperCase()}${moduleMatch[1].slice(1).toLowerCase()} ${moduleMatch[2]}`;
      contextDue = null; contextAvailable = null; pending = null;
      const remainder = line.slice(moduleMatch[0].length).replace(/^[\s:|.-]+/, '');
      const moduleFields = fieldsInLine(remainder, options);
      // Section headings can contain words such as Project or Reflection.
      // Treat them as context unless the same line also supplies task metadata.
      if (!TASK_PATTERN.test(remainder) || !(moduleFields.duration || moduleFields.due || moduleFields.available)) {
        // A module date without a due label may be a date range, not a deadline.
        if (/\b(due|deadline)\b/i.test(remainder)) contextDue = moduleFields.due;
        contextAvailable = moduleFields.available;
        continue;
      }
      line = remainder;
    }
    const fields = fieldsInLine(line, options);
    if (/^(?:due(?:\s+date)?|deadline|available(?:\s+(?:from|on|at))?|opens?|released?|estimated(?:\s+(?:time|duration|hours?|minutes?))?|estimate|duration|time required)\b\s*[:=]?\s*/i.test(line)) {
      if (pending) {
        if (fields.due) { pending.dueAt = fields.due.iso; pending.issues.push(...fields.due.issues); }
        if (fields.available) { pending.availableAt = fields.available.iso; pending.issues.push(...fields.available.issues); }
        if (fields.duration) { pending.estimateMinutes = fields.duration.minutes; pending.issues.push(fields.duration.issue); }
        pending.sourceText += `\n${original.trim()}`;
      } else {
        if (fields.due) contextDue = fields.due;
        if (fields.available) contextAvailable = fields.available;
      }
      continue;
    }
    if (/^(?:course|grading|late work|late policy|office hours|learning outcomes?|assignments? (?:policy|instructions|overview)|all assignments|all work|estimated workload)\b/i.test(line)) continue;
    if (!TASK_PATTERN.test(line) && !fields.duration && !fields.due) { pending = null; continue; }
    let title = fields.firstMarker >= 0 ? line.slice(0, fields.firstMarker) : line;
    DURATION_PATTERN.lastIndex = 0;
    title = title.replace(DURATION_PATTERN, '');
    if (fields.firstMarker < 0) {
      for (const pattern of DATE_PATTERNS) title = title.replace(pattern, '');
      title = title.replace(/\b\d{1,2}:\d{2}\s*(?:[ap]\.?m\.?)?\b/gi, '');
    }
    title = clean(title.replace(/^[\s|:;,()\[\]-]+|[\s|:;,()\[\]-]+$/g, '').replace(/\(\s*\)|\[\s*\]/g, ''));
    if (!title || /^(?:due|deadline|available|estimated|duration)$/i.test(title)) continue;
    const due = fields.due || contextDue, available = fields.available || contextAvailable;
    pending = { title, module, estimateMinutes: fields.duration?.minutes ?? null, dueAt: due?.iso ?? null,
      availableAt: available?.iso ?? null, issues: [...(due?.issues || []), ...(available?.issues || []), fields.duration?.issue].filter(Boolean), sourceText: original.trim() };
    assignments.push(pending);
    if (assignments.length >= 1000) { warnings.push('Only the first 1,000 coursework rows were read. Split a larger file before importing.'); break; }
  }
  const completed = assignments.map(finishAssignment).filter(Boolean);
  if (!completed.length) warnings.push('No coursework rows were found. Try text with one assignment per line or a CSV with title, due, and estimated_minutes columns.');
  else warnings.push('Review every row. Syllabuses often include dates and instructions that need context.');
  return { assignments: completed, warnings };
}

function stableHash(value) {
  let a = 2166136261;
  for (const char of String(value)) { a ^= char.codePointAt(0); a = Math.imul(a, 16777619); }
  return (a >>> 0).toString(36);
}

const intlZones = new Map();
function intlTimezone(timezone, id = timezone) {
  const key = `${id}|${timezone}`;
  if (!intlZones.has(key)) {
    const zone = new ICAL.Timezone({ tzid: id });
    const offsets = new Map();
    zone.utcOffset = time => {
      const date = `${time.year}-${pad(time.month)}-${pad(time.day)}`;
      const clock = `${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`;
      const cacheKey = `${date}T${clock}`;
      if (!offsets.has(cacheKey)) {
        const utc = Date.parse(`${date}T${clock}Z`);
        const offset = (utc - Date.parse(zonedDateTime(date, clock, timezone))) / 1000;
        if (offsets.size > 5000) offsets.clear();
        offsets.set(cacheKey, offset);
      }
      return offsets.get(cacheKey);
    };
    intlZones.set(key, zone);
  }
  return intlZones.get(key);
}

function prepareCalendarZones(calendar, timezone, warnings) {
  const components = calendar.getAllSubcomponents('vevent');
  const ids = new Set();
  for (const component of components) for (const property of component.getAllProperties()) {
    const id = property.getParameter('tzid');
    if (id) ids.add(id);
  }
  for (const id of ids) {
    if (calendar.getTimeZoneByID(id) || ['UTC', 'GMT', 'Z'].includes(id)) continue;
    const resolved = validZone(id) ? id : timezone;
    if (resolved !== id) warnings.push(`Timezone "${id}" has no usable definition. Its events use ${timezone}; please review their times.`);
    ICAL.TimezoneService.register(intlTimezone(resolved, id), id);
  }
  // Floating times belong to the planner timezone, never the browser's timezone.
  const fallback = intlTimezone(timezone);
  const apply = value => {
    if (value instanceof ICAL.Time && !value.isDate && value.zone?.tzid === 'floating') value.zone = fallback;
    else if (value instanceof ICAL.Period) { apply(value.start); if (value.end) apply(value.end); }
  };
  for (const component of components) for (const name of ['dtstart', 'dtend', 'recurrence-id', 'exdate', 'rdate']) {
    for (const property of component.getAllProperties(name)) property.getValues().forEach(apply);
  }
}

function calendarISO(time, timezone) {
  if (!time) throw new Error('An event has no start time.');
  if (time.isDate) return zonedDateTime(`${time.year}-${pad(time.month)}-${pad(time.day)}`, '00:00', timezone);
  return new Date(time.toUnixTime() * 1000).toISOString();
}

function cancelled(component) { return String(component.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED'; }
function revision(component) {
  return [Number(component.getFirstPropertyValue('sequence') || 0), component.getFirstPropertyValue('last-modified')?.toUnixTime() || component.getFirstPropertyValue('dtstamp')?.toUnixTime() || 0];
}
function newer(candidate, current) {
  if (!current) return true;
  const a = revision(candidate), b = revision(current);
  return a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1]);
}

/**
 * Expand only a bounded calendar window. Transparent events remain marked as free.
 * Fatal input errors throw so callers cannot replace a saved calendar with an
 * empty failed import. Problems with individual events remain review warnings.
 */
export function parseCalendar(icsText, { sourceId = 'calendar', rangeStart, rangeEnd, timezone = DEFAULT_ZONE } = {}) {
  const warnings = [], events = new Map();
  const startMs = Date.parse(rangeStart), endMs = Date.parse(rangeEnd);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new RangeError('Choose a valid start and end for the calendar import.');
  if (!validZone(timezone)) throw new RangeError('Choose a valid timezone before importing the calendar.');
  let calendar;
  try {
    calendar = new ICAL.Component(ICAL.parse(String(icsText ?? '').replace(/^\uFEFF/, '')));
    if (calendar.name !== 'vcalendar') throw new Error('Expected a VCALENDAR file.');
    prepareCalendarZones(calendar, timezone, warnings);
  } catch (error) { throw new Error(`The calendar could not be read: ${error.message}`, { cause: error }); }
  const groups = new Map();
  for (const component of calendar.getAllSubcomponents('vevent')) {
    try {
      const suppliedUid = component.getFirstPropertyValue('uid');
      const uid = String(suppliedUid || `missing-${stableHash(component.toString())}`);
      if (!suppliedUid) warnings.push('An event had no calendar ID. A stable fallback ID was created.');
      if (!groups.has(uid)) groups.set(uid, { uid, master: null, exceptions: new Map() });
      const group = groups.get(uid), recurrence = component.getFirstPropertyValue('recurrence-id');
      if (recurrence) {
        const key = calendarISO(recurrence, timezone);
        if (newer(component, group.exceptions.get(key))) group.exceptions.set(key, component);
      } else if (newer(component, group.master)) group.master = component;
    } catch (error) { warnings.push(`An event was skipped: ${error.message}`); }
  }
  let reachedLimit = false;
  function add(group, master, item, start, end, recurrence = null) {
    if (cancelled(item.component)) return;
    const startISO = calendarISO(start, timezone), endISO = calendarISO(end, timezone);
    const a = Date.parse(startISO), b = Date.parse(endISO);
    if (b < a) { warnings.push(`"${item.summary || master.summary || 'Untitled event'}" ends before it starts and was skipped.`); return; }
    if (a >= endMs || (b === a ? a < startMs : b <= startMs)) return;
    const occurrence = recurrence ? calendarISO(recurrence, timezone) : 'single';
    const id = `${sourceId}:${encodeURIComponent(group.uid)}:${occurrence}`;
    if (events.size >= MAX_OCCURRENCES && !events.has(id)) { reachedLimit = true; return; }
    const transparency = item.component.getFirstPropertyValue('transp') ?? master.component.getFirstPropertyValue('transp');
    events.set(id, { id, uid: group.uid, sourceId, title: clean(item.summary || master.summary || 'Untitled event'), start: startISO, end: endISO,
      allDay: Boolean(start.isDate), transparent: String(transparency || '').toUpperCase() === 'TRANSPARENT' });
  }
  for (const group of groups.values()) {
    if (reachedLimit) break;
    if (group.master && cancelled(group.master)) continue;
    try {
      if (!group.master) {
        warnings.push('A changed occurrence had no recurring parent event. Only the supplied occurrence was imported.');
        for (const component of group.exceptions.values()) {
          if (cancelled(component)) continue;
          const item = new ICAL.Event(component, { exceptions: [] });
          add(group, item, item, item.startDate, item.endDate, item.recurrenceId);
        }
        continue;
      }
      const exceptions = [...group.exceptions.values()].map(component => new ICAL.Event(component, { exceptions: [] }));
      const master = new ICAL.Event(group.master, { exceptions, strictExceptions: true });
      if (!master.startDate) { warnings.push(`"${master.summary || 'Untitled event'}" has no start time and was skipped.`); continue; }
      if (!master.isRecurring()) { add(group, master, master, master.startDate, master.endDate); continue; }
      let maxBackshift = 0;
      for (const item of exceptions) {
        if (item.startDate && item.modifiesFuture()) maxBackshift = Math.max(maxBackshift, Date.parse(calendarISO(item.recurrenceId, timezone)) - Date.parse(calendarISO(item.startDate, timezone)));
      }
      const cancelledRanges = exceptions.filter(item => cancelled(item.component) && item.modifiesFuture());
      const emitOccurrence = occurrence => {
        // Cancellation exceptions may legally omit DTSTART and DTEND.
        const direct = group.exceptions.get(calendarISO(occurrence, timezone));
        if (direct && cancelled(direct)) return;
        if (!direct && cancelledRanges.some(item => item.recurrenceId.compare(occurrence) <= 0)) return;
        const details = master.getOccurrenceDetails(occurrence);
        if (cancelled(details.item.component)) return;
        let end = details.endDate;
        if (details.item !== master && !details.item.component.hasProperty('dtend') && !details.item.component.hasProperty('duration')) {
          end = details.startDate.clone(); end.addDuration(master.duration);
        }
        add(group, master, details.item, details.startDate, end, occurrence);
      };
      // DTSTART belongs to the recurrence set. ICAL's RDATE-only iterator
      // starts at the first RDATE, so explicitly include DTSTART unless excluded.
      if (!master.component.hasProperty('rrule')) {
        const excluded = master.component.getAllProperties('exdate').flatMap(property => property.getValues());
        const isExcluded = excluded.some(time => time.isDate
          ? time.year === master.startDate.year && time.month === master.startDate.month && time.day === master.startDate.day
          : time.compare(master.startDate) === 0);
        if (!isExcluded) emitOccurrence(master.startDate);
      }
      const iterator = master.iterator();
      let count = 0, occurrence;
      while (count < MAX_RECURRENCE_STEPS && (occurrence = iterator.next())) {
        count++;
        if (Date.parse(calendarISO(occurrence, timezone)) >= endMs + maxBackshift) break;
        emitOccurrence(occurrence);
        if (reachedLimit) break;
      }
      if (count >= MAX_RECURRENCE_STEPS) warnings.push(`"${master.summary || 'Recurring event'}" reached the recurrence safety limit. Some occurrences may be missing; use a calendar export with a shorter history.`);
      // A moved occurrence can fall inside the import window even when its
      // original occurrence lies after it, or is excluded by the master rule.
      for (const item of exceptions) {
        if (cancelled(item.component) || !item.startDate) continue;
        let end = item.endDate;
        if (!item.component.hasProperty('dtend') && !item.component.hasProperty('duration')) { end = item.startDate.clone(); end.addDuration(master.duration); }
        add(group, master, item, item.startDate, end, item.recurrenceId);
      }
    } catch (error) { warnings.push(`A calendar series could not be fully read: ${error.message}`); }
  }
  if (reachedLimit) warnings.push(`Calendar import reached its ${MAX_OCCURRENCES.toLocaleString('en-US')}-occurrence safety limit. Narrow the date range or import a smaller calendar.`);
  if (!groups.size) warnings.push('No calendar events were found in this file.');
  return { events: [...events.values()].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id)), warnings: unique(warnings) };
}

function canvasLink(value, uid) {
  try {
    const url = new URL(String(value || '').replace(/&amp;/g, '&'));
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const assignment = /^\/courses\/(\d+)\/assignments\/(\d+)\/?$/.exec(url.pathname);
    if (assignment) return { origin: url.origin, courseId: assignment[1], assignmentId: assignment[2], url: `${url.origin}${url.pathname}` };
    const anchor = /^#assignment_(\d+)$/.exec(url.hash);
    if (!/^\/calendar\/?$/.test(url.pathname) || (!anchor && !/^event-assignment-/.test(uid))) return null;
    const safe = new URL('/calendar', url.origin);
    const context = url.searchParams.get('include_contexts');
    const courseId = /^course_(\d+)$/.exec(context || '')?.[1] || null;
    if (courseId) safe.searchParams.set('include_contexts', `course_${courseId}`);
    const month = url.searchParams.get('month'), year = url.searchParams.get('year');
    if (/^(?:[1-9]|0[1-9]|1[0-2])$/.test(month || '')) safe.searchParams.set('month', month);
    if (/^\d{4}$/.test(year || '')) safe.searchParams.set('year', year);
    if (anchor) safe.hash = anchor[0];
    return { origin: url.origin, courseId, assignmentId: anchor?.[1] || null, url: safe.href };
  } catch { return null; }
}

function canvasPlainText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(value || '').replace(/<\s*br\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name) => entities[name.toLowerCase()])
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, code) => {
      const number = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '';
    });
}

function canvasWorkload(component) {
  const descriptions = [component.getFirstPropertyValue('description'), component.getFirstPropertyValue('x-alt-desc')];
  const estimates = [], evidence = [];
  const label = /^(?:estimated\s+(?:(?:study|completion|work|assignment|task)\s+time|workload|effort|time(?:\s+to\s+(?:complete|finish)(?:\s+(?:this|the)\s+(?:assignment|task|project))?)?)|expected\s+(?:study|completion|work)\s+time|workload\s+estimate|time\s+required(?:\s+to\s+complete(?:\s+(?:this|the)\s+(?:assignment|task|project))?)?)\s*[:=]\s*(.+)$/i;
  for (const description of descriptions) for (const raw of canvasPlainText(description).split(/\r?\n/)) {
    const line = clean(raw).replace(/^[-*•]\s*/, '');
    const match = label.exec(line);
    if (!match) continue;
    // Content length, timer limits, and availability windows are not workload.
    if (/\b(?:video|audio|podcast|clip|film|presentation|speech|recording|timer|time limit|submission window|late window|meeting|appointment|office hours)\b/i.test(line)) continue;
    const duration = estimatedDuration(match[1]);
    if (duration?.minutes && duration.minutes <= 60000) { estimates.push(duration.minutes); evidence.push(line); }
  }
  const distinct = unique(estimates);
  return { minutes: distinct.length === 1 ? distinct[0] : null,
    issue: distinct.length > 1 ? 'The explicit workload estimates disagree. Enter the time you expect to need.' : null,
    evidence: distinct.length === 1 ? evidence[0] : null };
}

function canvasDeadline(component, timezone) {
  const property = component.getFirstProperty('dtstart');
  if (!property) return { dueAt: null, dueDate: null, issues: ['This assignment has no due date in the file. Check Canvas.'] };
  const issues = [];
  try {
    const raw = String(property.toJSON()[3] || '');
    const day = raw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Missing calendar date');
    zonedDateTime(day, '00:00', timezone);
    if (property.type === 'date') return { dueAt: null, dueDate: day,
      issues: ['Canvas exported a date without a due time. Enter the actual due time shown in Canvas.'] };
    const clock = /T(\d{2}:\d{2}:\d{2})/.exec(raw)?.[1];
    if (!clock) throw new Error('Missing time');
    zonedDateTime(day, clock, timezone);
    const time = property.getFirstValue();
    if (time.zone?.tzid === 'floating') {
      const zoneId = property.getParameter('tzid');
      const zone = zoneId && validZone(zoneId) ? zoneId : timezone;
      issues.push(zoneId && zone !== zoneId ? `The timezone was not recognized. Review this deadline in ${timezone}.` : `No embedded timezone was supplied. This deadline uses ${zone}.`);
      return { dueAt: zonedDateTime(day, clock, zone), dueDate: null, issues };
    }
    return { dueAt: calendarISO(time, timezone), dueDate: null, issues };
  } catch {
    return { dueAt: null, dueDate: null, issues: ['The exported due date or time is invalid. Check the assignment in Canvas.'] };
  }
}

/**
 * Read Canvas assignment deadlines as coursework, not all-day busy events.
 * Never infer workload from an event's length, or submission status from its date.
 */
export function parseCanvasCalendar(icsText, { timezone = DEFAULT_ZONE, nowISO = new Date().toISOString() } = {}) {
  if (!validZone(timezone)) throw new RangeError('Choose a valid timezone before importing Canvas coursework.');
  const now = Date.parse(nowISO);
  if (!Number.isFinite(now)) throw new RangeError('Choose a valid reference date for Canvas coursework.');
  const today = localDateKey(now, timezone);
  let calendar;
  try {
    calendar = new ICAL.Component(ICAL.parse(String(icsText ?? '').replace(/^\uFEFF/, '')));
    if (calendar.name !== 'vcalendar') throw new Error('Expected a VCALENDAR file.');
  } catch (error) { throw new Error(`The calendar could not be read: ${error.message}`, { cause: error }); }
  const calendarName = clean(String(calendar.getFirstPropertyValue('x-wr-calname') || '').replace(/https?:\/\/\S+/gi, '')) || 'Canvas coursework';
  const components = calendar.getAllSubcomponents('vevent'), groups = new Map(), warnings = [];
  const records = components.map(component => {
    const uid = String(component.getFirstPropertyValue('uid') || '').trim();
    return { component, uid, link: canvasLink(component.getFirstPropertyValue('url'), uid) };
  });
  const knownLinks = new Map(), institutions = new Set();
  for (const { uid, link } of records) {
    if (!link) continue;
    const identity = /^event-assignment-/.test(uid) ? uid : link.assignmentId ? `event-assignment-${link.assignmentId}` : null;
    if (!identity) continue;
    institutions.add(link.origin);
    if (!knownLinks.has(identity)) knownLinks.set(identity, new Map());
    knownLinks.get(identity).set(link.origin, link);
  }
  let recognized = false, nonAssignments = 0, invalid = 0, revisions = 0, cancelledCount = 0;
  for (const { component, uid, link: suppliedLink } of records) {
    const canvasUid = /^event-assignment-/.test(uid);
    if (!canvasUid && !suppliedLink?.assignmentId) { nonAssignments++; continue; }
    recognized = true;
    const sourceUid = canvasUid ? uid : `event-assignment-${suppliedLink.assignmentId}`;
    if (!/^event-assignment-[\w.-]+$/.test(sourceUid)) { invalid++; continue; }
    // A cancellation or revision may omit URL. Reuse only an unambiguous
    // institution from assignment links in this file, never a private feed URL.
    const related = knownLinks.get(sourceUid);
    const link = suppliedLink || (related?.size === 1 ? [...related.values()][0] : null);
    const origin = link?.origin || (institutions.size === 1 ? [...institutions][0] : 'unidentified-institution');
    const sourceKey = `canvas:${origin}:${sourceUid}`;
    let rev;
    try { rev = revision(component); } catch { rev = [Number(component.getFirstPropertyValue('sequence') || 0), 0]; }
    const previous = groups.get(sourceKey);
    if (previous) revisions++;
    if (!previous || rev[0] > previous.rev[0] || (rev[0] === previous.rev[0] && rev[1] >= previous.rev[1])) groups.set(sourceKey, { component, sourceKey, link, rev });
  }
  if (!recognized) return { recognized: false, assignments: [], warnings: [], skippedEvents: components.length, calendarName };
  const assignments = [];
  for (const { component, sourceKey, link } of groups.values()) {
    if (cancelled(component)) { cancelledCount++; continue; }
    try {
      const summary = clean(component.getFirstPropertyValue('summary'));
      const suffix = /\s*\[([^\]]+)\]\s*$/.exec(summary);
      const sourceCourseCode = suffix ? suffix[1] : link?.courseId ? `course_${link.courseId}` : '';
      const courseMatch = /(?:^|[^A-Z])([A-Z]{2,5})\s*(\d{3}[A-Z]?)(?=$|[^A-Z0-9])/i.exec(sourceCourseCode);
      const course = courseMatch ? `${courseMatch[1].toUpperCase()} ${courseMatch[2].toUpperCase()}` : sourceCourseCode || 'Canvas coursework';
      const title = suffix ? summary.slice(0, suffix.index).trim() : summary;
      if (!title) { invalid++; continue; }
      const moduleMatch = /\b(module|week|unit)\s+(\d+[A-Z]?)\b/i.exec(title);
      const module = moduleMatch ? `${moduleMatch[1][0].toUpperCase()}${moduleMatch[1].slice(1).toLowerCase()} ${moduleMatch[2]}` : '';
      const deadline = canvasDeadline(component, timezone), workload = canvasWorkload(component);
      const issues = [...deadline.issues];
      if (!workload.minutes) issues.push(workload.issue || 'Add an estimate of the study time needed. Canvas did not supply a clear workload estimate.');
      if (!link) issues.push('The institution or assignment link could not be verified. Check the course before importing.');
      const isPast = deadline.dueDate ? deadline.dueDate < today : deadline.dueAt ? Date.parse(deadline.dueAt) < now : false;
      assignments.push({ title, module, course, sourceCourseCode, sourceKey, sourceUrl: link?.url || null,
        estimateMinutes: workload.minutes, dueAt: deadline.dueAt, dueDate: deadline.dueDate, availableAt: null,
        isPast, issues: unique(issues), sourceText: [title, deadline.dueDate ? `Due date: ${deadline.dueDate}` : deadline.dueAt ? `Due: ${deadline.dueAt}` : '', workload.evidence || ''].filter(Boolean).join('\n') });
    } catch { invalid++; }
  }
  // Keep course labels readable, but distinguish multiple exported sections of
  // the same course instead of silently merging their assignments.
  const contexts = new Map();
  for (const row of assignments) { if (!contexts.has(row.course)) contexts.set(row.course, new Set()); contexts.get(row.course).add(row.sourceCourseCode); }
  for (const row of assignments) if (contexts.get(row.course).size > 1 && row.sourceCourseCode) row.course = `${row.course} (${row.sourceCourseCode})`;
  if (nonAssignments) warnings.push(`${nonAssignments} non-assignment calendar event${nonAssignments === 1 ? ' was' : 's were'} skipped. Import those separately as calendar commitments if needed.`);
  if (cancelledCount) warnings.push(`${cancelledCount} cancelled assignment${cancelledCount === 1 ? ' was' : 's were'} excluded.`);
  if (revisions) warnings.push(`${revisions} older or duplicate assignment record${revisions === 1 ? ' was' : 's were'} skipped. The newest revision was kept.`);
  if (invalid) warnings.push(`${invalid} assignment record${invalid === 1 ? ' could' : 's could'} not be read and ${invalid === 1 ? 'was' : 'were'} skipped.`);
  if (assignments.some(row => row.dueDate)) warnings.push('Date-only deadlines need their actual due times entered before scheduling. They are not all-day commitments.');
  if (assignments.some(row => row.isPast)) warnings.push('Some deadlines are in the past. Review what is still unfinished; this file does not tell us what you have submitted.');
  return { recognized, assignments, warnings, skippedEvents: components.length - assignments.length, calendarName };
}

/** Produce portable UTC iCalendar events. UID stays tied to the saved block. */
export function exportCalendar(blocks, tasks, { timezone = DEFAULT_ZONE } = {}) {
  const taskMap = tasks instanceof Map ? tasks : new Map((tasks || []).map(task => [task.id, task]));
  const calendar = new ICAL.Component(['vcalendar', [], []]);
  calendar.addPropertyWithValue('version', '2.0');
  calendar.addPropertyWithValue('prodid', '-//NextStep//Study Planner//EN');
  calendar.addPropertyWithValue('calscale', 'GREGORIAN');
  calendar.addPropertyWithValue('method', 'PUBLISH');
  calendar.addPropertyWithValue('x-wr-calname', 'NextStep study plan');
  calendar.addPropertyWithValue('x-wr-timezone', timezone);
  const stamp = ICAL.Time.fromJSDate(new Date(), true);
  for (const block of blocks || []) {
    const start = new Date(block.start), end = new Date(block.end);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) continue;
    const task = taskMap.get(block.taskId);
    const component = new ICAL.Component('vevent');
    const id = block.id ?? stableHash(`${block.taskId}|${block.start}|${block.end}`);
    component.addPropertyWithValue('uid', `nextstep-${encodeURIComponent(String(id))}@nextstep.local`);
    component.addPropertyWithValue('dtstamp', stamp);
    component.addPropertyWithValue('dtstart', ICAL.Time.fromJSDate(start, true));
    component.addPropertyWithValue('dtend', ICAL.Time.fromJSDate(end, true));
    component.addPropertyWithValue('summary', task?.title || block.title || 'Study block');
    component.addPropertyWithValue('description', [
      block.kind === 'break' ? 'A break between study sessions in NextStep. Excluded from study-hour totals.' : 'Study time planned in NextStep.', task?.module ? `Module: ${task.module}` : '',
      task?.courseId ? `Course: ${task.courseId}` : '',
      block.kind === 'break' ? 'A planned pause for a walk, water, the restroom, or food.' : block.status === 'done' ? 'This study block is marked done.' : 'This study block is planned.',
      block.provenance === 'reconstructed' ? 'Reconstructed from a routine. This is not a record of actual study or break time.' : '',
      block.pinned ? 'This time is pinned in the planner.' : '',
    ].filter(Boolean).join('\n'));
    component.addPropertyWithValue('status', 'CONFIRMED');
    component.addPropertyWithValue('transp', 'OPAQUE');
    calendar.addSubcomponent(component);
  }
  return `${calendar.toString()}\r\n`;
}
