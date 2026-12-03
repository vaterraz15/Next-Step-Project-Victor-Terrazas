import { addDays, localDateKey, startOfWeek, zonedDateTime } from './dates.mjs';
import { applyGradeRecords, findGradeMatch, validateGradeImport } from './grade-imports.mjs';
import { applyPlanningSetup, normalizeCourseCode, validatePlanningSetup } from './routines.mjs';
import { createEmptyState } from './state.mjs';
import { buildStudyPlan, filterHiddenStudy } from './weekly-study.mjs';
import { courseCompletionInstant, reportedMinutesForWeek, sanitizeCourseWorkload, weeklyTargetFor } from './course-workload.mjs';

const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_BLOCKS = 4000;

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return NaN;
  try { addDays(value.slice(0, 10), 0); } catch { return NaN; }
  return Date.parse(value);
}

function dateKey(value, label = 'Date') {
  if (typeof value !== 'string') throw new RangeError(`${label} must be a YYYY-MM-DD date.`);
  try { return addDays(value, 0); } catch { throw new RangeError(`${label} must be a real YYYY-MM-DD date.`); }
}

function optionalDate(value) {
  try { return dateKey(value); } catch { return null; }
}

function checkedZone(value) {
  const zone = value || 'America/Phoenix';
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0); return zone; }
  catch { throw new RangeError('Choose a valid timezone before building the history.'); }
}

function checkedNow(value) {
  const now = instant(value);
  if (!Number.isFinite(now)) throw new RangeError('A valid nowISO with a timezone offset is required.');
  return now;
}

function dueDate(task, timezone) {
  const due = instant(task.dueAt);
  return Number.isFinite(due) ? localDateKey(due, timezone) : optionalDate(task.dueDate);
}

function clone(value) { return structuredClone(value); }

function referenceText(value, label, max = 300) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[<>\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`The reference has an invalid ${label}.`);
  }
  return value.trim();
}

function referenceCourses(next, value) {
  const key = normalizeCourseCode(value);
  const matches = next.courses.filter(course => [course.id, course.name,
    ...next.tasks.filter(task => task.courseId === course.id).map(task => task.sourceCourseCode)]
    .some(candidate => candidate && normalizeCourseCode(candidate) === key));
  if (matches.length !== 1) throw new Error(`Reference course "${value}" must match exactly one saved course.`);
  return matches[0];
}

function checkedReferenceChanges(reference, now, timezone) {
  const courseUpdates = reference.courseUpdates ?? [], studySessions = reference.studySessions ?? [];
  const routineExclusions = reference.routineExclusions ?? [], calendarEvents = reference.calendarEvents ?? [];
  if (!Array.isArray(courseUpdates) || courseUpdates.length > 100) throw new Error('The reference has an invalid course updates list.');
  if (!Array.isArray(studySessions) || studySessions.length > 200) throw new Error('The reference has an invalid study sessions list.');
  if (!Array.isArray(routineExclusions) || routineExclusions.length > 2000) throw new Error('The reference has an invalid routine exclusions list.');
  if (!Array.isArray(calendarEvents) || calendarEvents.length > 200) throw new Error('The reference has an invalid calendar events list.');
  const exclusions = routineExclusions.map(exclusion => {
    if (!exclusion || typeof exclusion !== 'object') throw new Error('The reference has an invalid routine exclusion.');
    return { routineId: referenceText(exclusion.routineId, 'routine exclusion ID'), date: dateKey(exclusion.date, 'Routine exclusion date') };
  });
  const events = calendarEvents.map(event => {
    if (!event || typeof event !== 'object') throw new Error('The reference has an invalid calendar event.');
    const id = referenceText(event.id, 'calendar event ID'), title = referenceText(event.title, 'calendar event title');
    const start = instant(event.start), end = instant(event.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 7 * DAY) throw new Error('Reference calendar events need valid start and end times within seven days.');
    if (!['work', 'personal', 'break', 'other'].includes(event.calendarKind)) throw new Error('The reference has an invalid calendar event type.');
    return { id, uid: id, title, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      calendarKind: event.calendarKind, sourceId: `manual-${event.calendarKind}`, manual: true, allDay: false, transparent: false };
  });
  if (new Set(events.map(event => event.id)).size !== events.length) throw new Error('The reference has duplicate calendar event IDs.');
  const courses = courseUpdates.map(update => {
    if (!update || typeof update !== 'object') throw new Error('The reference has an invalid course update.');
    const course = referenceText(update.course, 'course name', 200), metadata = sanitizeCourseWorkload(update);
    const result = { course, metadata, clear: ['studyCompletedAt', 'finishBy'].filter(field => update[field] === null) };
    for (const field of ['studyFrom', 'studyThrough']) {
      if (update[field] != null) result.metadata[field] = dateKey(update[field], 'Course study date');
    }
    if (Number.isFinite(instant(metadata.studyCompletedAt)) && instant(metadata.studyCompletedAt) > now) throw new Error('A reference course completion cannot be in the future.');
    return result;
  });
  const sessions = studySessions.map(session => {
    if (!session || typeof session !== 'object') throw new Error('The reference has an invalid study session.');
    const id = referenceText(session.id, 'study session ID'), course = referenceText(session.course, 'study session course', 200);
    const title = referenceText(session.title || 'Study session', 'study session title');
    if (Object.hasOwn(session, 'date')) {
      const date = dateKey(session.date, 'Reported study date'), minutes = session.durationMinutes;
      if (session.start != null || session.end != null) throw new Error('A reference study session must use either a date and duration or exact start and end times.');
      if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) throw new Error('Reported study duration must be between 0 and 1,440 minutes.');
      if (date > localDateKey(now, timezone)) throw new Error('A reported study date cannot be in the future.');
      return { id, course, title, date, durationMinutes: minutes };
    }
    const start = instant(session.start), end = instant(session.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > DAY) throw new Error('Reference study sessions need valid start and end times within 24 hours.');
    if (!['done', 'planned'].includes(session.status)) throw new Error('Reference study sessions need a done or planned status.');
    if (session.status === 'done' && end > now) throw new Error('A completed reference study session cannot end in the future.');
    return { id, course, title, start: new Date(start).toISOString(), end: new Date(end).toISOString(), status: session.status };
  });
  if (new Set(sessions.map(session => session.id)).size !== sessions.length) throw new Error('The reference has duplicate study session IDs.');
  return { courses, sessions, exclusions, events };
}

function applyReferenceChanges(next, changes, timezone, now) {
  const warnings = [];
  const updated = new Set();
  for (const update of changes.courses) {
    const course = referenceCourses(next, update.course);
    if (updated.has(course.id)) throw new Error('The reference has duplicate updates for a course.');
    updated.add(course.id);
    for (const field of update.clear) delete course[field];
    Object.assign(course, update.metadata);
    if (course.studyFrom && course.studyThrough && course.studyFrom > course.studyThrough) throw new Error('The reference has reversed course study dates.');
  }
  next.studyRecords = next.studyRecords || [];
  for (const session of changes.sessions) {
    const course = referenceCourses(next, session.course);
    if ([...next.tasks, ...next.courses, ...next.events, ...next.routines].some(item => item.id === session.id)) throw new Error('A reference study session ID conflicts with another saved item.');
    if (session.date) {
      const record = { id: session.id, courseId: course.id, title: session.title, date: session.date,
        durationMinutes: session.durationMinutes, status: 'done', provenance: 'reported' };
      const index = next.studyRecords.findIndex(item => item.id === record.id);
      if (index >= 0) next.studyRecords[index] = record;
      else {
        if (next.studyRecords.length >= 20000) throw new Error('The reference would exceed the reported study limit.');
        next.studyRecords.push(record);
      }
      next.blocks = next.blocks.filter(item => item.id !== record.id);
      continue;
    }
    const block = { id: session.id, taskId: null, kind: 'course-study', courseId: course.id, title: session.title,
      weekStart: startOfWeek(localDateKey(session.start, timezone)), start: session.start, end: session.end,
      status: session.status, pinned: true, manual: true, provenance: session.status === 'done' ? 'logged' : 'manual' };
    const index = next.blocks.findIndex(item => item.id === block.id);
    if (index >= 0) next.blocks[index] = block;
    else {
      if (next.blocks.length >= 20000) throw new Error('The reference would exceed the study block limit.');
      next.blocks.push(block);
    }
    next.studyRecords = next.studyRecords.filter(item => item.id !== block.id);
  }
  for (const exclusion of changes.exclusions) {
    const routine = (next.routines || []).find(item => item.id === exclusion.routineId);
    if (!routine) { warnings.push(`The one-day change for "${exclusion.routineId}" was skipped because that recurring commitment is no longer saved.`); continue; }
    const dates = new Set(routine.excludedDates || []);
    dates.add(exclusion.date);
    if (dates.size > 1000) throw new Error('The reference would exceed the routine date-exclusion limit.');
    routine.excludedDates = [...dates].sort();
  }
  for (const event of changes.events) {
    if ([...next.tasks, ...next.courses, ...next.blocks, ...next.studyRecords, ...(next.routines || [])].some(item => item.id === event.id)) throw new Error('A reference calendar event ID conflicts with another saved item.');
    if (!next.sources.some(source => source.id === event.sourceId)) {
      if (next.sources.length >= 100) throw new Error('The reference would exceed the calendar source limit.');
      next.sources.push({ id: event.sourceId, name: 'Manual calendar items', provider: 'manual', kind: event.calendarKind,
        fileName: '', importedAt: new Date(now).toISOString() });
    }
    const index = next.events.findIndex(item => item.id === event.id);
    if (index >= 0) next.events[index] = event;
    else {
      if (next.events.length >= 20000) throw new Error('The reference would exceed the calendar event limit.');
      next.events.push(event);
    }
  }
  return warnings;
}

/** Update obsolete cached planning rows without turning automatic planning on. */
function reconcileReferencePlan(next, changes, timezone, now) {
  const affected = new Map(), courses = new Map(next.courses.map(course => [course.id, course]));
  const tasks = new Map(next.tasks.map(task => [task.id, task]));
  const touch = (courseId, week) => {
    if (!optionalDate(week)) return;
    const weeks = affected.get(courseId) || new Set();
    weeks.add(startOfWeek(week)); affected.set(courseId, weeks);
  };
  for (const update of changes.courses) {
    const course = referenceCourses(next, update.course);
    for (const override of update.metadata.weeklyTargetOverrides || []) touch(course.id, override.weekStart);
  }
  for (const session of changes.sessions) {
    const course = referenceCourses(next, session.course);
    if (session.date) touch(course.id, session.date);
    else {
      touch(course.id, localDateKey(session.start, timezone));
      touch(course.id, localDateKey(instant(session.end) - 1, timezone));
    }
  }
  const covered = new Set(), today = localDateKey(now, timezone);
  const retained = block => block.status === 'done' || block.pinned === true || block.manual === true || block.provenance === 'manual';
  const courseFor = block => block.courseId || tasks.get(block.taskId)?.courseId;
  const keyFor = (courseId, week) => `${courseId}\u0000${week}`;
  for (const [courseId, weeks] of affected) for (const week of weeks) {
    const start = instant(zonedDateTime(week, '00:00', timezone));
    const end = instant(zonedDateTime(addDays(week, 7), '00:00', timezone));
    const recorded = reportedMinutesForWeek(next.studyRecords, courseId, week, today);
    const keptMinutes = next.blocks.filter(block => retained(block) && courseFor(block) === courseId)
      .reduce((sum, block) => sum + Math.max(0, Math.min(instant(block.end), end) - Math.max(instant(block.start), start)) / MINUTE, 0);
    if (recorded + keptMinutes >= weeklyTargetFor(courses.get(courseId), week)) covered.add(keyFor(courseId, week));
  }
  next.blocks = next.blocks.filter(block => {
    if (retained(block) || block.status !== 'planned' || block.kind !== 'course-study' || block.taskId != null) return true;
    const start = instant(block.start), end = instant(block.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return true;
    const week = startOfWeek(localDateKey(start, timezone));
    // Only prune ordinary single-week generated filler. Retain any unusual
    // cross-week entry rather than modifying a user's saved interval.
    return startOfWeek(localDateKey(end - 1, timezone)) !== week || !covered.has(keyFor(courseFor(block), week));
  });
  if (!next.planInfo || typeof next.planInfo !== 'object') return;
  if (Array.isArray(next.planInfo.unscheduled)) next.planInfo.unscheduled = next.planInfo.unscheduled.filter(row => {
    const task = tasks.get(row.taskId);
    return task && !task.completed && courseCompletionInstant(courses.get(task.courseId)) > now;
  });
  if (Array.isArray(next.planInfo.weeklyUnscheduled)) next.planInfo.weeklyUnscheduled = next.planInfo.weeklyUnscheduled.filter(row =>
    courseCompletionInstant(courses.get(row.courseId)) > now && !covered.has(keyFor(row.courseId, row.weekStart)));
}

/**
 * Reconcile an explicitly supplied reference once per revision. This is stronger
 * than an ordinary reimport: confirmed reference evidence restores completion.
 * A subsequent manual reopen is preserved until another revision is supplied.
 */
export function applyReferenceWorkspace(state, reference, { idFactory, nowISO = new Date().toISOString() } = {}) {
  const revision = typeof reference?.revision === 'string' ? reference.revision.trim() : '';
  if (!reference || reference.version !== 1 || !revision || revision.length > 200
    || /[<>\u0000-\u001f\u007f]/.test(revision)) throw new Error('Choose a version 1 reference with a valid revision.');
  if (!state || !Array.isArray(state.tasks) || !Array.isArray(state.courses) || !Array.isArray(state.blocks)) throw new Error('The current workspace is invalid.');
  if (state.referenceRevision === revision) return { state, changed: false, warnings: [] };
  const now = checkedNow(nowISO);
  const historyStart = dateKey(reference.historyStart, 'History start');
  const historyEnd = dateKey(reference.historyEnd, 'History end');
  if (historyEnd < historyStart) throw new RangeError('History end must be on or after history start.');
  const data = validateGradeImport(reference.data);
  const planning = reference.data?.planning ? validatePlanningSetup(reference.data.planning) : null;
  const wasDemo = state.demo === true;
  const wasEmpty = state.tasks.length === 0 && state.courses.length === 0;
  const hadRoutines = Array.isArray(state.routines) && state.routines.length > 0;
  const timezone = checkedZone(state.prefs?.timezone || data.timezone);
  const changes = checkedReferenceChanges(reference, now, timezone);
  const starting = wasDemo ? createEmptyState({ ...state.prefs, timezone, planStart: localDateKey(now, timezone) }) : state;
  const priorTargets = new Map((wasDemo ? [] : state.courses).filter(course =>
    typeof course.weeklyTargetMinutes === 'number' && Number.isFinite(course.weeklyTargetMinutes)).map(course => [course.id, course.weeklyTargetMinutes]));
  const merged = applyGradeRecords(starting, data.assignments, idFactory ? { idFactory } : {});
  let next = merged.state;
  const warnings = [...merged.warnings];
  const recordDates = new Map();
  for (const row of data.assignments) {
    const match = findGradeMatch(row, next);
    if (match.status !== 'matched') continue;
    const saved = next.tasks.find(task => task.id === match.taskId);
    if (row.completed === true) saved.completed = true;
    const info = recordDates.get(saved.courseId) || { dates: [], dueDates: [], records: [], taskIds: new Set() };
    info.records.push(row);
    info.taskIds.add(saved.id);
    const due = dueDate(row, data.timezone);
    if (due) { info.dates.push(due); info.dueDates.push(due); }
    const submitted = instant(row.submittedAt);
    if (Number.isFinite(submitted)) info.dates.push(localDateKey(submitted, data.timezone));
    recordDates.set(saved.courseId, info);
  }
  const complete = new Set(next.tasks.filter(task => task.completed === true).map(task => task.id));
  next.blocks = next.blocks.filter(block => block.status !== 'planned' || block.manual === true || block.provenance === 'manual' || !complete.has(block.taskId));
  if (planning && (wasDemo || wasEmpty || !hadRoutines)) {
    const applied = applyPlanningSetup(next, planning);
    next = applied.state;
    warnings.push(...applied.warnings);
    // An explicit saved target, especially zero, is a user's existing choice.
    next.courses = next.courses.map(course => priorTargets.has(course.id)
      ? { ...course, weeklyTargetMinutes: priorTargets.get(course.id) } : course);
  }
  for (const course of next.courses) {
    const info = recordDates.get(course.id);
    if (!info?.dates.length) continue;
    const from = startOfWeek([...info.dates].sort()[0]);
    const through = [...(info.dueDates.length ? info.dueDates : info.dates)].sort().at(-1);
    const proposedFrom = Object.hasOwn(course, 'studyFrom') ? course.studyFrom : from;
    const proposedThrough = Object.hasOwn(course, 'studyThrough') ? course.studyThrough : through;
    if (optionalDate(proposedFrom) && optionalDate(proposedThrough) && proposedFrom > proposedThrough) {
      warnings.push(`The inferred study dates for "${course.name}" conflict with its saved dates and were not added.`);
      continue;
    }
    if (!Object.hasOwn(course, 'studyFrom')) course.studyFrom = from;
    if (!Object.hasOwn(course, 'studyThrough')) course.studyThrough = through;
    // A complete reference roster with dated submissions gives a concrete end
    // to the course workload. A partial import or grade-only row does not.
    const completeRoster = info.records.every(row => row.completed === true
      && Number.isFinite(instant(row.submittedAt)) && instant(row.submittedAt) <= now)
      && next.tasks.filter(task => task.courseId === course.id).every(task => info.taskIds.has(task.id));
    if (completeRoster) {
      const completed = Math.max(...info.records.map(row => instant(row.submittedAt)));
      const completedDate = localDateKey(completed, timezone);
      if (!course.studyFrom || course.studyFrom <= completedDate) {
        course.studyCompletedAt = new Date(completed).toISOString();
        course.studyThrough = course.studyThrough ? (course.studyThrough < completedDate ? course.studyThrough : completedDate) : completedDate;
      }
    }
  }
  warnings.push(...applyReferenceChanges(next, changes, timezone, now));
  const courseById = new Map(next.courses.map(course => [course.id, course]));
  const taskCourse = new Map(next.tasks.map(task => [task.id, task.courseId]));
  next.blocks = next.blocks.filter(block => block.status === 'done' || block.manual === true || block.provenance === 'manual'
    || instant(block.end) <= courseCompletionInstant(courseById.get(block.courseId || taskCourse.get(block.taskId))));
  reconcileReferencePlan(next, changes, timezone, now);
  if (wasDemo || wasEmpty) {
    next.prefs.planStart = localDateKey(now, checkedZone(next.prefs.timezone));
    next.weekStart = startOfWeek(next.prefs.planStart);
  }
  next.demo = false;
  next.referenceRevision = revision;
  next.referenceAppliedAt = new Date(now).toISOString();
  next.historyStart = historyStart;
  next.historyEnd = historyEnd;
  return { state: next, changed: true, warnings: [...new Set(warnings)] };
}

function gradeOnly(task) {
  if (Number.isFinite(instant(task.submittedAt)) || task.submissionStatus === 'missing') return false;
  if (task.submissionStatus === 'complete') return true;
  const score = String(task.scoreText || '');
  const complete = !/\b(?:incomplete|not complete)\b/i.test(score) && /\bcomplete\b/i.test(score);
  return complete || Number(/^\s*(\d+(?:\.\d+)?)\s*(?:\/|\(|%|$)/.exec(score)?.[1]) > 0;
}

function hasEstimate(task) { return typeof task.estimateMinutes === 'number' && Number.isFinite(task.estimateMinutes) && task.estimateMinutes > 0; }
function overlap(block, start, end) { return Math.max(0, Math.min(instant(block.end), end) - Math.max(instant(block.start), start)); }

function taskInPeriod(task, start, end, timezone) {
  const submitted = instant(task.submittedAt);
  if (Number.isFinite(submitted) && submitted >= start && submitted < end) return true;
  const due = dueDate(task, timezone);
  if (due) {
    const dateStart = instant(zonedDateTime(due, '00:00', timezone));
    return dateStart < end && instant(zonedDateTime(addDays(due, 1), '00:00', timezone)) > start;
  }
  return false;
}

function summarize({ tasks, submissions, logged, manual = [], reported = [], reconstructed, start, end, timezone, includeUndated = false }) {
  const rows = submissions.filter(row => instant(row.submittedAt) >= start && instant(row.submittedAt) < end);
  const leads = rows.map(row => row.leadMinutes).filter(Number.isFinite).sort((a, b) => a - b);
  const relevant = tasks.filter(task => taskInPeriod(task, start, end, timezone));
  const undated = includeUndated ? tasks.filter(task => !Number.isFinite(instant(task.submittedAt)) && !dueDate(task, timezone)) : [];
  const datedGradeOnly = relevant.filter(gradeOnly).length, undatedGradeOnly = undated.filter(gradeOnly).length;
  const loggedHere = logged.filter(block => overlap(block, start, end) > 0);
  const manualHere = manual.filter(block => overlap(block, start, end) > 0);
  const modeledHere = reconstructed.filter(block => overlap(block, start, end) > 0);
  const reportedHere = reported.filter(record => record.date >= localDateKey(start, timezone) && record.date <= localDateKey(end - 1, timezone));
  return {
    submissionCount: rows.length, comparableSubmissionCount: leads.length,
    earlyCount: leads.filter(value => value > 0).length,
    lateCount: leads.filter(value => value < 0).length,
    onTimeCount: leads.filter(value => value >= 0).length,
    exactlyOnTimeCount: leads.filter(value => value === 0).length,
    atLeast24hCount: leads.filter(value => value >= 1440).length,
    atLeast48hCount: leads.filter(value => value >= 2880).length,
    medianLeadMinutes: leads.length ? (leads[Math.floor((leads.length - 1) / 2)] + leads[Math.ceil((leads.length - 1) / 2)]) / 2 : null,
    gradeOnlyCompletionCount: datedGradeOnly + undatedGradeOnly,
    datedGradeOnlyCompletionCount: datedGradeOnly, undatedGradeOnlyCompletionCount: undatedGradeOnly,
    gradeOnlyBasis: 'Dated counts use known deadlines. Undated records appear only in the overall summary; no completion times are inferred.',
    unknownEstimateCount: [...relevant, ...undated].filter(task => !hasEstimate(task)).length,
    loggedBlockCount: loggedHere.length, loggedMinutes: loggedHere.reduce((sum, block) => sum + overlap(block, start, end) / MINUTE, 0),
    manualBlockCount: manualHere.length, manualMinutes: manualHere.reduce((sum, block) => sum + overlap(block, start, end) / MINUTE, 0),
    reportedCount: reportedHere.length, reportedMinutes: reportedHere.reduce((sum, record) => sum + record.durationMinutes, 0),
    reconstructedBlockCount: modeledHere.length, reconstructedMinutes: modeledHere.reduce((sum, block) => sum + overlap(block, start, end) / MINUTE, 0),
  };
}

/**
 * A retrospective model, not an activity log. Real submission markers and logged
 * study stay distinct from study reconstructed using today's routine settings.
 * Neither the saved workspace nor its grades and study blocks are modified.
 */
export function buildHistory(state, { startDate = '2026-10-01', endDate, nowISO = new Date().toISOString() } = {}) {
  if (!state || !Array.isArray(state.tasks) || state.tasks.length > 5000 || !Array.isArray(state.courses)
    || state.courses.length > 100 || !Array.isArray(state.blocks) || state.blocks.length > 20000) throw new Error('The current workspace is too large or invalid for history.');
  const now = checkedNow(nowISO), timezone = checkedZone(state.prefs?.timezone);
  const today = localDateKey(now, timezone);
  const first = dateKey(startDate, 'History start');
  let last = dateKey(endDate || today, 'History end');
  const warnings = new Set(['Reconstructed study blocks model the current routine and targets. They do not record when you actually studied.']);
  const requestedBuffer = state.prefs?.finishEarlyHours;
  const bufferHours = typeof requestedBuffer === 'number' && Number.isFinite(requestedBuffer) && requestedBuffer >= 0 ? requestedBuffer : 24;
  if (requestedBuffer != null && requestedBuffer !== '' && bufferHours !== requestedBuffer) warnings.add('The early-finish buffer was invalid; 24 hours was used for the reconstruction.');
  if (last > today) { last = today; warnings.add('History was stopped at the current time; no future study was reconstructed.'); }
  const days = Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY) + 1;
  if (days > 366) throw new RangeError('Choose a history window of at most 366 days.');
  const start = instant(zonedDateTime(first, '00:00', timezone));
  const requestedEnd = instant(zonedDateTime(addDays(last, 1), '00:00', timezone));
  const end = Math.min(now, requestedEnd);
  const markerEnd = end === now ? end + 1 : end;
  const tasks = state.tasks.filter(task => task && typeof task.id === 'string');
  const taskMap = new Map(tasks.map(task => [task.id, task]));
  const courses = new Map(state.courses.map(course => [course.id, course]));
  const reportedRecords = (Array.isArray(state.studyRecords) ? state.studyRecords : []).filter(record => record
    && courses.has(record.courseId) && optionalDate(record.date) && record.date >= first && record.date <= last && record.date <= today
    && typeof record.durationMinutes === 'number' && Number.isFinite(record.durationMinutes) && record.durationMinutes > 0 && record.durationMinutes <= 1440)
    .map(record => ({ ...clone(record), status: 'done', provenance: 'reported' }))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
  const submissions = tasks.flatMap(task => {
    const submitted = instant(task.submittedAt);
    if (!Number.isFinite(submitted) || submitted < start || submitted >= markerEnd || submitted > now) return [];
    const due = instant(task.dueAt), leadMinutes = Number.isFinite(due) ? (due - submitted) / MINUTE : null;
    return [{ id: `submission:${encodeURIComponent(task.id)}:${submitted}`, taskId: task.id, courseId: task.courseId,
      title: task.title || 'Submitted assignment', submittedAt: new Date(submitted).toISOString(),
      dueAt: Number.isFinite(due) ? new Date(due).toISOString() : null, leadMinutes,
      late: leadMinutes === null ? task.submissionLate === true : leadMinutes < 0 }];
  }).sort((a, b) => instant(a.submittedAt) - instant(b.submittedAt) || a.id.localeCompare(b.id));
  const allLogged = state.blocks.filter(block => block && block.status === 'done' && block.provenance !== 'reconstructed'
    && block.reconstructed !== true && Number.isFinite(instant(block.start)) && Number.isFinite(instant(block.end))
    && instant(block.end) > instant(block.start) && instant(block.end) <= now).map(block => {
    const task = taskMap.get(block.taskId), courseId = block.courseId || task?.courseId;
    return { ...clone(block), courseId, title: block.title || task?.title || 'Logged study', weekStart: startOfWeek(localDateKey(block.start, timezone)),
      provenance: 'logged', reconstructed: false };
  });
  const logged = end > start ? allLogged.filter(block => overlap(block, start, end) > 0).map(block => ({ ...block,
    start: new Date(Math.max(start, instant(block.start))).toISOString(), end: new Date(Math.min(end, instant(block.end))).toISOString() })) : [];
  const allManual = state.blocks.filter(block => block && block.status === 'planned' && (block.manual === true || block.provenance === 'manual')
    && Number.isFinite(instant(block.start)) && Number.isFinite(instant(block.end))
    && instant(block.end) > instant(block.start) && instant(block.start) < end).map(block => {
    const task = taskMap.get(block.taskId), courseId = block.courseId || task?.courseId;
    return { ...clone(block), courseId, title: block.title || task?.title || 'Manual study',
      end: new Date(Math.min(end, instant(block.end))).toISOString(), weekStart: startOfWeek(localDateKey(block.start, timezone)),
      manual: true, pinned: true, provenance: 'manual', reconstructed: false };
  });
  const manual = end > start ? allManual.filter(block => overlap(block, start, end) > 0).map(block => ({ ...block,
    start: new Date(Math.max(start, instant(block.start))).toISOString(), end: new Date(Math.min(end, instant(block.end))).toISOString() })) : [];
  const reserved = [...allLogged, ...allManual];
  const displayedReserved = [...logged, ...manual].sort((a, b) => instant(a.start) - instant(b.start) || a.id.localeCompare(b.id)).slice(0, MAX_BLOCKS);
  const reconstructed = [], weeks = [], modeledByTask = new Map();
  const reservedByTask = new Map();
  for (const block of reserved) if (block.taskId != null) reservedByTask.set(block.taskId,
    (reservedByTask.get(block.taskId) || 0) + (instant(block.end) - instant(block.start)) / MINUTE);
  let truncated = logged.length + manual.length > MAX_BLOCKS;
  if (end <= start) warnings.add('There is no elapsed time in the selected history window.');
  for (let weekStart = startOfWeek(first); end > start && weekStart <= last; weekStart = addDays(weekStart, 7)) {
    const weekEnd = addDays(weekStart, 7);
    const from = Math.max(start, instant(zonedDateTime(weekStart, '00:00', timezone)));
    const through = Math.min(end, instant(zonedDateTime(weekEnd, '00:00', timezone)));
    if (through <= from) continue;
    const firstDate = localDateKey(from, timezone), lastDate = localDateKey(through - 1, timezone);
    const horizonDays = Math.round((Date.parse(`${lastDate}T00:00:00Z`) - Date.parse(`${firstDate}T00:00:00Z`)) / DAY) + 1;
    let plan = { unscheduled: [], weeklyUnscheduled: [], warnings: [] };
    if (reconstructed.length + displayedReserved.length < MAX_BLOCKS) {
      const calendarStart = instant(zonedDateTime(weekStart, '00:00', timezone));
      const calendarEnd = instant(zonedDateTime(weekEnd, '00:00', timezone));
      const weekReserved = reserved.filter(block => overlap(block, calendarStart, calendarEnd) > 0);
      const weekReservedByTask = new Map();
      for (const block of weekReserved) if (block.taskId != null) weekReservedByTask.set(block.taskId,
        (weekReservedByTask.get(block.taskId) || 0) + (instant(block.end) - instant(block.start)) / MINUTE);
      const historicalTasks = tasks.flatMap(task => {
        const submitted = instant(task.submittedAt), due = instant(task.dueAt);
        if (Number.isFinite(submitted) && submitted <= from) return [];
        // The buffer belongs to the official deadline, not to the observed
        // submission time. Applying it to both would invent an earlier limit.
        const cutoff = Math.min(Number.isFinite(submitted) ? submitted : Infinity, courseCompletionInstant(courses.get(task.courseId)),
          Number.isFinite(due) ? due - bufferHours * 60 * MINUTE : Infinity);
        if (cutoff <= from) return [];
        const courseFrom = optionalDate(courses.get(task.courseId)?.studyFrom);
        const release = instant(task.availableAt), courseRelease = courseFrom ? instant(zonedDateTime(courseFrom, '00:00', timezone)) : -Infinity;
        const reservedElsewhere = (reservedByTask.get(task.id) || 0) - (weekReservedByTask.get(task.id) || 0);
        const estimate = hasEstimate(task) ? Math.max(0, task.estimateMinutes - (modeledByTask.get(task.id) || 0) - reservedElsewhere) : task.estimateMinutes;
        return [{ ...task, completed: hasEstimate(task) && estimate === 0, estimateMinutes: estimate,
          dueAt: Number.isFinite(cutoff) ? new Date(cutoff).toISOString() : task.dueAt,
          availableAt: Number.isFinite(release) || Number.isFinite(courseRelease)
            ? new Date(Math.max(Number.isFinite(release) ? release : -Infinity, courseRelease)).toISOString() : task.availableAt }];
      });
      const dayEnd = instant(zonedDateTime(addDays(lastDate, 1), '00:00', timezone));
      const boundary = through < dayEnd ? [{ id: 'history-stop', title: 'After the history window', start: new Date(through).toISOString(), end: new Date(dayEnd).toISOString() }] : [];
      const historicalInput = { ...state, tasks: historicalTasks, blocks: weekReserved,
        events: [...(state.events || []), ...boundary], nowISO: new Date(from).toISOString(),
        studyRecordsThrough: lastDate,
        prefs: { ...state.prefs, planStart: firstDate, horizonDays, finishEarlyHours: 0 } };
      // Build the complete model first so a deleted occurrence cannot move the
      // remaining model or be recreated as more assignment work in a later week.
      plan = buildStudyPlan({ ...historicalInput, calendarHiddenIds: [] });
      for (const warning of plan.warnings) warnings.add(warning);
      const weekModeled = [];
      for (const block of plan.blocks) {
        if (block.status === 'done' || block.manual === true || block.provenance === 'manual') continue;
        if (instant(block.start) < from || instant(block.end) > through) continue;
        const task = taskMap.get(block.taskId), courseId = block.courseId || task?.courseId;
        if (!courseId || !courses.has(courseId)) continue;
        if (instant(block.end) > courseCompletionInstant(courses.get(courseId))) continue;
        if (task && Number.isFinite(instant(task.submittedAt)) && instant(block.end) > instant(task.submittedAt)) continue;
        const modeled = { ...block, id: `history:${encodeURIComponent(block.id)}`, kind: 'course-study', courseId,
          title: block.title || task?.title || `${courses.get(courseId)?.name || 'Course'} study and review`,
          taskId: block.taskId ?? null, status: 'planned', pinned: false, weekStart,
          provenance: 'reconstructed', reconstructed: true };
        weekModeled.push(modeled);
        if (task) modeledByTask.set(task.id, (modeledByTask.get(task.id) || 0) + (instant(modeled.end) - instant(modeled.start)) / MINUTE);
      }
      plan = filterHiddenStudy({ ...plan, blocks: [...weekReserved, ...weekModeled] }, historicalInput);
      const visibleModeled = plan.blocks.filter(block => block.provenance === 'reconstructed');
      const capacity = MAX_BLOCKS - displayedReserved.length - reconstructed.length;
      if (visibleModeled.length > capacity) truncated = true;
      reconstructed.push(...visibleModeled.slice(0, capacity));
    } else truncated = true;
    const weekBlocks = [...displayedReserved.filter(block => overlap(block, from, through) > 0), ...reconstructed.filter(block => block.weekStart === weekStart)]
      .sort((a, b) => instant(a.start) - instant(b.start) || a.id.localeCompare(b.id));
    const summaryEnd = through === now ? through + 1 : through;
    const weekSubmissions = submissions.filter(row => instant(row.submittedAt) >= from && instant(row.submittedAt) < summaryEnd);
    const weekReports = reportedRecords.filter(record => record.date >= firstDate && record.date <= lastDate);
    weeks.push({ weekStart, startDate: firstDate, endDate: lastDate, start: new Date(from).toISOString(), end: new Date(through).toISOString(),
      blocks: weekBlocks, submissions: weekSubmissions, reportedRecords: weekReports, unscheduled: plan.unscheduled,
      weeklyUnscheduled: plan.weeklyUnscheduled, warnings: plan.warnings,
      summary: summarize({ tasks, submissions, logged, manual, reported: reportedRecords, reconstructed, start: from, end: summaryEnd, timezone }) });
  }
  if (truncated) warnings.add('The historical calendar is limited to 4,000 study blocks. Some modeled, manual, or logged blocks are not displayed; submission statistics still use the actual records.');
  const blocks = [...displayedReserved, ...reconstructed].sort((a, b) => instant(a.start) - instant(b.start) || a.id.localeCompare(b.id));
  const summary = summarize({ tasks, submissions, logged, manual, reported: reportedRecords, reconstructed, start, end: markerEnd, timezone, includeUndated: true });
  return { blocks, submissions, reportedRecords, weeks, warnings: [...warnings],
    summary: { ...summary, startDate: first, endDate: last, reconstructionTruncated: truncated } };
}
