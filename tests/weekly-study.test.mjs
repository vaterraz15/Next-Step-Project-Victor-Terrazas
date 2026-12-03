import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStudyPlan } from '../dist/lib/weekly-study.mjs';
import { buildPlan, intervalsOverlap } from '../dist/lib/planner.mjs';
import { localDateKey, minutesBetween, zonedDateTime } from '../dist/lib/dates.mjs';
import { expandRoutines } from '../dist/lib/routines.mjs';
import { sanitizeCourseWorkload, weeklyTargetFor } from '../dist/lib/course-workload.mjs';

const TZ = 'America/Phoenix';
const at = (date, time) => zonedDateTime(date, time, TZ);
const everyDay = (start = '08:00', end = '20:00') => Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start, end }]]));
const prefs = { timezone: TZ, planStart: '2026-11-30', horizonDays: 7, sessionMinutes: 60,
  minBlockMinutes: 15, breakMinutes: 0, dailyMaxMinutes: 300, finishEarlyHours: 24, availability: everyDay() };
const input = extra => ({ tasks: [], courses: [], events: [], routines: [], blocks: [], prefs: { ...prefs }, nowISO: at('2026-11-30', '07:00'), ...extra });
const task = (id, extra = {}) => ({ id, title: `Assignment ${id}`, courseId: 'a', module: '', estimateMinutes: 60,
  dueAt: at('2026-12-07', '23:59'), availableAt: null, completed: false, ...extra });
const course = (id, weeklyTargetMinutes) => ({ id, name: `Course ${id.toUpperCase()}`, weeklyTargetMinutes });
const total = blocks => blocks.reduce((sum, block) => sum + minutesBetween(block.start, block.end), 0);
const weeklyBlocks = result => result.blocks.filter(block => block.kind === 'course-study');
function conflictFree(blocks, busy = []) {
  for (let i = 0; i < blocks.length; i++) {
    for (const other of blocks.slice(i + 1)) assert.equal(intervalsOverlap(blocks[i].start, blocks[i].end, other.start, other.end), false);
    for (const event of busy) if (!event.transparent) assert.equal(intervalsOverlap(blocks[i].start, blocks[i].end, event.start, event.end), false);
  }
}

test('omitted, zero and null weekly targets preserve assignment-only behavior', () => {
  const value = input({ tasks: [task('essay')], courses: [course('a', 0), course('b', null), { id: 'c', name: 'Course C' }] });
  assert.deepEqual(buildStudyPlan(value), { ...buildPlan(value), weeklyUnscheduled: [] });
  const original = structuredClone(value);
  buildStudyPlan(value);
  assert.deepEqual(value, original);
});

test('assignment hours count toward a twenty-hour target instead of being added on top', () => {
  const value = input({ tasks: [task('project', { estimateMinutes: 600 })], courses: [course('a', 1200)] });
  const original = structuredClone(value);
  const result = buildStudyPlan(value);
  assert.deepEqual(value, original);
  assert.equal(total(result.blocks.filter(block => block.taskId === 'project')), 600);
  assert.equal(total(weeklyBlocks(result)), 600);
  assert.equal(total(result.blocks), 1200);
  assert.deepEqual(result.weeklyUnscheduled, []);
  assert.deepEqual(result.unscheduled, []);
  assert.equal(result.stats.scheduledMinutes, 1200);
  assert.equal(result.stats.taskCount, 2);
  assert.ok(weeklyBlocks(result).every(block => block.taskId === null && block.courseId === 'a' && block.weekStart === '2026-11-30'));
  assert.deepEqual(result, buildStudyPlan(value));
  conflictFree(result.blocks);
});

test('actual deadline, release and early-finish constraints are planned before weekly goals', () => {
  const value = input({ tasks: [task('due-soon', { estimateMinutes: 120, availableAt: at('2026-11-30', '10:00'), dueAt: at('2026-11-30', '13:00') }), task('needs-details', { estimateMinutes: null, dueAt: null })],
    courses: [course('a', 300)], prefs: { ...prefs, horizonDays: 1, finishEarlyHours: 1, availability: { 1: [{ start: '09:00', end: '12:00' }] } } });
  const base = buildPlan(value);
  const result = buildStudyPlan(value);
  assert.deepEqual(result.unscheduled, base.unscheduled);
  for (const block of base.blocks) assert.deepEqual(result.blocks.find(item => item.id === block.id), block);
  assert.equal(total(result.blocks.filter(block => block.taskId === 'due-soon')), 120);
  assert.equal(total(weeklyBlocks(result)), 60);
  assert.equal(result.weeklyUnscheduled[0].minutes, 120);
  assert.ok(result.blocks.filter(block => block.taskId === 'due-soon').every(block =>
    Date.parse(block.start) >= Date.parse(at('2026-11-30', '10:00')) && Date.parse(block.end) <= Date.parse(at('2026-11-30', '12:00'))));
  assert.ok(result.blocks.every(block => !block.pinned), 'temporary pinning must not escape into saved plans');
  conflictFree(result.blocks);
});

test('retained done and pinned study count by actual dates and only new minutes enter stats', () => {
  const saved = [
    { id: 'assignment-done', taskId: 'essay', start: at('2026-11-30', '09:00'), end: at('2026-11-30', '10:00'), status: 'done', pinned: false },
    { id: 'course-done', taskId: null, kind: 'course-study', courseId: 'a', title: 'Study', weekStart: '2026-11-23', start: at('2026-12-01', '09:00'), end: at('2026-12-01', '09:30'), status: 'done', pinned: false },
    { id: 'course-pin', taskId: null, kind: 'course-study', courseId: 'a', title: 'Study', weekStart: '2026-11-30', start: at('2026-12-03', '10:00'), end: at('2026-12-03', '11:00'), status: 'planned', pinned: true },
    { id: 'replace-this', taskId: null, kind: 'course-study', courseId: 'a', title: 'Study', weekStart: '2026-11-30', start: at('2026-12-04', '09:00'), end: at('2026-12-04', '10:00'), status: 'planned', pinned: false },
  ];
  const value = input({ tasks: [task('essay', { estimateMinutes: 120 })], courses: [course('a', 240)], blocks: saved,
    nowISO: at('2026-12-02', '07:00'), prefs: { ...prefs, horizonDays: 5 } });
  const result = buildStudyPlan(value);
  for (const block of saved.slice(0, 3)) assert.deepEqual(result.blocks.find(item => item.id === block.id), block);
  assert.equal(result.blocks.some(block => block.id === 'replace-this'), false);
  assert.equal(total(result.blocks), 240);
  assert.equal(result.stats.scheduledMinutes, 90);
  assert.equal(result.stats.blockCount, 2);
  assert.equal(result.stats.taskCount, 2);
  assert.deepEqual(result.weeklyUnscheduled, []);
  conflictFree(result.blocks);
});

test('scarce residual time is shared across courses before returning for another round', () => {
  const value = input({ courses: [course('a', 600), course('b', 600), course('c', 120)],
    prefs: { ...prefs, horizonDays: 1, availability: { 1: [{ start: '09:00', end: '12:00' }] } } });
  const result = buildStudyPlan(value);
  assert.deepEqual(result.blocks.map(block => block.courseId), ['a', 'b', 'c']);
  assert.deepEqual(result.weeklyUnscheduled.map(item => [item.courseId, item.minutes]), [['a', 540], ['b', 540], ['c', 60]]);
  assert.equal(total(result.blocks), 180);
  assert.equal(result.stats.taskCount, 3);
  conflictFree(result.blocks);
});

test('weekend time is used while routines, busy time, cutoff windows and daily caps remain protected', () => {
  const routines = [
    { id: 'work', title: 'Work', kind: 'work', days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00', enabled: true },
    { id: 'family', title: 'Family time', kind: 'personal', days: [1, 2, 4, 5], start: '18:00', end: '18:30', enabled: true },
    { id: 'class', title: 'Class and travel', kind: 'class', days: [3], start: '18:00', end: '21:30', enabled: true },
  ];
  const events = [{ id: 'appointment', title: 'Appointment', start: at('2026-12-05', '10:00'), end: at('2026-12-05', '11:00') }];
  const windows = { 0: [{ start: '08:00', end: '15:00' }], 6: [{ start: '08:00', end: '15:00' }],
    1: [{ start: '18:30', end: '22:00' }], 2: [{ start: '18:30', end: '22:00' }],
    3: [{ start: '21:30', end: '22:00' }], 4: [{ start: '18:30', end: '22:00' }], 5: [{ start: '18:30', end: '22:00' }] };
  const result = buildStudyPlan(input({ courses: [course('a', 1200), course('b', 1200), course('c', 240)], routines, events,
    prefs: { ...prefs, availability: windows, breakMinutes: 15, dailyMaxMinutes: 210, dailyMaxByDay: { 0: 420, 3: 30, 6: 420 } } }));
  assert.ok(result.blocks.some(block => ['2026-12-05', '2026-12-06'].includes(localDateKey(block.start, TZ))));
  assert.ok(total(result.blocks) < 1440, 'busy time and breaks make the raw 44-hour goal impossible');
  assert.equal(total(result.blocks) + result.weeklyUnscheduled.reduce((sum, row) => sum + row.minutes, 0), 2640);
  assert.ok(['a', 'b', 'c'].every(id => result.blocks.some(block => block.courseId === id)));
  const daily = new Map();
  for (const block of result.blocks) {
    const date = localDateKey(block.start, TZ), day = new Date(`${date}T12:00:00Z`).getUTCDay();
    daily.set(day, (daily.get(day) || 0) + minutesBetween(block.start, block.end));
    assert.ok(Date.parse(block.start) >= Date.parse(at(date, windows[day][0].start)));
    assert.ok(Date.parse(block.end) <= Date.parse(at(date, windows[day][0].end)));
  }
  for (const [day, minutes] of daily) assert.ok(minutes <= ({ 0: 420, 3: 30, 6: 420 }[day] ?? 210));
  conflictFree(result.blocks, [...events, ...expandRoutines(routines, { startDate: '2026-11-30', days: 7, timezone: TZ })]);
  for (let i = 1; i < result.blocks.length; i++) assert.ok(minutesBetween(result.blocks[i - 1].end, result.blocks[i].start) >= 15);
});

test('rolling partial weeks retain full targets and split cross-week coverage at local Monday midnight', () => {
  const pin = { id: 'cross-week', taskId: null, kind: 'course-study', courseId: 'a', title: 'Study', weekStart: '2026-11-23',
    start: at('2026-12-06', '23:30'), end: at('2026-12-07', '00:30'), status: 'planned', pinned: true };
  const result = buildStudyPlan(input({ courses: [course('a', 180)], blocks: [pin], nowISO: at('2026-12-06', '08:00'),
    prefs: { ...prefs, planStart: '2026-01-01', horizonDays: 2, availability: everyDay('09:00', '11:00') } }));
  assert.deepEqual(result.blocks.find(block => block.id === pin.id), pin);
  assert.deepEqual(result.weeklyUnscheduled.map(row => [row.weekStart, row.minutes]), [['2026-11-30', 30], ['2026-12-07', 30]]);
  assert.ok(result.weeklyUnscheduled.every(row => /only part of the week/.test(row.reason)));
  assert.equal(result.stats.scheduledMinutes, 240);
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(at('2026-12-06', '08:00'))));
  conflictFree(result.blocks);
});

test('a short window can split a virtual session and a small final tail is not silently lost', () => {
  const windows = { 1: [{ start: '09:00', end: '09:45' }], 2: [{ start: '09:00', end: '09:45' }] };
  const partial = buildStudyPlan(input({ courses: [course('a', 120)], prefs: { ...prefs, horizonDays: 2, availability: windows } }));
  assert.equal(total(partial.blocks), 90);
  assert.equal(partial.weeklyUnscheduled[0].minutes, 30);
  const exact = buildStudyPlan(input({ courses: [course('a', 62)], prefs: { ...prefs, horizonDays: 2, availability: windows } }));
  assert.equal(total(exact.blocks), 62);
  assert.deepEqual(exact.weeklyUnscheduled, []);
  assert.ok(exact.blocks.every(block => minutesBetween(block.start, block.end) >= 5));
  const tiny = buildStudyPlan(input({ courses: [course('a', 3)] }));
  assert.equal(tiny.blocks.length, 0);
  assert.equal(tiny.weeklyUnscheduled[0].minutes, 3);
  assert.match(tiny.weeklyUnscheduled[0].reason, /five minutes/);
});

test('real task IDs cannot collide with internal weekly identities', () => {
  const id = 'weekly-study:2026-11-30:000000:000:a';
  const result = buildStudyPlan(input({ tasks: [task(id)], courses: [course('a', 120)] }));
  assert.equal(total(result.blocks.filter(block => block.taskId === id)), 60);
  assert.equal(total(weeklyBlocks(result)), 60);
  assert.equal(new Set(result.blocks.map(block => block.id)).size, result.blocks.length);
});

test('very large target sets are bounded and every unplaced minute remains visible', () => {
  const courses = Array.from({ length: 100 }, (_, index) => course(`course-${index}`, 10080));
  const result = buildStudyPlan(input({ courses, prefs: { ...prefs, horizonDays: 7, availability: {} } }));
  assert.equal(result.blocks.length, 0);
  assert.equal(result.weeklyUnscheduled.length, 100);
  assert.ok(result.weeklyUnscheduled.every(row => row.minutes === 10080));
  assert.ok(result.warnings.some(warning => /5,000 planning entries/.test(warning)));
});

test('course study dates clamp weekly releases and cutoffs without prorating a partial-week goal', () => {
  const result = buildStudyPlan(input({ courses: [{ ...course('a', 600), studyFrom: '2026-12-02', studyThrough: '2026-12-04' }],
    prefs: { ...prefs, horizonDays: 14, availability: everyDay('09:00', '10:00') } }));
  assert.equal(total(result.blocks), 180);
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(at('2026-12-02', '00:00')) && Date.parse(block.end) <= Date.parse(at('2026-12-05', '00:00'))));
  assert.deepEqual(result.weeklyUnscheduled.map(row => [row.weekStart, row.minutes]), [['2026-11-30', 420]]);
  assert.match(result.weeklyUnscheduled[0].reason, /course study dates cover only part/);
});

test('courses wholly outside the horizon produce no recurring study or artificial shortfall', () => {
  const result = buildStudyPlan(input({ courses: [
    { ...course('a', 120), studyFrom: '2026-12-07' },
    { ...course('b', 120), studyThrough: '2026-11-29' },
    { ...course('c', 0), studyFrom: '2026-12-02', studyThrough: '2026-12-04' },
  ] }));
  assert.equal(result.blocks.length, 0);
  assert.deepEqual(result.weeklyUnscheduled, []);
  const sameWeek = buildStudyPlan(input({ nowISO: at('2026-12-03', '08:00'), prefs: { ...prefs, horizonDays: 2 }, courses: [
    { ...course('a', 120), studyThrough: '2026-12-01' },
    { ...course('b', 120), studyFrom: '2026-12-05' },
  ] }));
  assert.equal(sameWeek.blocks.length, 0);
  assert.deepEqual(sameWeek.weeklyUnscheduled, []);
});

test('invalid course study bounds fail closed for that weekly goal while ordinary assignments remain schedulable', () => {
  const result = buildStudyPlan(input({ courses: [{ ...course('a', 120), studyFrom: '2026-12-07', studyThrough: '2026-12-01' }], tasks: [task('essay')] }));
  assert.equal(total(result.blocks), 60);
  assert.equal(weeklyBlocks(result).length, 0);
  assert.ok(result.warnings.some(warning => /study dates.*invalid/.test(warning)));
});

test('manual planned entries survive an accidental unpin and consume weekly time and daily capacity', () => {
  const manual = { id: 'manual-study', taskId: null, courseId: 'a', kind: 'course-study', title: 'My review time',
    start: at('2026-11-30', '09:00'), end: at('2026-11-30', '10:00'), weekStart: '2026-11-30',
    manual: true, provenance: 'manual', status: 'planned', pinned: false };
  const value = input({ courses: [course('a', 180)], blocks: [manual], prefs: { ...prefs, dailyMaxMinutes: 60 } });
  const original = structuredClone(value);
  const result = buildStudyPlan(value);
  assert.deepEqual(value, original);
  assert.equal(result.blocks.find(block => block.id === manual.id).pinned, true);
  assert.equal(result.blocks.find(block => block.id === manual.id).status, 'planned');
  assert.equal(total(result.blocks), 180);
  assert.equal(result.stats.scheduledMinutes, 120);
  assert.deepEqual(result.weeklyUnscheduled, []);
  assert.equal(total(result.blocks.filter(block => localDateKey(block.start, TZ) === '2026-11-30')), 60);
  conflictFree(result.blocks);
});

test('hidden generated assignment occurrences stay removed and restore only the remaining workload', () => {
  const value = input({ tasks: [task('essay', { estimateMinutes: 120 })], courses: [course('a', 180)] });
  const first = buildStudyPlan(value), removed = first.blocks.find(block => block.taskId === 'essay');
  const hiddenInput = { ...value, blocks: first.blocks, calendarHiddenIds: [removed.id] };
  const result = buildStudyPlan(hiddenInput);
  assert.deepEqual(result.blocks, first.blocks.filter(block => block.id !== removed.id));
  assert.equal(result.stats.scheduledMinutes, 120);
  assert.equal(result.stats.blockCount, 2);
  assert.equal(result.unscheduled.find(row => row.taskId === 'essay').minutes, 60);
  assert.equal(result.weeklyUnscheduled[0].minutes, 60);
  assert.match(result.weeklyUnscheduled[0].reason, /removed from the calendar/);
  assert.deepEqual(buildStudyPlan({ ...hiddenInput, blocks: result.blocks }), result);
  const overTarget = buildStudyPlan({ ...hiddenInput, courses: [course('a', 60)] });
  assert.equal(overTarget.weeklyUnscheduled.length, 0, 'remaining assignment time already meets the smaller course target');
});

test('history-wrapped IDs hide raw generated study while manual entries and unrelated break IDs are preserved', () => {
  const manual = { id: 'manual-study', taskId: null, courseId: 'a', kind: 'course-study', title: 'My review time',
    start: at('2026-11-30', '09:00'), end: at('2026-11-30', '10:00'), weekStart: '2026-11-30',
    manual: true, provenance: 'manual', status: 'planned', pinned: true };
  const value = input({ courses: [course('a', 180)], blocks: [manual] });
  const first = buildStudyPlan(value);
  const hidden = first.blocks.filter(block => block.id !== manual.id).map(block => `history:${encodeURIComponent(block.id)}`);
  const result = buildStudyPlan({ ...value, calendarHiddenIds: [...hidden, manual.id, 'break:unrelated'] });
  assert.deepEqual(result.blocks, [manual]);
  assert.deepEqual(result.stats, { scheduledMinutes: 0, blockCount: 0, taskCount: 0 });
  assert.equal(result.weeklyUnscheduled[0].minutes, 120);
  assert.deepEqual(result.unscheduled, []);
  assert.deepEqual(buildStudyPlan({ ...value, calendarHiddenIds: ['break:unrelated'] }), first);
});

test('an active-window deletion stays hidden when now advances, with correct workload and statistics', () => {
  const value = input({ tasks: [task('active-session')], courses: [course('a', 60)], nowISO: at('2026-11-30', '09:05'),
    prefs: { ...prefs, horizonDays: 1, availability: { 1: [{ start: '09:00', end: '12:00' }] } } });
  const first = buildStudyPlan(value), removed = first.blocks[0];
  assert.equal(removed.start, at('2026-11-30', '09:05'));
  assert.equal(removed.end, at('2026-11-30', '10:05'));
  for (const hiddenId of [removed.id, `history:${encodeURIComponent(removed.id)}`]) {
    const result = buildStudyPlan({ ...value, nowISO: at('2026-11-30', '09:06'), calendarHiddenIds: [hiddenId] });
    assert.deepEqual(result.blocks, []);
    assert.deepEqual(result.stats, { scheduledMinutes: 0, blockCount: 0, taskCount: 0 });
    assert.equal(result.unscheduled[0].minutes, 60);
    assert.equal(result.weeklyUnscheduled[0].minutes, 60);
  }
  const moved = buildStudyPlan({ ...value, nowISO: at('2026-11-30', '09:06'), calendarHiddenIds: [removed.id],
    prefs: { ...value.prefs, availability: { 1: [{ start: '10:05', end: '12:00' }] } } });
  assert.equal(moved.blocks[0].start, at('2026-11-30', '10:05'), 'a new occurrence touching the removed end is allowed');
  assert.equal(moved.stats.scheduledMinutes, 60);
  assert.deepEqual(moved.unscheduled, []);
  assert.deepEqual(moved.weeklyUnscheduled, []);
  const other = buildStudyPlan({ ...value, tasks: [task('different-task')], nowISO: at('2026-11-30', '09:06'), calendarHiddenIds: [removed.id] });
  assert.equal(other.blocks[0].taskId, 'different-task', 'deletion intervals are scoped to the generated task identity');
});

test('weekly course-study deletions also survive a moving current time', () => {
  const value = input({ courses: [course('a', 60)], nowISO: at('2026-11-30', '09:05'),
    prefs: { ...prefs, horizonDays: 1, availability: { 1: [{ start: '09:00', end: '12:00' }] } } });
  const removed = buildStudyPlan(value).blocks[0];
  const result = buildStudyPlan({ ...value, nowISO: at('2026-11-30', '09:06'), calendarHiddenIds: [`history:${encodeURIComponent(removed.id)}`] });
  assert.deepEqual(result.blocks, []);
  assert.equal(result.stats.scheduledMinutes, 0);
  assert.equal(result.stats.taskCount, 0);
  assert.equal(result.weeklyUnscheduled[0].minutes, 60);
  assert.deepEqual(result.unscheduled, []);
});


test('final three-week targets preserve the baseline before and after the exceptions', () => {
  const c = { ...course('uni', 210), weeklyTargetOverrides: ['2026-11-16', '2026-11-23', '2026-11-30'].map(weekStart => ({ weekStart, minutes: 480 })) };
  const result = buildStudyPlan(input({ courses: [c], nowISO: at('2026-11-09', '07:00'),
    prefs: { ...prefs, planStart: '2026-11-09', horizonDays: 35, finishEarlyHours: 0 } }));
  for (const [week, expected] of [['2026-11-09', 210], ['2026-11-16', 480], ['2026-11-23', 480], ['2026-11-30', 480], ['2026-12-07', 210]]) {
    assert.equal(total(result.blocks.filter(block => block.weekStart === week)), expected);
  }
  assert.deepEqual(result.weeklyUnscheduled, []);
  assert.equal(c.weeklyTargetMinutes, 210);
  const paused = { ...c, weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 0 }] };
  assert.equal(buildStudyPlan(input({ courses: [paused] })).blocks.length, 0);
  assert.equal(weeklyTargetFor(paused, '2026-12-07'), 210);
});

test('confirmed completion removes leftover generated study after the actual final submission', () => {
  const c = { ...course('gcu', 1200), studyThrough: '2026-12-01', studyCompletedAt: at('2026-11-29', '20:13') };
  const oldGenerated = { id: 'old-gcu', taskId: null, courseId: 'gcu', kind: 'course-study', title: 'GCU review',
    weekStart: '2026-11-30', start: at('2026-11-30', '09:00'), end: at('2026-11-30', '10:00'), status: 'planned', pinned: true };
  const actual = { ...oldGenerated, id: 'actual-log', status: 'done', start: at('2026-11-28', '09:00'), end: at('2026-11-28', '10:00') };
  const manual = { ...oldGenerated, id: 'personal-followup', manual: true, provenance: 'manual' };
  const value = input({ courses: [c], tasks: [task('future', { courseId: 'gcu' })], blocks: [oldGenerated, actual, manual] });
  const original = structuredClone(value);
  const result = buildStudyPlan(value);
  assert.deepEqual(value, original);
  assert.deepEqual(result.blocks.map(block => block.id).sort(), ['actual-log', 'personal-followup']);
  assert.deepEqual(result.weeklyUnscheduled, []);
  assert.deepEqual(result.unscheduled, []);
  assert.equal(value.tasks[0].completed, false, 'a planning cutoff must not mark saved coursework complete');
  const before = buildStudyPlan(input({ courses: [c], nowISO: at('2026-11-29', '19:00'),
    prefs: { ...prefs, planStart: '2026-11-29', horizonDays: 1, finishEarlyHours: 0, minBlockMinutes: 5, availability: everyDay('19:00', '22:00') } }));
  assert.equal(total(before.blocks), 73);
  assert.ok(before.blocks.every(block => Date.parse(block.end) <= Date.parse(c.studyCompletedAt)));
});

test('a finish goal uses the official due time or goal exactly without subtracting another buffer', () => {
  const goal = at('2026-12-02', '24:00');
  const c = { ...course('uni', 480), finishBy: goal };
  const t = task('final', { courseId: 'uni', estimateMinutes: 120, dueAt: at('2026-12-02', '23:59') });
  const value = input({ courses: [c], tasks: [t], nowISO: at('2026-12-02', '21:30'),
    prefs: { ...prefs, planStart: '2026-12-02', horizonDays: 3, finishEarlyHours: 24, availability: everyDay('21:30', '24:00') } });
  const result = buildStudyPlan(value);
  assert.equal(total(result.blocks.filter(block => block.taskId === t.id)), 120);
  assert.ok(result.blocks.filter(block => block.taskId === t.id).every(block => Date.parse(block.end) <= Date.parse(t.dueAt)));
  assert.ok(result.blocks.every(block => Date.parse(block.end) <= Date.parse(goal)));
  assert.equal(value.tasks[0].dueAt, t.dueAt);
  assert.equal(value.tasks[0].completed, false);
  assert.equal(result.weeklyUnscheduled.length, 1);
  assert.equal(result.weeklyUnscheduled[0].minutes, 330);
  const constrained = buildStudyPlan({ ...value, events: [{ id: 'busy', start: at('2026-12-02', '21:30'), end: at('2026-12-02', '23:00') }] });
  assert.equal(total(constrained.blocks.filter(block => block.taskId === t.id)), 59);
  assert.equal(constrained.unscheduled[0].minutes, 61);
  conflictFree(constrained.blocks, [{ start: at('2026-12-02', '21:30'), end: at('2026-12-02', '23:00') }]);
});

test('date-only reported study fills its course target without reserving invented times', () => {
  const c = { ...course('uni', 210), weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 480 }] };
  const records = [
    { id: 'tuesday', courseId: 'uni', date: '2026-12-01', durationMinutes: 240, status: 'done' },
    { id: 'wednesday', courseId: 'uni', date: '2026-12-02', durationMinutes: 300, status: 'done' },
  ];
  const result = buildStudyPlan(input({ courses: [c, course('a', 60)], studyRecords: records,
    nowISO: at('2026-12-02', '08:00'), prefs: { ...prefs, planStart: '2026-12-02', horizonDays: 5 } }));
  assert.equal(result.blocks.filter(block => block.courseId === 'uni').length, 0);
  assert.equal(total(result.blocks), 60);
  assert.equal(result.blocks[0].start, at('2026-12-02', '08:00'));
  assert.deepEqual(result.weeklyUnscheduled, []);
  const beforeReport = buildStudyPlan(input({ courses: [c], studyRecords: records, prefs: { ...prefs, horizonDays: 1 } }));
  assert.equal(total(beforeReport.blocks), 300, 'future-dated reports must not consume a target yet');
  assert.equal(beforeReport.weeklyUnscheduled[0].minutes, 180);
  const replay = buildStudyPlan(input({ courses: [c], studyRecords: records, studyRecordsThrough: '2026-12-02' }));
  assert.equal(replay.blocks.length, 0, 'historical replay can account for known reports later in its week');
});

test('deleted block shortfalls use the overridden target and count reported course minutes', () => {
  const c = { ...course('uni', 210), weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 480 }] };
  const value = input({ courses: [c], studyRecords: [{ id: 'report', courseId: 'uni', date: '2026-11-30', durationMinutes: 240, status: 'done' }] });
  const first = buildStudyPlan(value);
  assert.equal(total(first.blocks), 240);
  const result = buildStudyPlan({ ...value, calendarHiddenIds: [first.blocks[0].id] });
  assert.equal(total(result.blocks), 180);
  assert.equal(result.weeklyUnscheduled[0].minutes, 60);
});

test('workload metadata validation is strict and normalized without changing its input', () => {
  const source = { weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 480 }, { weekStart: '2026-11-16', minutes: 0 }],
    studyCompletedAt: '2026-11-29T20:13:00-07:00', finishBy: '2026-12-02T23:59:00-07:00' };
  const value = sanitizeCourseWorkload(source);
  assert.deepEqual(value.weeklyTargetOverrides.map(row => row.weekStart), ['2026-11-16', '2026-11-30']);
  assert.equal(value.studyCompletedAt, '2026-11-30T03:13:00.000Z');
  assert.equal(source.weeklyTargetOverrides[0].weekStart, '2026-11-30');
  assert.throws(() => sanitizeCourseWorkload({ weeklyTargetOverrides: [{ weekStart: '2026-12-01', minutes: 60 }] }), /Monday/);
  assert.throws(() => sanitizeCourseWorkload({ weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: -1 }] }), /minutes/);
  assert.throws(() => sanitizeCourseWorkload({ weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 60 }, { weekStart: '2026-11-30', minutes: 60 }] }), /repeat/);
  assert.throws(() => sanitizeCourseWorkload({ studyCompletedAt: '2026-02-30T10:00:00Z' }), /date/);
  assert.throws(() => sanitizeCourseWorkload({ finishBy: '2026-12-02T23:59:00' }), /timezone/);
});


test('a dated study increase gets capacity before generic targets with earlier course completion cutoffs', () => {
  const courses = [
    { ...course('gcu', 1200), studyCompletedAt: at('2026-11-29', '20:13') },
    { ...course('ogl', 1200), studyCompletedAt: at('2026-11-24', '23:26') },
    { ...course('uni', 240), finishBy: at('2026-12-02', '24:00'),
      weeklyTargetOverrides: [{ weekStart: '2026-11-23', minutes: 480 }] },
  ];
  const routines = [
    { id: 'work', title: 'Work', kind: 'work', days: [1, 2, 4, 5], start: '08:00', end: '17:30', enabled: true },
    { id: 'wednesday-work', title: 'Work', kind: 'work', days: [3], start: '08:00', end: '16:45', enabled: true },
    { id: 'family', title: 'Family', kind: 'personal', days: [1, 2, 4, 5], start: '17:30', end: '18:30', enabled: true },
    { id: 'class', title: 'Class and travel', kind: 'class', days: [3], start: '16:45', end: '20:30', enabled: true },
    { id: 'wednesday-family', title: 'Family', kind: 'personal', days: [3], start: '20:30', end: '21:30', enabled: true },
  ];
  const availability = { 0: [{ start: '08:00', end: '15:00' }], 6: [{ start: '08:00', end: '15:00' }],
    1: [{ start: '18:30', end: '22:00' }], 2: [{ start: '18:30', end: '22:00' }],
    3: [{ start: '21:30', end: '22:00' }], 4: [{ start: '18:30', end: '22:00' }], 5: [{ start: '18:30', end: '22:00' }] };
  const value = input({ courses, routines, nowISO: at('2026-11-23', '00:00'),
    tasks: ['gcu', 'ogl', 'uni'].map(id => task(`unknown-${id}`, { courseId: id, estimateMinutes: null })),
    prefs: { ...prefs, planStart: '2026-11-23', horizonDays: 7, availability, breakMinutes: 15, dailyMaxMinutes: 210,
      dailyMaxByDay: { 0: 420, 3: 30, 6: 420 } } });
  const result = buildStudyPlan(value);
  assert.equal(total(result.blocks.filter(block => block.courseId === 'uni')), 480);
  assert.equal(result.weeklyUnscheduled.some(row => row.courseId === 'uni'), false);
  assert.ok(result.weeklyUnscheduled.some(row => row.courseId === 'gcu' || row.courseId === 'ogl'));
  assert.ok(result.blocks.every(block => !block.pinned), 'priority-pass temporary pins must not become saved pins');
  assert.equal(result.stats.scheduledMinutes, total(result.blocks));
  assert.equal(result.stats.blockCount, result.blocks.length);
  assert.equal(result.stats.taskCount, new Set(result.blocks.map(block => block.courseId)).size);
  conflictFree(result.blocks, expandRoutines(routines, { startDate: '2026-11-23', days: 7, timezone: TZ }));

  const actualTask = task('urgent-assignment', { courseId: 'ogl', estimateMinutes: 180, dueAt: at('2026-11-24', '23:26') });
  const withAssignment = buildStudyPlan({ ...value, tasks: [...value.tasks, actualTask] });
  assert.equal(total(withAssignment.blocks.filter(block => block.taskId === actualTask.id)), 180);
  assert.equal(total(withAssignment.blocks.filter(block => block.courseId === 'uni')), 480);
  assert.deepEqual(withAssignment.blocks.filter(block => block.taskId === actualTask.id),
    buildPlan({ ...value, tasks: [actualTask] }).blocks, 'real assignment scheduling remains first');
});
