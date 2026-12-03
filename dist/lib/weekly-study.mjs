import { buildPlan } from './planner.mjs';
import { addDays, localDateKey, startOfWeek, zonedDateTime } from './dates.mjs';
import { courseCompletionInstant, courseFinishInstant, courseStudyCutoff, reportedMinutesForWeek, sanitizeCourseWorkload, weeklyTargetFor } from './course-workload.mjs';

const MINUTE = 60_000;
const MINIMUM = 5 * MINUTE;
const MAX_VIRTUAL_TASKS = 5000;

function instant(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

function courseDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new RangeError('Course study dates must be YYYY-MM-DD dates.');
  return addDays(value, 0);
}

function horizon(prefs, nowISO) {
  const now = instant(nowISO);
  let timezone = prefs.timezone || 'America/Phoenix';
  try { localDateKey(now, timezone); } catch { timezone = 'America/Phoenix'; }
  const today = localDateKey(now, timezone);
  let firstDate = prefs.planStart || today;
  try { firstDate = addDays(firstDate, 0); } catch { firstDate = today; }
  if (firstDate < today) firstDate = today;
  const n = prefs.horizonDays;
  const days = typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 366 ? Math.floor(n) : 21;
  const endDate = addDays(firstDate, days);
  const weeks = [];
  for (let date = startOfWeek(firstDate); date < endDate; date = addDays(date, 7)) {
    const nextDate = addDays(date, 7);
    weeks.push({ date, nextDate, start: zonedDateTime(date, '00:00', timezone),
      end: zonedDateTime(nextDate, '00:00', timezone), partial: date < firstDate || nextDate > endDate });
  }
  return { timezone, firstDate, endDate, weeks };
}

function recordThroughDate(input, timezone) {
  const today = localDateKey(instant(input.nowISO), timezone);
  try { return input.studyRecordsThrough ? addDays(input.studyRecordsThrough, 0) : today; } catch { return today; }
}

function generatedId(value) {
  if (typeof value !== 'string') return '';
  if (!value.startsWith('history:')) return value;
  const wrapped = value.slice('history:'.length);
  try { return decodeURIComponent(wrapped); } catch { return wrapped; }
}

function generatedOccurrence(value) {
  const match = /^plan-(.+)-(\d+)-(\d+)$/.exec(generatedId(value));
  if (!match) return null;
  const start = Number(match[2]), duration = Number(match[3]), end = start + duration;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(duration) || duration <= 0
    || duration > 7 * 86_400_000 || !Number.isSafeInteger(end) || end > 8_640_000_000_000_000) return null;
  let identity;
  try { identity = decodeURIComponent(match[1]); } catch { return null; }
  return { identity, start, end };
}

function hiddenIdSet(values) {
  const ids = new Set(), intervals = new Map();
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== 'string') continue;
    ids.add(value);
    ids.add(generatedId(value));
    const occurrence = generatedOccurrence(value);
    if (occurrence) {
      const entries = intervals.get(occurrence.identity) || [];
      entries.push({ start: occurrence.start, end: occurrence.end });
      intervals.set(occurrence.identity, entries);
    }
  }
  // Index merged intervals per task so a large deletion list does not require
  // comparing every candidate with every removed occurrence.
  for (const [identity, entries] of intervals) {
    const merged = [];
    for (const entry of entries.sort((a, b) => a.start - b.start || a.end - b.end)) {
      const last = merged.at(-1);
      if (last && entry.start <= last.end) last.end = Math.max(last.end, entry.end);
      else merged.push({ ...entry });
    }
    intervals.set(identity, merged);
  }
  return { ids, intervals };
}

function hiddenBlock(block, hidden) {
  if (block.status === 'done' || block.manual === true || block.provenance === 'manual') return false;
  if (hidden.ids.has(block.id) || hidden.ids.has(generatedId(block.id))) return true;
  const occurrence = generatedOccurrence(block.id);
  const entries = occurrence && hidden.intervals.get(occurrence.identity);
  if (!entries?.length) return false;
  // Advancing now can shift a generated session by a minute on reload. It is
  // still the removed occurrence while it overlaps that task's deleted slot.
  let low = 0, high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle].start < occurrence.end) low = middle + 1;
    else high = middle;
  }
  return low > 0 && entries[low - 1].end > occurrence.start;
}

/**
 * Hide deleted generated occurrences only after scheduling. Keeping them in the
 * scheduling pass prevents a refresh from immediately refilling the same slot.
 * Their minutes are removed from visible totals and returned as unplanned work.
 * Manual entries, actual logged sessions, and submission records are unaffected.
 */
export function filterHiddenStudy(plan, input = {}) {
  const hidden = hiddenIdSet(input.calendarHiddenIds);
  if (!hidden.ids.size) return plan;
  const removed = plan.blocks.filter(block => hiddenBlock(block, hidden));
  if (!removed.length) return plan;
  const blocks = plan.blocks.filter(block => !hiddenBlock(block, hidden));
  const tasks = new Map((input.tasks || []).filter(Boolean).map(task => [String(task.id), task]));
  const courseIdFor = block => block.courseId || tasks.get(String(block.taskId))?.courseId;
  const minutes = block => Math.max(0, instant(block.end) - instant(block.start)) / MINUTE;
  const note = 'Study time removed from the calendar remains unplanned.';
  const append = reason => reason?.includes(note) ? reason : [reason, note].filter(Boolean).join(' ');
  const unscheduled = new Map((plan.unscheduled || []).map(row => [String(row.taskId), { ...row }]));
  for (const id of new Set(removed.filter(block => block.taskId != null).map(block => String(block.taskId)))) {
    const task = tasks.get(id);
    if (!task || task.completed) continue;
    const old = unscheduled.get(id);
    const estimate = task.estimateMinutes;
    const remaining = typeof estimate === 'number' && Number.isFinite(estimate) && estimate > 0
      ? Math.max(0, estimate - blocks.filter(block => String(block.taskId) === id).reduce((sum, block) => sum + minutes(block), 0)) : null;
    if (remaining === 0) continue;
    unscheduled.set(id, { taskId: task.id, minutes: remaining, reason: append(old?.reason) });
  }
  const span = horizon(input.prefs || {}, input.nowISO);
  const planningStart = Math.max(instant(input.nowISO), instant(zonedDateTime(span.firstDate, '00:00', span.timezone)));
  const planningEnd = instant(zonedDateTime(span.endDate, '00:00', span.timezone));
  const weekly = new Map((plan.weeklyUnscheduled || []).map(row => [`${row.courseId}\u0000${row.weekStart}`, { ...row }]));
  for (const course of (Array.isArray(input.courses) ? input.courses : []).slice(0, 100)) {
    let from, through;
    try {
      const first = courseDate(course.studyFrom), last = courseDate(course.studyThrough);
      if (first && last && first > last) continue;
      from = first ? instant(zonedDateTime(first, '00:00', span.timezone)) : -Infinity;
      through = Math.min(last ? instant(zonedDateTime(addDays(last, 1), '00:00', span.timezone)) : Infinity, courseStudyCutoff(course));
    } catch { continue; }
    for (const week of span.weeks) {
      const target = weeklyTargetFor(course, week.date);
      if (target <= 0) continue;
      const weekStart = instant(week.start), weekEnd = instant(week.end);
      const activeStart = Math.max(from, weekStart), activeEnd = Math.min(through, weekEnd);
      if (activeEnd <= activeStart || activeEnd <= planningStart || activeStart >= planningEnd) continue;
      const overlap = block => Math.max(0, Math.min(instant(block.end), weekEnd) - Math.max(instant(block.start), weekStart)) / MINUTE;
      if (!removed.some(block => courseIdFor(block) === course.id && overlap(block) > 0)) continue;
      const covered = blocks.filter(block => courseIdFor(block) === course.id).reduce((sum, block) => sum + overlap(block), 0)
        + reportedMinutesForWeek(input.studyRecords, course.id, week.date, recordThroughDate(input, span.timezone));
      const remaining = Math.max(0, target - covered), key = `${course.id}\u0000${week.date}`;
      if (remaining === 0) { weekly.delete(key); continue; }
      const old = weekly.get(key);
      let reason = append(old?.reason);
      if (!old && week.partial) reason += ' This horizon covers only part of the week; the full weekly target is still shown.';
      if (!old && (activeStart > weekStart || activeEnd < weekEnd)) reason += ' The course study dates cover only part of this week; the full weekly target is still shown.';
      weekly.set(key, { courseId: course.id, weekStart: week.date, minutes: remaining, reason });
    }
  }
  const retained = new Set((input.blocks || []).filter(block => block && (block.status === 'done' || block.pinned || block.manual === true || block.provenance === 'manual')).map(block => block.id));
  const generated = blocks.filter(block => !retained.has(block.id));
  const workIds = new Set(generated.map(block => block.taskId != null ? `task:${block.taskId}` : `course:${block.courseId}:${block.weekStart}`));
  return { ...plan, blocks,
    unscheduled: [...unscheduled.values()].sort((a, b) => String(a.taskId).localeCompare(String(b.taskId))),
    weeklyUnscheduled: [...weekly.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart) || String(a.courseId).localeCompare(String(b.courseId))),
    stats: { ...plan.stats, scheduledMinutes: generated.reduce((sum, block) => sum + minutes(block), 0), blockCount: generated.length, taskCount: workIds.size } };
}

/**
 * Plan known assignments first, then use remaining capacity for weekly course
 * targets. Assignment time counts toward each target. A target applies to the
 * whole Monday-Sunday week, including a partially visible horizon week.
 *
 * Weekly work is temporary planner input, never an addition to saved tasks.
 * Session-sized tasks alternate courses so one large target cannot consume all
 * residual time before another course gets a turn. This is a bounded heuristic,
 * not a guarantee that the requested workload fits.
 */
export function buildStudyPlan(input = {}) {
  // A manually created calendar entry must survive replanning even if an older
  // caller cleared its pin while changing completion status.
  input = { ...input, blocks: (input.blocks || []).map(block => block && (block.manual === true || block.provenance === 'manual')
    ? { ...block, pinned: true } : block) };
  const { tasks = [], courses = [], prefs = {} } = input;
  const courseById = new Map((Array.isArray(courses) ? courses : []).filter(Boolean).map(course => [course.id, course]));
  const taskById = new Map(tasks.filter(Boolean).map(task => [String(task.id), task]));
  // Saved generated pins can outlive a newly confirmed course completion. Trim
  // only generated plans; a person's own entries and completed logs are evidence.
  input.blocks = input.blocks.flatMap(block => {
    if (!block || block.status === 'done' || block.manual === true || block.provenance === 'manual') return [block];
    const course = courseById.get(block.courseId || taskById.get(String(block.taskId))?.courseId);
    const cutoff = courseStudyCutoff(course);
    if (!Number.isFinite(cutoff) || instant(block.end) <= cutoff) return [block];
    if (cutoff - instant(block.start) < MINIMUM) return [];
    return [{ ...block, end: new Date(cutoff).toISOString() }];
  });
  const requestedBuffer = prefs.finishEarlyHours;
  const buffer = (typeof requestedBuffer === 'number' && Number.isFinite(requestedBuffer) && requestedBuffer >= 0 ? requestedBuffer : 24) * 60 * MINUTE;
  const baseTasks = tasks.flatMap(task => {
    if (!task) return [task];
    const course = courseById.get(task.courseId), completed = courseCompletionInstant(course);
    if (!task.completed && completed <= instant(input.nowISO)) return [];
    const finish = courseFinishInstant(course), due = instant(task.dueAt);
    // An explicit finish goal replaces the general early-finish buffer for this
    // course. Offset the planner's internal deadline so its cutoff is exactly
    // min(official due, finish goal), also bounded by a confirmed completion.
    // Never alter the saved task or invent a missing official due date.
    if (!Number.isFinite(due) || (!Number.isFinite(finish) && !Number.isFinite(completed))) return [task];
    const cutoff = Math.min(completed, Number.isFinite(finish) ? Math.min(due, finish) : due - buffer);
    return [{ ...task, dueAt: new Date(cutoff + buffer).toISOString() }];
  });
  const base = buildPlan({ ...input, tasks: baseTasks });
  const span = horizon(prefs, input.nowISO);
  const warnings = new Set(base.warnings);
  const activeCourses = [];
  const seen = new Set();
  if (!Array.isArray(courses)) warnings.add('Weekly targets could not be read because courses must be a list.');
  for (const course of (Array.isArray(courses) ? courses : []).slice(0, 100)) {
    const target = course?.weeklyTargetMinutes;
    let workload;
    try { workload = sanitizeCourseWorkload(course); }
    catch (error) {
      warnings.add(`The workload settings for "${course?.name || course?.id || 'Course'}" are invalid: ${error.message}`);
      continue;
    }
    const overrideHasTime = workload.weeklyTargetOverrides?.some(row => row.minutes > 0);
    if ((target === undefined || target === null || target === '' || target === 0) && !overrideHasTime) continue;
    if (typeof course.id !== 'string' || !course.id.trim() || seen.has(course.id)) {
      warnings.add('A weekly target with a missing or duplicate course ID was ignored.');
      continue;
    }
    if (target != null && target !== '' && (typeof target !== 'number' || !Number.isFinite(target) || target < 0 || target > 10080)) {
      warnings.add(`The weekly target for "${course.name || course.id}" is invalid and was ignored.`);
      continue;
    }
    let from, through;
    try {
      from = courseDate(course.studyFrom);
      through = courseDate(course.studyThrough);
      if (from && through && from > through) throw new RangeError('Course study dates are reversed.');
    } catch {
      warnings.add(`The study dates for "${course.name || course.id}" are invalid; its weekly target was not scheduled.`);
      continue;
    }
    seen.add(course.id);
    activeCourses.push({ ...course, ...workload, _from: from ? instant(zonedDateTime(from, '00:00', span.timezone)) : -Infinity,
      _through: Math.min(through ? instant(zonedDateTime(addDays(through, 1), '00:00', span.timezone)) : Infinity, courseStudyCutoff(course)) });
  }
  if (Array.isArray(courses) && courses.length > 100) warnings.add('Only the first 100 courses were considered for weekly targets.');
  const result = () => filterHiddenStudy({ ...base, warnings: [...warnings], weeklyUnscheduled: [] }, input);
  if (!activeCourses.length) return result();

  const { weeks } = span;
  const planningStart = Math.max(instant(input.nowISO), instant(zonedDateTime(span.firstDate, '00:00', span.timezone)));
  const planningEnd = instant(zonedDateTime(span.endDate, '00:00', span.timezone));
  const taskCourses = new Map(tasks.filter(Boolean).map(task => [String(task.id), task.courseId]));
  const coverage = new Map(activeCourses.map(course => [course.id, new Map(weeks.map(week => [week.date,
    reportedMinutesForWeek(input.studyRecords, course.id, week.date, recordThroughDate(input, span.timezone)) * MINUTE]))]));
  for (const block of base.blocks) {
    const courseId = block.courseId || taskCourses.get(String(block.taskId));
    const byWeek = coverage.get(courseId);
    if (!byWeek) continue;
    const start = instant(block.start), end = instant(block.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    for (const week of weeks) {
      const overlap = Math.max(0, Math.min(end, Date.parse(week.end)) - Math.max(start, Date.parse(week.start)));
      if (overlap) byWeek.set(week.date, (byWeek.get(week.date) || 0) + overlap);
    }
  }

  const groups = weeks.flatMap(week => activeCourses.map((course, courseIndex) => {
    const start = Math.max(instant(week.start), course._from), end = Math.min(instant(week.end), course._through);
    if (end <= start || end <= planningStart || start >= planningEnd) return null;
    const required = Math.max(0, Math.round(weeklyTargetFor(course, week.date) * MINUTE) - (coverage.get(course.id).get(week.date) || 0));
    return { courseId: course.id, courseIndex, week, priority: course.weeklyTargetOverrides?.some(row => row.weekStart === week.date) === true,
      title: `${course.name || course.id} study and review`,
      start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      coursePartial: start > instant(week.start) || end < instant(week.end), required, allocated: 0, scheduled: 0 };
  }).filter(group => group && group.required > 0));
  if (!groups.length) return result();

  const session = prefs.sessionMinutes;
  const chunk = Math.round((typeof session === 'number' && Number.isFinite(session) && session >= 5 ? session : 60) * MINUTE);
  // Avoid any accidental collision with a real task ID, including imported IDs.
  const actualIds = new Set(tasks.filter(Boolean).map(task => String(task.id)));
  let prefix = 'weekly-study:';
  while ([...actualIds].some(id => id.startsWith(prefix))) prefix = `_${prefix}`;
  const virtual = [];
  const taskGroups = new Map();
  for (const week of weeks) {
    const pending = groups.filter(group => group.week.date === week.date);
    for (let round = 0; pending.some(group => group.required - group.allocated >= MINIMUM); round++) {
      if (virtual.length >= MAX_VIRTUAL_TASKS) break;
      for (const group of pending) {
        const remaining = group.required - group.allocated;
        if (remaining < MINIMUM || virtual.length >= MAX_VIRTUAL_TASKS) continue;
        let duration = Math.min(chunk, remaining);
        const tail = remaining - duration;
        if (tail > 0 && tail < MINIMUM) duration -= MINIMUM - tail;
        const id = `${prefix}${week.date}:${String(round).padStart(6, '0')}:${String(group.courseIndex).padStart(3, '0')}:${encodeURIComponent(group.courseId)}`;
        const task = { id, title: group.title, courseId: group.courseId, module: '',
          estimateMinutes: duration / MINUTE, dueAt: group.end, availableAt: group.start, completed: false };
        virtual.push(task);
        taskGroups.set(id, group);
        group.allocated += duration;
      }
    }
    if (virtual.length >= MAX_VIRTUAL_TASKS) break;
  }
  const limited = groups.some(group => group.required - group.allocated >= MINIMUM);
  if (limited) warnings.add('Weekly planning reached its limit of 5,000 planning entries. Shortfalls include time that was not attempted. Reduce the horizon or the number of weekly targets and rebuild.');

  // A dated target is an explicit request to focus that week's remaining course
  // study. Give it capacity after real assignments and before ordinary recurring
  // targets. Otherwise an earlier course completion cutoff can consume the whole
  // week merely because the core scheduler sorts temporary tasks by deadline.
  // This changes generic filler only; it never displaces actual assignments.
  const priorityTasks = virtual.filter(task => taskGroups.get(task.id).priority);
  const ordinaryTasks = virtual.filter(task => !taskGroups.get(task.id).priority);
  const second = { blocks: base.blocks, stats: { scheduledMinutes: 0, blockCount: 0 } };
  for (const phaseTasks of [priorityTasks, ordinaryTasks]) {
    if (!phaseTasks.length) continue;
    const phase = buildPlan({ ...input, tasks: phaseTasks,
      blocks: second.blocks.map(block => ({ ...block, pinned: true })),
      prefs: { ...prefs, finishEarlyHours: 0 },
    });
    second.blocks = phase.blocks;
    second.stats.scheduledMinutes += phase.stats.scheduledMinutes;
    second.stats.blockCount += phase.stats.blockCount;
    for (const warning of phase.warnings) warnings.add(warning);
  }
  const originals = new Map(base.blocks.map(block => [block.id, block]));
  const newGroups = new Set();
  const blocks = second.blocks.map(block => {
    if (originals.has(block.id)) return { ...originals.get(block.id) };
    const group = taskGroups.get(block.taskId);
    if (!group) return block;
    group.scheduled += instant(block.end) - instant(block.start);
    newGroups.add(group);
    return { ...block, pinned: false, taskId: null, kind: 'course-study', courseId: group.courseId,
      title: group.title, weekStart: group.week.date };
  });
  const weeklyUnscheduled = groups.filter(group => group.scheduled < group.required).map(group => {
    const remaining = group.required - group.scheduled;
    let reason = remaining < MINIMUM
      ? 'Less than five minutes remain in this weekly target. Adjust the target rather than creating a tiny session.'
      : 'Not enough usable study time remains in this week within your availability, recurring commitments, daily limits, and planning horizon. Reduce the weekly target or adjust those settings.';
    if (limited && group.required - group.allocated >= MINIMUM) reason += ' Some time was not attempted because the planning entry limit was reached.';
    if (group.week.partial) reason += ' This horizon covers only part of the week; the full weekly target is still shown.';
    if (group.coursePartial) reason += ' The course study dates cover only part of this week; the full weekly target is still shown.';
    return { courseId: group.courseId, weekStart: group.week.date, minutes: remaining / MINUTE, reason };
  });
  return filterHiddenStudy({ blocks, unscheduled: base.unscheduled, weeklyUnscheduled, warnings: [...warnings],
    stats: { scheduledMinutes: base.stats.scheduledMinutes + second.stats.scheduledMinutes,
      blockCount: base.stats.blockCount + second.stats.blockCount,
      taskCount: base.stats.taskCount + newGroups.size } }, input);
}
