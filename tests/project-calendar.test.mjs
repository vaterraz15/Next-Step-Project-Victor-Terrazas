import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT_CALENDAR_ID, projectCalendarReference } from '../dist/lib/project-calendar.mjs';
import { initializeProjectCalendar, isUnmodifiedSample } from '../dist/lib/project-workspace.mjs';
import { createDemoState, createEmptyState, validateBackup } from '../dist/lib/state.mjs';
import { validateGradeImport } from '../dist/lib/grade-imports.mjs';
import { buildHistory } from '../dist/lib/history.mjs';
import { expandRoutines } from '../dist/lib/routines.mjs';
import { weeklyTargetFor } from '../dist/lib/course-workload.mjs';
import { localDateKey, minutesBetween, zonedDateTime } from '../dist/lib/dates.mjs';

const TZ = 'America/Phoenix';
const NOW = '2026-12-03T19:00:00.000Z';
const at = (date, time) => zonedDateTime(date, time, TZ);
const ids = () => { let n = 0; return prefix => `${prefix}-${++n}`; };
const sample = () => createDemoState({ planStart: '2026-12-07' });
const seed = () => initializeProjectCalendar(sample(), { nowISO: NOW, idFactory: ids() }).state;
const course = (state, name) => state.courses.find(row => row.name === name);

// These expectations describe the deliberately public project calendar. Tests
// use no local owner files, credentials, scores, or provider identifiers.
test('public semester records retain calendar and completion facts without private metadata', () => {
  const rows = projectCalendarReference.data.assignments;
  assert.equal(rows.length, 74);
  assert.deepEqual(Object.fromEntries(['GCU 102', 'OGL 345', 'UNI 220'].map(name =>
    [name, rows.filter(row => row.course === name).length])), {
    'GCU 102': 14, 'OGL 345': 19, 'UNI 220': 41,
  });
  assert.equal(rows.filter(row => row.completed).length, 68);
  assert.equal(rows.filter(row => row.submittedAt).length, 57);
  assert.equal(rows.filter(row => row.completed && !row.submittedAt).length, 11);
  assert.equal(rows.filter(row => row.submissionStatus === 'missing').length, 1);
  assert.equal(rows.filter(row => row.submissionStatus === 'unconfirmed').length, 5);

  const allowed = new Set(['title', 'course', 'module', 'category', 'dueAt', 'dueDate',
    'submittedAt', 'completed', 'submissionStatus', 'submissionLate', 'year']);
  for (const row of rows) {
    assert.ok(Object.keys(row).every(key => allowed.has(key)), 'Only public assignment fields belong in the fixture');
    if (row.completed && !row.submittedAt) assert.equal(row.submissionStatus, 'complete');
  }
  const serialized = JSON.stringify(projectCalendarReference);
  assert.doesNotMatch(serialized, /"(?:scoreText|sourceUrl|sourceKey|gradeKey|sourceCourseCode|email|accessToken)"\s*:/);
  assert.doesNotMatch(serialized, /https?:\/\/|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);

  const checked = validateGradeImport(projectCalendarReference.data).assignments;
  assert.equal(checked.length, rows.length);
  const facts = ['title', 'course', 'module', 'category', 'dueAt', 'dueDate',
    'submittedAt', 'completed', 'submissionStatus', 'submissionLate'];
  for (let i = 0; i < rows.length; i++) {
    for (const key of facts) assert.equal(checked[i][key], rows[i][key], `Row ${i}: ${key} must retain its evidence`);
    assert.equal(checked[i].scoreText, '');
  }
});

test('fresh and saved untouched samples initialize the same original semester calendar', () => {
  for (const state of [sample(), validateBackup(sample())]) {
    const before = structuredClone(state);
    assert.equal(isUnmodifiedSample(state), true);
    const result = initializeProjectCalendar(state, { nowISO: NOW, idFactory: ids() });
    assert.equal(result.changed, true);
    assert.deepEqual(state, before, 'Initialization must not mutate the input');
    assert.equal(result.state.demo, false);
    assert.equal(result.state.projectCalendarId, PROJECT_CALENDAR_ID);
    assert.equal(result.state.referenceRevision, projectCalendarReference.revision);
    assert.equal(result.state.historyStart, '2026-10-01');
    assert.deepEqual(result.state.courses.map(row => row.name).sort(), ['GCU 102', 'OGL 345', 'UNI 220']);
    assert.equal(result.state.tasks.length, 74);
    assert.equal(result.state.tasks.filter(row => row.completed).length, 68);
    assert.ok(result.state.tasks.every(row => !row.id.startsWith('demo-')));
    assert.deepEqual(result.state.prefs.availability, {
      0: [{ start: '08:00', end: '15:00' }],
      1: [{ start: '18:30', end: '22:00' }],
      2: [{ start: '18:30', end: '22:00' }],
      3: [{ start: '21:30', end: '22:00' }],
      4: [{ start: '18:30', end: '22:00' }],
      5: [{ start: '18:30', end: '22:00' }],
      6: [{ start: '08:00', end: '15:00' }],
    });
    assert.deepEqual(result.state.prefs.dailyMaxByDay, { 0: 420, 1: 210, 2: 210, 3: 30, 4: 210, 5: 210, 6: 420 });
  }
});

test('automatic initialization preserves custom workspaces and meaningful sample edits', () => {
  const custom = createEmptyState();
  custom.courses = [{ id: 'own-course', name: 'My course' }];
  const states = [createEmptyState(), custom];
  const edits = [
    state => { state.tasks[0].title = 'My own assignment'; },
    state => { state.tasks[0].completed = true; },
    state => { state.prefs.breakMinutes = 10; },
    state => { state.prefs.autoPlan = false; },
    state => { state.calendarHiddenIds = ['an-occurrence-I-deleted']; },
    state => { state.events[0].title = 'My changed commitment'; },
    state => { state.projectCalendarOptOut = true; },
  ];
  for (const edit of edits) { const state = sample(); edit(state); states.push(state); }
  for (const state of states) {
    const before = structuredClone(state);
    assert.equal(isUnmodifiedSample(state), false);
    const result = initializeProjectCalendar(state, { nowISO: NOW, idFactory: ids() });
    assert.equal(result.changed, false);
    assert.equal(result.state, state);
    assert.deepEqual(state, before);
  }
});

test('backup markers preserve local edits and an explicit opt-out across reloads', () => {
  const state = seed();
  state.tasks[0].completed = false;
  state.tasks[0].estimateMinutes = 45;
  state.tasks[0].title = 'My edited assignment';
  state.courses[0].weeklyTargetMinutes = 0;
  state.routines[0].start = '07:30';
  state.calendarHiddenIds = [state.blocks[0].id];
  const restored = validateBackup(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.projectCalendarId, PROJECT_CALENDAR_ID);
  assert.equal(restored.referenceRevision, projectCalendarReference.revision);
  const before = structuredClone(restored);
  const result = initializeProjectCalendar(restored, { nowISO: at('2026-12-04', '12:00') });
  assert.equal(result.changed, false);
  assert.equal(result.state, restored);
  assert.deepEqual(result.state, before);
  assert.equal(result.state.tasks[0].completed, false);

  const optedOut = validateBackup({ ...sample(), projectCalendarOptOut: true });
  assert.equal(optedOut.projectCalendarOptOut, true);
  assert.equal(initializeProjectCalendar(optedOut, { nowISO: NOW }).changed, false);
  const explicit = initializeProjectCalendar(optedOut, { force: true, nowISO: NOW, idFactory: ids() });
  assert.equal(explicit.changed, true);
  assert.equal(explicit.state.projectCalendarId, PROJECT_CALENDAR_ID);
  assert.equal(explicit.state.projectCalendarOptOut, undefined);
});

test('history covers October 1 through the current date and distinguishes modeled study from evidence', () => {
  const state = seed();
  const before = structuredClone(state);
  const report = buildHistory(state, { startDate: state.historyStart, nowISO: NOW });
  assert.equal(report.summary.startDate, '2026-10-01');
  assert.equal(report.summary.endDate, '2026-12-03');
  assert.equal(report.weeks.length, 10);
  assert.equal(report.summary.submissionCount, 47);
  assert.equal(report.summary.loggedBlockCount, 2);
  assert.equal(report.summary.loggedMinutes, 630);
  assert.ok(report.summary.reconstructedMinutes > 0);
  for (const block of report.blocks) {
    assert.ok(Date.parse(block.start) >= Date.parse(at('2026-10-01', '00:00')));
    assert.ok(Date.parse(block.end) <= Date.parse(NOW));
    if (block.provenance === 'reconstructed') {
      assert.equal(block.reconstructed, true);
      assert.equal(block.status, 'planned');
    }
  }
  const timestamps = new Set(projectCalendarReference.data.assignments.map(row => row.submittedAt).filter(Boolean));
  assert.ok(report.submissions.every(row => timestamps.has(row.submittedAt)));
  assert.deepEqual(state, before, 'History must not turn its modeled blocks into saved completion');

  const nextDay = buildHistory(state, { startDate: state.historyStart, endDate: '2026-12-10', nowISO: at('2026-12-04', '12:00') });
  assert.equal(nextDay.summary.endDate, '2026-12-04', 'The range must advance beyond the fixture snapshot and stop at today');
});

test('finished courses stop at their actual last submission rather than later deadlines', () => {
  const state = seed();
  const report = buildHistory(state, { startDate: state.historyStart, nowISO: NOW });
  for (const [name, date, completedAt] of [
    ['GCU 102', '2026-11-29', '2026-11-30T03:13:00.000Z'],
    ['OGL 345', '2026-11-24', '2026-11-25T06:26:00.000Z'],
  ]) {
    const row = course(state, name);
    assert.equal(row.studyThrough, date);
    assert.equal(row.studyCompletedAt, completedAt);
    const blocks = report.blocks.filter(block => block.courseId === row.id);
    assert.ok(blocks.length > 0);
    assert.ok(blocks.every(block => Date.parse(block.end) <= Date.parse(completedAt)));
    assert.ok(blocks.every(block => localDateKey(block.start, TZ) <= date));
  }
});

test('UNI targets and the two confirmed study sessions do not manufacture assignment completion', () => {
  const state = seed();
  const uni = course(state, 'UNI 220');
  assert.equal(weeklyTargetFor(uni, '2026-11-09'), 240);
  for (const week of ['2026-11-16', '2026-11-23', '2026-11-30']) assert.equal(weeklyTargetFor(uni, week), 480);
  assert.equal(uni.finishBy, at('2026-12-03', '00:00'));
  assert.equal(uni.studyCompletedAt, undefined, 'A finish goal is not proof of completion');
  const sessions = state.blocks.filter(block => block.courseId === uni.id);
  assert.deepEqual(sessions.map(block => [block.start, block.end, minutesBetween(block.start, block.end)]), [
    [at('2026-12-01', '18:30'), at('2026-12-02', '00:00'), 330],
    [at('2026-12-02', '17:30'), at('2026-12-02', '22:30'), 300],
  ]);
  assert.ok(sessions.every(block => block.status === 'done' && block.provenance === 'logged'));
  const unfinished = state.tasks.filter(task => task.courseId === uni.id && !task.completed);
  assert.equal(unfinished.length, 6);
  assert.ok(unfinished.every(task => task.submittedAt == null));
  assert.equal(unfinished.filter(task => task.submissionStatus === 'missing').length, 1);
  assert.equal(state.tasks.filter(task => task.completed && !task.submittedAt).length, 11);
});

test('December 2 cancels travel and class only for that occurrence and keeps the replacement workday', () => {
  const state = seed();
  const excluded = ['work-wednesday', 'campus-travel', 'in-person-class', 'travel-home', 'family-wednesday'];
  for (const id of excluded) assert.ok(state.routines.find(row => row.id === id).excludedDates.includes('2026-12-02'));
  const day = expandRoutines(state.routines, { startDate: '2026-12-02', days: 1, timezone: TZ });
  assert.ok(day.every(row => !excluded.includes(row.routineId)));
  const prior = expandRoutines(state.routines, { startDate: '2026-11-25', days: 1, timezone: TZ });
  for (const id of excluded) assert.ok(prior.some(row => row.routineId === id));
  const replacement = state.events.filter(row => row.calendarKind === 'work' && localDateKey(row.start, TZ) === '2026-12-02');
  assert.equal(replacement.length, 1);
  assert.equal(replacement[0].start, at('2026-12-02', '08:00'));
  assert.equal(replacement[0].end, at('2026-12-02', '17:30'));
  const restored = validateBackup(state);
  assert.deepEqual(restored.routines, state.routines);
  assert.deepEqual(restored.events, state.events);
});
