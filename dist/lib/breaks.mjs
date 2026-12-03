import { addDays, localDateKey } from './dates.mjs';
import { expandRoutines } from './routines.mjs';

const MINUTE = 60_000;
const DESCRIPTION = 'Take a walk, stretch, get water, use the restroom, or have a snack.';
const MAX_HIDDEN_IDS = 20_000;
const MAX_ID_LENGTH = 2_000;
const MAX_TIME = 8_640_000_000_000_000;

function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function decodeId(value) {
  try {
    const decoded = decodeURIComponent(value);
    return validId(decoded) ? decoded : null;
  } catch { return null; }
}

function validInterval(start, duration) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(duration) && duration > 0
    && duration <= 86_400_000 && Math.abs(start) <= MAX_TIME
    && Number.isSafeInteger(start + duration) && Math.abs(start + duration) <= MAX_TIME;
}

function generatedTaskIdentity(encodedId) {
  let id = decodeId(encodedId);
  if (!id) return null;
  // Historical IDs wrap the same planner identity with URI encoding.
  for (let depth = 0; depth < 4 && id.startsWith('history:'); depth++) {
    id = decodeId(id.slice('history:'.length));
    if (!id) return null;
  }
  const match = /^plan-(.+)-(-?\d{1,16})-(\d{1,8})$/.exec(id);
  if (!match || !validInterval(Number(match[2]), Number(match[3]))) return null;
  const taskId = decodeId(match[1]);
  // Only generated, canonically encoded task IDs qualify for fuzzy matching.
  return taskId && encodeURIComponent(taskId) === match[1] ? taskId : null;
}

function deterministicBreak(id) {
  if (!validId(id)) return null;
  const match = /^break:([^:]+):([^:]+):(-?\d{1,16}):(\d{1,8})$/.exec(id);
  if (!match) return null;
  const start = Number(match[3]), duration = Number(match[4]);
  if (!validInterval(start, duration)) return null;
  const afterTask = generatedTaskIdentity(match[1]), beforeTask = generatedTaskIdentity(match[2]);
  return afterTask && beforeTask ? { afterTask, beforeTask, start, end: start + duration } : null;
}

/**
 * Keep a deleted generated break hidden when a refresh shifts the same sessions
 * slightly. Manual IDs match only exactly. Approximate matches require both
 * neighboring generated task identities and overlapping half-open intervals.
 */
export function isStudyBreakHidden(block, hiddenIds) {
  if (!block || typeof block !== 'object' || !validId(block.id)) return false;
  const entries = Array.isArray(hiddenIds) && hiddenIds.length <= MAX_HIDDEN_IDS ? hiddenIds
    : hiddenIds instanceof Set && hiddenIds.size <= MAX_HIDDEN_IDS ? [...hiddenIds] : null;
  if (!entries) return false;
  if (entries.some(id => validId(id) && id === block.id)) return true;
  if (block.manual === true || block.provenance === 'manual') return false;
  const current = deterministicBreak(block.id);
  if (!current) return false;
  return entries.some(id => {
    const deleted = deterministicBreak(id);
    return deleted && current.afterTask === deleted.afterTask && current.beforeTask === deleted.beforeTask
      && current.start < deleted.end && deleted.start < current.end;
  });
}

function instant(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)
    || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return NaN;
  try { addDays(value.slice(0, 10), 0); } catch { return NaN; }
  return Date.parse(value);
}

function dateBound(value, name) {
  if (value === undefined || value === null || value === '') return null;
  try { return addDays(value, 0); }
  catch { throw new RangeError(`${name} must be a real YYYY-MM-DD date.`); }
}

function lexical(a, b) {
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function mergedBusy(events) {
  const sorted = events.filter(event => event && event.transparent !== true).map(event => ({
    start: instant(event.start), end: instant(event.end),
  })).filter(event => Number.isFinite(event.start) && Number.isFinite(event.end) && event.end > event.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const event of sorted) {
    const last = merged.at(-1);
    if (last && event.start <= last.end) last.end = Math.max(last.end, event.end);
    else merged.push({ ...event });
  }
  return merged;
}

function hasOverlap(ranges, start, end) {
  // Merged ranges have increasing ends as well as starts.
  let lo = 0, hi = ranges.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ranges[mid].end <= start) lo = mid + 1;
    else hi = mid;
  }
  return lo < ranges.length && ranges[lo].start < end;
}

/**
 * Show existing rest gaps without moving sessions or creating study workload.
 * Optional date bounds are inclusive dates in prefs.timezone.
 * A busy commitment anywhere between adjacent sessions suppresses the break.
 * These are derived plans or reconstructions, never evidence of a logged break.
 */
export function deriveStudyBreaks({ blocks = [], events = [], routines = [], prefs = {}, startDate, endDate } = {}) {
  if (!Array.isArray(blocks) || !Array.isArray(events) || !Array.isArray(routines)) {
    throw new TypeError('Study blocks, calendar events, and routines must be lists.');
  }
  const timezone = prefs.timezone || 'America/Phoenix';
  // Validate without depending on the machine timezone or the current time.
  localDateKey(0, timezone);
  const first = dateBound(startDate, 'Break range start'), last = dateBound(endDate, 'Break range end');
  if (first && last && first > last) throw new RangeError('The break range must end on or after it starts.');
  const minutes = typeof prefs.breakMinutes === 'number' && Number.isFinite(prefs.breakMinutes) && prefs.breakMinutes >= 0
    ? prefs.breakMinutes : 15;
  const duration = Math.round(minutes * MINUTE);
  if (duration <= 0) return [];

  const study = blocks.filter(block => block && block.kind !== 'break' && typeof block.id === 'string' && block.id.trim())
    .map(block => ({ block, start: instant(block.start), end: instant(block.end) }))
    .filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((a, b) => a.start - b.start || a.end - b.end || lexical(a.block.id, b.block.id));
  const groups = [];
  for (const item of study) {
    const day = localDateKey(item.start, timezone);
    const sameDay = localDateKey(item.end - 1, timezone) === day;
    const reconstructed = item.block.reconstructed === true || item.block.provenance === 'reconstructed';
    const previous = groups.at(-1);
    if (previous && item.start <= previous.end) {
      if (item.end > previous.end || (item.end === previous.end && lexical(item.block.id, previous.after.id) < 0)) {
        previous.end = item.end;
        previous.after = item.block;
      }
      if (!sameDay || previous.day !== day) previous.day = null;
      previous.reconstructed ||= reconstructed;
    } else {
      groups.push({ start: item.start, end: item.end, before: item.block, after: item.block,
        day: sameDay ? day : null, reconstructed });
    }
  }

  const busy = mergedBusy(events);
  const routineDays = new Map();
  const result = [];
  for (let index = 0; index + 1 < groups.length; index++) {
    const previous = groups[index], next = groups[index + 1], day = previous.day;
    if (!day || day !== next.day || (first && day < first) || (last && day > last)) continue;
    const start = previous.end, end = start + duration;
    if (end > next.start || localDateKey(start, timezone) !== day || localDateKey(end - 1, timezone) !== day) continue;
    if (hasOverlap(busy, start, next.start)) continue;
    if (!routineDays.has(day)) {
      routineDays.set(day, mergedBusy(expandRoutines(routines, { startDate: day, days: 1, timezone })));
    }
    if (hasOverlap(routineDays.get(day), start, next.start)) continue;
    result.push({
      id: `break:${encodeURIComponent(previous.after.id)}:${encodeURIComponent(next.before.id)}:${start}:${duration}`,
      kind: 'break', title: 'Study break', description: DESCRIPTION,
      start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      afterBlockId: previous.after.id, beforeBlockId: next.before.id,
      provenance: previous.reconstructed || next.reconstructed ? 'reconstructed' : 'planned',
    });
  }
  return result;
}
