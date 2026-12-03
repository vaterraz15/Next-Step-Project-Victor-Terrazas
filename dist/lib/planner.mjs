import { addDays, localDateKey, zonedDateTime } from './dates.mjs';
import { expandRoutines } from './routines.mjs';

const MINUTE = 60_000;
const ABSOLUTE_MINIMUM = 5 * MINUTE;
const DEFAULT_AVAILABILITY = {
  0: [], 1: [{ start: '19:00', end: '22:00' }],
  2: [{ start: '19:00', end: '22:00' }], 3: [{ start: '19:00', end: '22:00' }],
  4: [{ start: '19:00', end: '22:00' }], 5: [{ start: '19:00', end: '22:00' }], 6: [],
};

function instant(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  // Offset-free timestamps would otherwise silently depend on the host zone.
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return NaN;
  return Date.parse(value);
}

/** Half-open intervals: an event ending at a block's start is not a conflict. */
export function intervalsOverlap(startA, endA, startB, endB) {
  const a = instant(startA), b = instant(endA), c = instant(startB), d = instant(endB);
  return [a, b, c, d].every(Number.isFinite) && a < b && c < d && a < d && c < b;
}

function mergeIntervals(intervals) {
  const sorted = intervals.filter(x => x.end > x.start).map(x => ({ ...x }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

function subtractIntervals(windows, occupied) {
  const free = [];
  for (const window of windows) {
    let cursor = window.start;
    for (const busy of occupied) {
      if (busy.end <= cursor) continue;
      if (busy.start >= window.end) break;
      if (busy.start > cursor) free.push({ start: cursor, end: Math.min(busy.start, window.end) });
      cursor = Math.max(cursor, busy.end);
      if (cursor >= window.end) break;
    }
    if (cursor < window.end) free.push({ start: cursor, end: window.end });
  }
  return free;
}

function clockMinutes(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value));
  if (!m) return NaN;
  const hour = Number(m[1]), minute = Number(m[2]);
  if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) return NaN;
  return hour * 60 + minute;
}

function weekday(dateKey) {
  return new Date(`${dateKey}T12:00:00Z`).getUTCDay();
}

function label(task) {
  return task.title || String(task.id);
}

function lexical(a, b) {
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/**
 * Deterministic, earliest-target-first planning. Inputs are never modified.
 * nowISO must identify an instant (include Z or an offset).
 * Existing done or pinned blocks survive; ordinary planned blocks are replaced.
 * stats describe newly generated blocks only. Unknown unscheduled minutes = null.
 */
export function buildPlan({ tasks = [], events = [], routines = [], blocks = [], prefs = {}, nowISO } = {}) {
  const warnings = [];
  const warningSet = new Set();
  const warn = text => { if (!warningSet.has(text)) { warningSet.add(text); warnings.push(text); } };
  const now = instant(nowISO);
  if (!Number.isFinite(now)) throw new RangeError('buildPlan requires a valid nowISO with a timezone offset.');

  let timezone = prefs.timezone || 'America/Phoenix';
  try { localDateKey(now, timezone); }
  catch {
    warn(`Timezone "${timezone}" is not valid. America/Phoenix was used.`);
    timezone = 'America/Phoenix';
  }
  const numberPref = (key, fallback, minimum, maximum = Infinity) => {
    const n = prefs[key];
    if (n === undefined || n === null || n === '') return fallback;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < minimum || n > maximum) {
      warn(`Invalid ${key}; the default ${fallback} was used.`);
      return fallback;
    }
    return n;
  };
  const sessionMs = Math.round(numberPref('sessionMinutes', 60, 5) * MINUTE);
  const minimumMs = Math.min(sessionMs, Math.round(numberPref('minBlockMinutes', 15, 5) * MINUTE));
  const breakMs = Math.round(numberPref('breakMinutes', 15, 0) * MINUTE);
  const dailyMaxMs = Math.round(numberPref('dailyMaxMinutes', 180, 0) * MINUTE);
  const dailyMaxByDay = {};
  if (prefs.dailyMaxByDay && typeof prefs.dailyMaxByDay === 'object' && !Array.isArray(prefs.dailyMaxByDay)) {
    for (let day = 0; day < 7; day++) {
      if (!Object.hasOwn(prefs.dailyMaxByDay, day)) continue;
      const value = prefs.dailyMaxByDay[day];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 720) dailyMaxByDay[day] = Math.round(value * MINUTE);
      else warn(`Invalid daily limit for weekday ${day}; the default daily limit was used.`);
    }
  }
  const bufferMs = Math.round(numberPref('finishEarlyHours', 24, 0) * 60 * MINUTE);
  const horizonDays = Math.floor(numberPref('horizonDays', 21, 1, 366));
  const today = localDateKey(now, timezone);
  let firstDate = prefs.planStart || today;
  try { firstDate = addDays(firstDate, 0); }
  catch { warn('The planning start date is invalid; today was used.'); firstDate = today; }
  // A saved start date is a lower bound, not an expiring planning horizon.
  // Keep an intentionally future start, but roll an older one forward to today.
  if (firstDate < today) firstDate = today;
  const horizonEnd = Date.parse(zonedDateTime(addDays(firstDate, horizonDays), '00:00', timezone));

  const availability = prefs.availability && typeof prefs.availability === 'object'
    ? prefs.availability : DEFAULT_AVAILABILITY;
  const normalizedAvailability = {};
  for (let day = 0; day < 7; day++) {
    normalizedAvailability[day] = [];
    const entries = Array.isArray(availability[day]) ? availability[day] : [];
    for (const window of entries) {
      const start = clockMinutes(window?.start), end = clockMinutes(window?.end);
      if (![start, end].every(Number.isFinite) || start >= 1440 || start === end) {
        warn(`An invalid availability window for weekday ${day} was ignored.`);
        continue;
      }
      normalizedAvailability[day].push({ start: window.start, end: window.end, overnight: end < start });
    }
  }

  const days = [];
  for (let i = 0; i < horizonDays; i++) {
    const date = addDays(firstDate, i);
    const start = Date.parse(zonedDateTime(date, '00:00', timezone));
    const end = Date.parse(zonedDateTime(addDays(date, 1), '00:00', timezone));
    const windows = [];
    // Also carry in the previous weekday's overnight availability.
    for (const key of [addDays(date, -1), date]) {
      for (const window of normalizedAvailability[weekday(key)]) {
        if (key !== date && !window.overnight) continue;
        const windowStart = Date.parse(zonedDateTime(key, window.start, timezone));
        const windowEnd = Date.parse(zonedDateTime(window.overnight ? addDays(key, 1) : key, window.end, timezone));
        const clipped = { start: Math.max(start, windowStart), end: Math.min(end, windowEnd) };
        if (clipped.end > clipped.start) windows.push(clipped);
      }
    }
    days.push({ date, start, end, windows: mergeIntervals(windows), usedMs: 0, maxMs: dailyMaxByDay[weekday(date)] ?? dailyMaxMs });
  }

  const retained = blocks.filter(block => block && (block.status === 'done' || block.pinned)).map(block => ({ ...block }));
  const retainedRanges = [];
  const coveredByTask = new Map();
  for (const block of retained) {
    const start = instant(block.start), end = instant(block.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      warn(`Retained block "${block.id}" has invalid times and could not be counted.`);
      continue;
    }
    retainedRanges.push({ start, end, block });
    coveredByTask.set(String(block.taskId), (coveredByTask.get(String(block.taskId)) || 0) + end - start);
    for (const day of days) day.usedMs += Math.max(0, Math.min(day.end, end) - Math.max(day.start, start));
  }
  for (const day of days) {
    if (day.usedMs > day.maxMs) warn(`Retained study blocks already exceed the daily limit on ${day.date}. No additional time will be added that day.`);
  }

  const busyEvents = [];
  const routineEvents = expandRoutines(routines, { startDate: firstDate, days: horizonDays, timezone });
  for (const event of [...events, ...routineEvents]) {
    if (!event || event.transparent) continue;
    const start = instant(event.start), end = instant(event.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      warn(`Calendar event "${event.title || event.id}" has invalid times and could not block time.`);
      continue;
    }
    if (end > start) busyEvents.push({ start, end });
  }
  let occupied = mergeIntervals([
    ...busyEvents,
    ...retainedRanges.map(({ start, end }) => ({ start: start - breakMs, end: end + breakMs })),
  ]);

  const activeTasks = [];
  const unscheduled = [];
  const seenTaskIds = new Set();
  for (const task of tasks) {
    if (!task || task.completed) continue;
    const taskId = String(task.id);
    if (seenTaskIds.has(taskId)) { warn(`Duplicate task id "${taskId}" was ignored.`); continue; }
    seenTaskIds.add(taskId);
    const estimate = task.estimateMinutes;
    const validEstimate = typeof estimate === 'number' && Number.isFinite(estimate) && estimate > 0;
    const due = instant(task.dueAt);
    const validDue = Number.isFinite(due);
    const covered = coveredByTask.get(taskId) || 0;
    const remaining = validEstimate ? Math.max(0, Math.round(estimate * MINUTE) - covered) : null;
    if (validEstimate && remaining === 0) {
      if (covered > Math.round(estimate * MINUTE)) warn(`Retained blocks for "${label(task)}" exceed its estimate; no more time was added.`);
      if (!validDue) warn(`Task "${label(task)}" is covered by retained blocks but still needs a valid deadline.`);
      continue;
    }
    if (!validEstimate || !validDue) {
      const missing = [!validEstimate && 'a positive time estimate', !validDue && 'a valid deadline'].filter(Boolean).join(' and ');
      unscheduled.push({ taskId: task.id, minutes: remaining === null ? null : remaining / MINUTE, reason: `Add ${missing} before scheduling this task.` });
      continue;
    }
    let release = -Infinity;
    if (task.availableAt !== null && task.availableAt !== undefined && task.availableAt !== '') {
      release = instant(task.availableAt);
      if (!Number.isFinite(release)) {
        unscheduled.push({ taskId: task.id, minutes: remaining / MINUTE, reason: 'The release date is invalid. Correct it before scheduling.' });
        continue;
      }
    }
    const cutoff = due - bufferMs;
    if (cutoff <= now) {
      unscheduled.push({ taskId: task.id, minutes: remaining / MINUTE, reason: due <= now
        ? 'The deadline has passed. Update it before scheduling.'
        : 'The early-finish target has passed. Reduce the buffer or update the deadline.' });
      continue;
    }
    if (release >= cutoff) {
      unscheduled.push({ taskId: task.id, minutes: remaining / MINUTE, reason: 'The task becomes available at or after its early-finish target. Reduce the buffer or revise the dates.' });
      continue;
    }
    if (remaining < ABSOLUTE_MINIMUM) {
      unscheduled.push({ taskId: task.id, minutes: remaining / MINUTE, reason: 'Less than five minutes remain. Adjust the estimate or retained blocks rather than creating a tiny session.' });
      continue;
    }
    if (release >= horizonEnd) {
      unscheduled.push({ taskId: task.id, minutes: remaining / MINUTE, reason: 'The task is not available within this planning horizon.' });
      continue;
    }
    activeTasks.push({ task, remaining, release, cutoff });
  }

  const taskMap = new Map(tasks.filter(Boolean).map(task => [String(task.id), task]));
  for (let i = 0; i < retainedRanges.length; i++) {
    const { start, end, block } = retainedRanges[i];
    for (let j = i + 1; j < retainedRanges.length; j++) {
      const other = retainedRanges[j];
      if (start < other.end + breakMs && other.start - breakMs < end) {
        warn(`Retained blocks "${block.id}" and "${other.block.id}" overlap or do not leave the selected break. They were preserved for you to review.`);
      }
    }
    if (block.status === 'done') continue;
    const task = taskMap.get(String(block.taskId));
    const due = task ? instant(task.dueAt) : NaN;
    const release = task ? instant(task.availableAt) : NaN;
    if (busyEvents.some(event => start < event.end && event.start < end)) warn(`Pinned block "${block.id}" overlaps a busy calendar event. It was preserved for you to review.`);
    if (start < now) warn(`Pinned block "${block.id}" starts in the past. It was preserved for you to review.`);
    if ((Number.isFinite(due) && end > due - bufferMs) || (Number.isFinite(release) && start < release)) {
      warn(`Pinned block "${block.id}" is outside its task's release or early-finish target. It was preserved for you to review.`);
    }
    const inHorizon = start >= days[0]?.start && end <= horizonEnd;
    if (inHorizon) {
      const covered = days.flatMap(day => day.windows).reduce((sum, window) => sum + Math.max(0, Math.min(end, window.end) - Math.max(start, window.start)), 0);
      if (covered < end - start) warn(`Pinned block "${block.id}" is outside selected study availability. It was preserved for you to review.`);
    }
  }

  activeTasks.sort((a, b) => a.cutoff - b.cutoff || a.release - b.release || lexical(a.task.id, b.task.id));
  const generated = [];
  for (const item of activeTasks) {
    for (const day of days) {
      if (item.remaining <= 0) break;
      if (day.end <= now || day.end <= item.release || day.start >= item.cutoff || day.usedMs >= day.maxMs) continue;
      while (item.remaining >= ABSOLUTE_MINIMUM && day.maxMs - day.usedMs >= ABSOLUTE_MINIMUM) {
        let choice = null;
        for (const slot of subtractIntervals(day.windows, occupied)) {
          const start = Math.ceil(Math.max(slot.start, now, item.release) / MINUTE) * MINUTE;
          const end = Math.min(slot.end, item.cutoff);
          let duration = Math.min(sessionMs, end - start, item.remaining, day.maxMs - day.usedMs);
          if (duration < ABSOLUTE_MINIMUM) continue;
          const tail = item.remaining - duration;
          // E.g. 62 minutes becomes 57 + 5, never 60 + an unusable 2.
          if (tail > 0 && tail < ABSOLUTE_MINIMUM) duration -= ABSOLUTE_MINIMUM - tail;
          if (duration < ABSOLUTE_MINIMUM || (duration < minimumMs && duration < item.remaining)) continue;
          choice = { start, end: start + duration, duration };
          break;
        }
        if (!choice) break;
        generated.push({
          id: `plan-${encodeURIComponent(String(item.task.id))}-${choice.start}-${choice.duration}`,
          taskId: item.task.id,
          start: new Date(choice.start).toISOString(), end: new Date(choice.end).toISOString(),
          status: 'planned', pinned: false,
        });
        item.remaining -= choice.duration;
        day.usedMs += choice.duration;
        occupied = mergeIntervals([...occupied, { start: choice.start - breakMs, end: choice.end + breakMs }]);
      }
    }
    if (item.remaining > 0) {
      unscheduled.push({ taskId: item.task.id, minutes: item.remaining / MINUTE,
        reason: 'Not enough usable study time remains within your availability, daily limit, planning horizon, and early-finish target. Adjust those settings or reduce the workload.' });
    }
  }

  const resultBlocks = [...retained, ...generated].sort((a, b) => {
    const aStart = instant(a.start), bStart = instant(b.start);
    return (Number.isFinite(aStart) ? aStart : Infinity) - (Number.isFinite(bStart) ? bStart : Infinity) || lexical(a.id, b.id);
  });
  unscheduled.sort((a, b) => lexical(a.taskId, b.taskId));
  return {
    blocks: resultBlocks,
    unscheduled,
    warnings,
    stats: {
      scheduledMinutes: generated.reduce((sum, block) => sum + (instant(block.end) - instant(block.start)) / MINUTE, 0),
      taskCount: new Set(generated.map(block => String(block.taskId))).size,
      blockCount: generated.length,
    },
  };
}
