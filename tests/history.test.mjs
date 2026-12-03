import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReferenceWorkspace, buildHistory } from '../dist/lib/history.mjs';
import { createEmptyState, validateBackup } from '../dist/lib/state.mjs';
import { validateGradeImport } from '../dist/lib/grade-imports.mjs';
import { zonedDateTime } from '../dist/lib/dates.mjs';

const TZ = 'America/Phoenix';
const at = (date, time) => zonedDateTime(date, time, TZ);
const availability = Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, [{ start: '09:00', end: '11:00' }]]));
const prefs = { timezone: TZ, planStart: '2026-10-01', horizonDays: 21, sessionMinutes: 60, minBlockMinutes: 15,
  breakMinutes: 0, dailyMaxMinutes: 120, dailyMaxByDay: {}, finishEarlyHours: 0, autoPlan: false, availability };
const setup = { type: 'nextstep-planning-setup', version: 1, timezone: TZ,
  routines: [{ id: 'work', title: 'Work', kind: 'work', days: [1, 2, 3, 4, 5], start: '08:00', end: '09:00', enabled: true }],
  availability, dailyMaxByDay: {}, weeklyTargets: [{ course: 'BIO 101', minutes: 180 }] };
const rawRow = (extra = {}) => ({ title: 'Chapter 1 Quiz', course: 'BIO 101', module: 'Chapter 1', category: 'Quizzes',
  dueAt: at('2026-10-08', '18:00'), dueDate: '2026-10-08', submittedAt: at('2026-10-07', '12:00'),
  submissionStatus: 'submitted', scoreText: '10 / 10', completed: true, submissionLate: false, ...extra });
const wrapper = rows => ({ type: 'nextstep-grade-import', version: 1, year: 2026, timezone: TZ, assignments: rows });
const reference = (rows = [rawRow()], extra = {}) => ({ version: 1, revision: 'reference-one', historyStart: '2026-10-01', historyEnd: '2026-10-12',
  data: { ...wrapper(rows), planning: setup }, ...extra });
const ids = () => { let n = 0; return prefix => `${prefix}-${++n}`; };
const task = (id, extra = {}) => ({ id, title: `Assignment ${id}`, courseId: 'bio', module: '', estimateMinutes: null,
  dueAt: at('2026-10-08', '12:00'), dueDate: '2026-10-08', availableAt: null, completed: true,
  submittedAt: null, submissionStatus: 'unconfirmed', ...extra });
const workspace = (extra = {}) => ({ ...createEmptyState(prefs),
  courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 0, studyFrom: '2026-10-05', studyThrough: '2026-10-18' }], ...extra });
const duration = blocks => blocks.reduce((sum, block) => sum + (Date.parse(block.end) - Date.parse(block.start)) / 60000, 0);

test('reference replaces demo data, validates evidence and derives study dates from known records', () => {
  const demo = workspace({ demo: true, courses: [{ id: 'demo', name: 'Sample course' }], tasks: [{ id: 'demo-task', courseId: 'demo', title: 'Example' }] });
  const original = structuredClone(demo);
  const ref = reference([
    rawRow(),
    rawRow({ title: 'Attendance', dueAt: at('2026-10-09', '18:00'), dueDate: '2026-10-09', submittedAt: null, scoreText: '5 / 5', submissionStatus: 'graded' }),
    rawRow({ title: 'Next Quiz', dueAt: at('2026-10-15', '18:00'), dueDate: '2026-10-15', submittedAt: null, scoreText: '-', submissionStatus: 'unconfirmed', completed: true }),
    rawRow({ title: 'Extra credit', submittedAt: null, scoreText: '0 / 0', submissionStatus: 'missing', completed: true }),
  ]);
  const result = applyReferenceWorkspace(demo, ref, { idFactory: ids(), nowISO: at('2026-10-12', '12:00') });
  assert.deepEqual(demo, original);
  assert.equal(result.changed, true);
  assert.equal(result.state.demo, false);
  assert.equal(result.state.tasks.length, 4);
  assert.equal(result.state.tasks.filter(row => row.completed).length, 2);
  assert.ok(result.state.tasks.every(row => row.estimateMinutes === null));
  assert.equal(result.state.courses[0].studyFrom, '2026-10-05');
  assert.equal(result.state.courses[0].studyThrough, '2026-10-15');
  assert.equal(result.state.courses[0].weeklyTargetMinutes, 180);
  assert.deepEqual(result.state.routines, setup.routines);
  assert.equal(result.state.prefs.planStart, '2026-10-12');
  assert.equal(result.state.referenceAppliedAt, at('2026-10-12', '12:00'));
  assert.equal(result.state.historyStart, '2026-10-01');
  assert.equal(result.state.historyEnd, '2026-10-12');
});

test('a new reference revision reconciles known completion once and preserves manual planning choices', () => {
  const checked = validateGradeImport(wrapper([rawRow()])).assignments[0];
  const saved = task('saved', { ...checked, courseId: 'bio', estimateMinutes: 90, availableAt: at('2026-10-05', '10:00'), completed: false });
  const done = { id: 'done', taskId: 'saved', start: at('2026-10-06', '09:00'), end: at('2026-10-06', '10:00'), status: 'done', pinned: false };
  const state = workspace({ tasks: [saved, task('personal', { title: 'My unrelated task', completed: false, estimateMinutes: 333 })],
    routines: [{ ...setup.routines[0], title: 'My work hours', start: '07:00', end: '08:00' }],
    blocks: [done, { ...done, id: 'future-plan', status: 'planned', pinned: true }],
    courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 0, studyFrom: '2026-09-01', studyThrough: '2027-01-01' }] });
  const original = structuredClone(state);
  const result = applyReferenceWorkspace(state, reference(), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') });
  assert.deepEqual(state, original);
  assert.equal(result.state.tasks.find(row => row.id === 'saved').completed, true);
  assert.equal(result.state.tasks.find(row => row.id === 'saved').estimateMinutes, 90);
  assert.equal(result.state.tasks.find(row => row.id === 'saved').availableAt, saved.availableAt);
  assert.equal(result.state.tasks.find(row => row.id === 'personal').estimateMinutes, 333);
  assert.deepEqual(result.state.prefs, state.prefs);
  assert.deepEqual(result.state.routines, state.routines);
  assert.deepEqual(result.state.courses, state.courses);
  assert.deepEqual(result.state.blocks, [done]);
  result.state.tasks.find(row => row.id === 'saved').completed = false;
  const again = applyReferenceWorkspace(result.state, reference(), { nowISO: at('2026-10-13', '12:00') });
  assert.equal(again.changed, false);
  assert.equal(again.state, result.state);
  assert.equal(again.state.tasks.find(row => row.id === 'saved').completed, false);
  const revision = applyReferenceWorkspace(again.state, reference(undefined, { revision: 'reference-two' }), { nowISO: at('2026-10-13', '12:00') });
  assert.equal(revision.state.tasks.find(row => row.id === 'saved').completed, true);
});

test('a saved zero target remains an opt-out even when a missing routine is seeded', () => {
  const state = workspace();
  const result = applyReferenceWorkspace(state, reference(), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') });
  assert.equal(result.state.courses[0].weeklyTargetMinutes, 0);
  assert.equal(result.state.routines.length, 1);
  assert.throws(() => applyReferenceWorkspace(state, reference(undefined, { historyStart: '2026-02-30' })), /real YYYY-MM-DD/);
  assert.throws(() => applyReferenceWorkspace(state, reference(undefined, { historyEnd: '2026-09-01' })), /on or after/);
  assert.throws(() => applyReferenceWorkspace(state, reference(undefined, { data: wrapper(Array.from({ length: 5001 }, () => rawRow())) })), /5,000/);
  assert.equal(state.tasks.length, 0);
});

test('reference revisions survive state validation and remain idempotent after reload', () => {
  const seeded = applyReferenceWorkspace(createEmptyState(prefs), reference(undefined, { revision: '  reference-one  ' }), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') });
  assert.equal(seeded.state.referenceRevision, 'reference-one');
  const restored = validateBackup(seeded.state);
  restored.tasks[0].completed = false;
  const again = applyReferenceWorkspace(restored, reference(undefined, { revision: '  reference-one  ' }));
  assert.equal(again.changed, false);
  assert.equal(again.state.tasks[0].completed, false);
  assert.throws(() => applyReferenceWorkspace(restored, reference(undefined, { revision: 'x'.repeat(201) })), /valid revision/);
  assert.throws(() => applyReferenceWorkspace(restored, reference(undefined, { revision: '<revision>' })), /valid revision/);
});

test('submission statistics use exact real timestamps and keep grade-only evidence undated', () => {
  const nowISO = at('2026-10-12', '12:00');
  const tasks = [
    task('two-days', { submittedAt: at('2026-10-06', '12:00'), submissionStatus: 'submitted' }),
    task('one-day', { submittedAt: at('2026-10-07', '12:00'), submissionStatus: 'submitted' }),
    task('late', { submittedAt: at('2026-10-08', '13:00'), submissionStatus: 'submitted' }),
    task('exact', { dueAt: at('2026-10-09', '12:00'), dueDate: '2026-10-09', submittedAt: at('2026-10-09', '12:00'), submissionStatus: 'submitted' }),
    task('no-due-time', { dueAt: null, dueDate: '2026-10-11', submittedAt: at('2026-10-10', '12:00'), submissionStatus: 'submitted' }),
    task('right-now', { dueAt: at('2026-10-13', '12:00'), submittedAt: nowISO, submissionStatus: 'submitted' }),
    task('attendance', { scoreText: '25 / 25', submissionStatus: 'graded' }),
    task('zero', { scoreText: '0 / 10', submissionStatus: 'graded', completed: false }),
    task('not-complete', { scoreText: 'not complete', submissionStatus: 'unconfirmed', completed: false }),
    task('missing', { scoreText: '0 / 0', submissionStatus: 'missing', completed: false }),
    task('future', { dueAt: at('2026-10-15', '12:00'), submittedAt: at('2026-10-13', '12:00'), submissionStatus: 'submitted' }),
  ];
  const logged = { id: 'real-session', taskId: 'two-days', start: at('2026-10-05', '09:00'), end: at('2026-10-05', '10:00'), status: 'done', pinned: false };
  const fake = { ...logged, id: 'not-a-log', provenance: 'reconstructed', reconstructed: true };
  const state = workspace({ tasks, blocks: [logged, fake] }), before = structuredClone(state);
  const result = buildHistory(state, { startDate: '2026-10-01', endDate: '2026-10-12', nowISO });
  assert.deepEqual(state, before);
  assert.equal(result.submissions.length, 6);
  assert.equal(result.summary.submissionCount, 6);
  assert.equal(result.summary.comparableSubmissionCount, 5);
  assert.equal(result.summary.earlyCount, 3);
  assert.equal(result.summary.lateCount, 1);
  assert.equal(result.summary.onTimeCount, 4);
  assert.equal(result.summary.exactlyOnTimeCount, 1);
  assert.equal(result.summary.atLeast24hCount, 3);
  assert.equal(result.summary.atLeast48hCount, 1);
  assert.equal(result.summary.medianLeadMinutes, 1440);
  assert.equal(result.summary.gradeOnlyCompletionCount, 1);
  assert.equal(result.summary.loggedBlockCount, 1);
  assert.equal(result.summary.loggedMinutes, 60);
  assert.equal(result.summary.reconstructedMinutes, 0);
  assert.equal(result.submissions.find(row => row.taskId === 'late').leadMinutes, -60);
  assert.equal(result.submissions.find(row => row.taskId === 'no-due-time').leadMinutes, null);
  assert.ok(result.submissions.every(row => !['attendance', 'zero', 'future'].includes(row.taskId)));
  assert.ok(result.blocks.every(block => block.provenance === 'logged' && block.reconstructed === false));
});

test('unknown assignment estimates stay unknown while general course study follows the active course period', () => {
  const state = workspace({ courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 180, studyFrom: '2026-10-05', studyThrough: '2026-10-18' }],
    tasks: [task('unknown', { dueAt: at('2026-10-12', '18:00'), dueDate: '2026-10-12', completed: false })] });
  const before = structuredClone(state);
  const result = buildHistory(state, { startDate: '2026-10-01', endDate: '2026-10-20', nowISO: at('2026-10-20', '12:00') });
  assert.deepEqual(state, before);
  assert.equal(duration(result.blocks), 360);
  assert.equal(result.summary.reconstructedMinutes, 360);
  assert.equal(result.summary.loggedMinutes, 0);
  assert.equal(result.summary.unknownEstimateCount, 1);
  assert.ok(result.blocks.every(block => block.taskId === null && block.kind === 'course-study' && block.status === 'planned'
    && block.provenance === 'reconstructed' && block.reconstructed === true));
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(at('2026-10-05', '00:00')) && Date.parse(block.end) <= Date.parse(at('2026-10-19', '00:00'))));
  assert.equal(state.tasks[0].estimateMinutes, null);
});

test('undated grade-only completion stays in the overall summary and is not assigned to each calendar week', () => {
  const state = workspace({ tasks: [task('undated', { dueAt: null, dueDate: null, scoreText: '5 / 5', submissionStatus: 'graded' })] });
  const result = buildHistory(state, { startDate: '2026-10-01', endDate: '2026-10-18', nowISO: at('2026-10-19', '12:00') });
  assert.equal(result.summary.gradeOnlyCompletionCount, 1);
  assert.equal(result.summary.undatedGradeOnlyCompletionCount, 1);
  assert.equal(result.summary.datedGradeOnlyCompletionCount, 0);
  assert.equal(result.submissions.length, 0);
  assert.ok(result.weeks.every(week => week.summary.gradeOnlyCompletionCount === 0));
});

test('known estimated work respects release and actual submission and is not repeated in later weeks', () => {
  const assignment = task('essay', { estimateMinutes: 90, availableAt: at('2026-10-07', '10:00'),
    dueAt: at('2026-10-09', '18:00'), submittedAt: at('2026-10-08', '12:00'), submissionStatus: 'submitted' });
  const state = workspace({ tasks: [assignment, task('already-finished', { estimateMinutes: 180,
    dueAt: at('2026-09-30', '18:00'), submittedAt: at('2026-09-29', '12:00'), submissionStatus: 'submitted' })] });
  const result = buildHistory(state, { startDate: '2026-10-05', endDate: '2026-10-18', nowISO: at('2026-10-19', '12:00') });
  assert.equal(duration(result.blocks), 90);
  assert.ok(result.blocks.every(block => block.taskId === 'essay' && block.status === 'planned' && block.provenance === 'reconstructed'));
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(assignment.availableAt) && Date.parse(block.end) <= Date.parse(assignment.submittedAt)));
  assert.equal(result.weeks[1].blocks.length, 0);
  assert.equal(state.tasks[0].completed, true);
});

test('early-finish buffer applies to the official deadline without subtracting it again from actual submission', () => {
  const assignment = task('early', { estimateMinutes: 60, availableAt: at('2026-10-08', '09:00'),
    dueAt: at('2026-10-10', '18:00'), submittedAt: at('2026-10-08', '12:00'), submissionStatus: 'submitted' });
  const state = workspace({ prefs: { ...prefs, finishEarlyHours: 24 }, tasks: [assignment] });
  const result = buildHistory(state, { startDate: '2026-10-05', endDate: '2026-10-11', nowISO: at('2026-10-12', '12:00') });
  assert.equal(result.summary.reconstructedMinutes, 60);
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(assignment.availableAt) && Date.parse(block.end) <= Date.parse(assignment.submittedAt)));
});

test('actual logged assignment minutes and earlier reconstructed minutes are counted only once across weeks', () => {
  const assignment = task('project', { estimateMinutes: 180, dueAt: at('2026-10-20', '18:00'), dueDate: '2026-10-20',
    submittedAt: at('2026-10-19', '12:00'), submissionStatus: 'submitted' });
  const logged = { id: 'known-work', taskId: 'project', start: at('2026-10-12', '09:00'), end: at('2026-10-12', '10:00'), status: 'done', pinned: false };
  const state = workspace({ tasks: [assignment], blocks: [logged] });
  const result = buildHistory(state, { startDate: '2026-10-05', endDate: '2026-10-18', nowISO: at('2026-10-20', '12:00') });
  assert.equal(result.summary.loggedMinutes, 60);
  assert.equal(result.summary.reconstructedMinutes, 120);
  assert.equal(duration(result.blocks), 180);
  assert.equal(result.weeks[1].blocks.filter(block => block.provenance === 'reconstructed').length, 0);
});

test('historical reconstruction stops at the current time and respects recurring commitments', () => {
  const nowISO = at('2026-10-05', '10:30');
  const state = workspace({ courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 180, studyFrom: '2026-10-05', studyThrough: '2026-10-11' }],
    routines: [{ id: 'work', title: 'Work', kind: 'work', days: [1], start: '09:00', end: '10:00', enabled: true }] });
  const result = buildHistory(state, { startDate: '2026-10-05', endDate: '2026-10-12', nowISO });
  assert.equal(result.summary.endDate, '2026-10-05');
  assert.equal(result.summary.reconstructedMinutes, 30);
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(at('2026-10-05', '10:00')) && Date.parse(block.end) <= Date.parse(nowISO)));
  assert.equal(result.weeks[0].weeklyUnscheduled[0].minutes, 150);
  assert.ok(result.warnings.some(warning => /no future study/.test(warning)));
  assert.equal(result.summary.medianLeadMinutes, null);
});

test('history rejects invalid or excessive date windows and bounds displayed blocks without inventing logged time', () => {
  const state = workspace();
  assert.throws(() => buildHistory(state, { startDate: '2026-02-30', nowISO: at('2026-10-12', '12:00') }), /real YYYY-MM-DD/);
  assert.throws(() => buildHistory(state, { startDate: '2024-01-01', nowISO: at('2026-10-12', '12:00') }), /366 days/);
  const empty = buildHistory(state, { startDate: '2026-11-01', endDate: '2026-10-12', nowISO: at('2026-10-12', '12:00') });
  assert.equal(empty.blocks.length, 0);
  assert.ok(empty.warnings.some(warning => /no elapsed time/.test(warning)));
  const base = Date.parse(at('2026-10-05', '00:00'));
  const many = workspace({ blocks: Array.from({ length: 4001 }, (_, index) => ({ id: `logged-${index}`, taskId: null, kind: 'course-study',
    courseId: 'bio', title: 'Logged study', weekStart: '2026-10-05', start: new Date(base + index * 60000).toISOString(),
    end: new Date(base + (index + 1) * 60000).toISOString(), status: 'done', pinned: false })) });
  const result = buildHistory(many, { startDate: '2026-10-05', endDate: '2026-10-11', nowISO: at('2026-10-12', '12:00') });
  assert.equal(result.blocks.length, 4000);
  assert.equal(result.weeks[0].blocks.length, 4000);
  assert.equal(result.summary.loggedBlockCount, 4001);
  assert.equal(result.summary.loggedMinutes, 4001);
  assert.equal(result.summary.reconstructionTruncated, true);
  assert.ok(result.warnings.some(warning => /4,000 study blocks/.test(warning)));
});

test('manual planned past entries keep their identity, reserve time and remain separate from actual logged evidence', () => {
  const manual = { id: 'my-review', taskId: null, courseId: 'bio', kind: 'course-study', title: 'My review time',
    start: at('2026-10-06', '09:00'), end: at('2026-10-06', '10:00'), weekStart: '2026-10-05',
    manual: true, provenance: 'manual', status: 'planned', pinned: false };
  const state = workspace({ courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 180, studyFrom: '2026-10-05', studyThrough: '2026-10-11' }], blocks: [manual] });
  const original = structuredClone(state);
  const options = { startDate: '2026-10-05', endDate: '2026-10-11', nowISO: at('2026-10-12', '12:00') };
  const result = buildHistory(state, options);
  assert.deepEqual(state, original);
  const saved = result.blocks.find(block => block.id === manual.id);
  assert.equal(saved.provenance, 'manual');
  assert.equal(saved.status, 'planned');
  assert.equal(saved.reconstructed, false);
  assert.equal(saved.pinned, true);
  assert.equal(result.summary.manualMinutes, 60);
  assert.equal(result.summary.manualBlockCount, 1);
  assert.equal(result.summary.loggedMinutes, 0);
  assert.equal(result.summary.reconstructedMinutes, 120);
  assert.equal(duration(result.blocks), 180);
  assert.deepEqual(result.weeks[0].weeklyUnscheduled, []);
  for (const block of result.blocks.filter(block => block.provenance === 'reconstructed')) {
    assert.ok(Date.parse(block.end) <= Date.parse(manual.start) || Date.parse(block.start) >= Date.parse(manual.end));
  }
  const done = buildHistory({ ...state, blocks: [{ ...manual, status: 'done' }] }, options);
  assert.equal(done.summary.manualMinutes, 0);
  assert.equal(done.summary.loggedMinutes, 60);
  assert.equal(done.summary.reconstructedMinutes, 120);
});

test('removed reconstructed occurrences stay absent after rebuild and reload without changing real submission markers', () => {
  const state = workspace({ courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 180, studyFrom: '2026-10-05', studyThrough: '2026-10-11' }],
    tasks: [task('submitted', { submittedAt: at('2026-10-08', '11:00'), submissionStatus: 'submitted' })] });
  const options = { startDate: '2026-10-05', endDate: '2026-10-11', nowISO: at('2026-10-12', '12:00') };
  const first = buildHistory(state, options), removed = first.blocks[0];
  const edited = { ...state, calendarHiddenIds: [removed.id, first.submissions[0].id] };
  const result = buildHistory(edited, options);
  assert.deepEqual(result.blocks, first.blocks.filter(block => block.id !== removed.id));
  assert.deepEqual(result.submissions, first.submissions);
  assert.equal(result.summary.submissionCount, 1);
  assert.equal(result.summary.reconstructedMinutes, 120);
  assert.equal(result.weeks[0].weeklyUnscheduled[0].minutes, 60);
  assert.deepEqual(buildHistory(edited, options), result);
  const restored = validateBackup(edited);
  assert.deepEqual(buildHistory(restored, options).blocks, result.blocks);
  const rawId = decodeURIComponent(removed.id.slice('history:'.length));
  assert.deepEqual(buildHistory({ ...state, calendarHiddenIds: [rawId] }, options).blocks, result.blocks);
});

test('hiding modeled assignment time does not recreate it in a later week and leaves its minutes unplanned', () => {
  const assignment = task('project', { estimateMinutes: 90, dueAt: at('2026-10-20', '18:00'), dueDate: '2026-10-20',
    submittedAt: at('2026-10-19', '12:00'), submissionStatus: 'submitted' });
  const state = workspace({ tasks: [assignment] });
  const options = { startDate: '2026-10-05', endDate: '2026-10-18', nowISO: at('2026-10-20', '12:00') };
  const first = buildHistory(state, options), removed = first.blocks[0];
  const result = buildHistory({ ...state, calendarHiddenIds: [removed.id] }, options);
  assert.equal(result.summary.reconstructedMinutes, 30);
  assert.equal(result.weeks[0].unscheduled.find(row => row.taskId === 'project').minutes, 60);
  assert.equal(result.weeks[1].blocks.length, 0);
  assert.equal(state.tasks[0].estimateMinutes, 90);
  assert.deepEqual(result.blocks, first.blocks.filter(block => block.id !== removed.id));
});

test('hidden modeled time is not replaced around a manual reservation or counted toward weekly study', () => {
  const manual = { id: 'my-review', taskId: null, courseId: 'bio', kind: 'course-study', title: 'My review time',
    start: at('2026-10-06', '09:00'), end: at('2026-10-06', '10:00'), weekStart: '2026-10-05',
    manual: true, provenance: 'manual', status: 'planned', pinned: true };
  const state = workspace({ courses: [{ id: 'bio', name: 'BIO 101', weeklyTargetMinutes: 180, studyFrom: '2026-10-05', studyThrough: '2026-10-11' }], blocks: [manual] });
  const options = { startDate: '2026-10-05', endDate: '2026-10-11', nowISO: at('2026-10-12', '12:00') };
  const first = buildHistory(state, options), removed = first.blocks.find(block => block.provenance === 'reconstructed');
  const result = buildHistory({ ...state, calendarHiddenIds: [removed.id, manual.id] }, options);
  assert.equal(result.summary.manualMinutes, 60);
  assert.equal(result.summary.reconstructedMinutes, 60);
  assert.equal(result.summary.loggedMinutes, 0);
  assert.equal(result.weeks[0].weeklyUnscheduled[0].minutes, 60);
  assert.ok(result.blocks.some(block => block.id === manual.id));
  assert.equal(duration(result.blocks), 120);
});

test('complete reference coursework stops generated study at the final actual submission', () => {
  const submittedAt = at('2026-11-29', '20:13');
  const ref = reference([rawRow({ title: 'Final quiz', dueAt: at('2026-12-01', '23:59'), dueDate: '2026-12-01', submittedAt })],
    { historyEnd: '2026-12-02' });
  const seeded = applyReferenceWorkspace(createEmptyState(prefs), ref, { idFactory: ids(), nowISO: at('2026-12-02', '20:00') }).state;
  assert.equal(seeded.courses[0].studyCompletedAt, submittedAt);
  assert.equal(seeded.courses[0].studyThrough, '2026-11-29');
  assert.equal(seeded.tasks[0].dueAt, at('2026-12-01', '23:59'));
  const courseId = seeded.courses[0].id;
  seeded.blocks.push({ id: 'stale-generated', taskId: null, courseId, title: 'Study', kind: 'course-study', weekStart: '2026-11-30',
    start: at('2026-11-30', '09:00'), end: at('2026-11-30', '10:00'), status: 'planned', pinned: true });
  seeded.blocks.push({ ...seeded.blocks[0], id: 'real-extra-review', status: 'done', manual: true, provenance: 'logged' });
  const result = applyReferenceWorkspace(seeded, { ...ref, revision: 'reference-two' }, { nowISO: at('2026-12-02', '20:00') }).state;
  assert.equal(result.blocks.some(block => block.id === 'stale-generated'), false);
  assert.equal(result.blocks.some(block => block.id === 'real-extra-review'), true);
  const history = buildHistory(result, { startDate: '2026-11-23', endDate: '2026-12-02', nowISO: at('2026-12-02', '20:00') });
  assert.ok(history.blocks.some(block => block.provenance === 'reconstructed'));
  assert.ok(history.blocks.filter(block => block.provenance === 'reconstructed').every(block => Date.parse(block.end) <= Date.parse(submittedAt)));
  assert.equal(history.submissions[0].submittedAt, submittedAt);
});

test('reference completion inference excludes grade-only rows, future submissions and partial course rosters', () => {
  const complete = rawRow();
  const gradeOnly = rawRow({ title: 'Attendance', submittedAt: null, submissionStatus: 'graded', scoreText: '5 / 5' });
  const withGradeOnly = applyReferenceWorkspace(createEmptyState(prefs), reference([complete, gradeOnly]), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') }).state;
  assert.equal(withGradeOnly.courses[0].studyCompletedAt, undefined);
  const future = applyReferenceWorkspace(createEmptyState(prefs), reference([rawRow({ submittedAt: at('2026-10-13', '12:00') })]), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') }).state;
  assert.equal(future.courses[0].studyCompletedAt, undefined);
  const partial = workspace({ tasks: [task('other', { title: 'Another assignment', completed: false })] });
  const partialResult = applyReferenceWorkspace(partial, reference(), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') }).state;
  assert.equal(partialResult.courses[0].studyCompletedAt, undefined);
});

test('reference workload overrides update existing workspaces without marking a finish goal complete', () => {
  const rows = [rawRow({ submittedAt: null, scoreText: '-', submissionStatus: 'unconfirmed', completed: false })];
  const overrides = ['2026-11-16', '2026-11-23', '2026-11-30'].map(weekStart => ({ weekStart, minutes: 480 }));
  const ref = reference(rows, { courseUpdates: [{ course: 'BIO101', weeklyTargetOverrides: overrides, finishBy: at('2026-12-03', '00:00') }] });
  const state = workspace({ routines: setup.routines });
  const original = structuredClone(state);
  const result = applyReferenceWorkspace(state, ref, { idFactory: ids(), nowISO: at('2026-12-02', '20:00') }).state;
  assert.deepEqual(state, original);
  assert.equal(result.courses[0].weeklyTargetMinutes, 0);
  assert.deepEqual(result.courses[0].weeklyTargetOverrides, overrides);
  assert.equal(result.courses[0].finishBy, at('2026-12-03', '00:00'));
  assert.equal(result.courses[0].studyCompletedAt, undefined);
  assert.equal(result.tasks[0].completed, false);
  const restored = validateBackup(result);
  assert.deepEqual(restored.courses[0].weeklyTargetOverrides, overrides);
  assert.equal(restored.courses[0].finishBy, result.courses[0].finishBy);
  assert.throws(() => applyReferenceWorkspace(state, { ...ref, courseUpdates: [{ course: 'Missing course', weeklyTargetOverrides: overrides }] }, { idFactory: ids() }), /exactly one/);
  assert.deepEqual(state, original);
});

test('date-only reported study totals retain honest dates, cover weekly targets and preserve local edits', () => {
  const rows = [rawRow({ submittedAt: null, scoreText: '-', submissionStatus: 'unconfirmed', completed: false,
    dueAt: at('2026-12-09', '23:59'), dueDate: '2026-12-09' })];
  const ref = reference(rows, { historyEnd: '2026-12-02', courseUpdates: [{ course: 'BIO 101', studyFrom: '2026-11-16', studyThrough: '2026-12-09',
    weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 480 }] }], studySessions: [
      { id: 'reported-yesterday', course: 'BIO 101', title: 'Project work', date: '2026-12-01', durationMinutes: 240 },
      { id: 'reported-today', course: 'BIO 101', title: 'Final assignments', date: '2026-12-02', durationMinutes: 300 },
    ] });
  const state = applyReferenceWorkspace(createEmptyState(prefs), ref, { idFactory: ids(), nowISO: at('2026-12-02', '20:00') }).state;
  assert.equal(state.blocks.length, 0);
  assert.equal(state.studyRecords.length, 2);
  assert.ok(state.studyRecords.every(record => !Object.hasOwn(record, 'start') && !Object.hasOwn(record, 'end') && record.provenance === 'reported'));
  const history = buildHistory(state, { startDate: '2026-11-30', endDate: '2026-12-02', nowISO: at('2026-12-02', '20:00') });
  assert.equal(history.reportedRecords.length, 2);
  assert.equal(history.summary.reportedMinutes, 540);
  assert.equal(history.summary.reportedCount, 2);
  assert.equal(history.summary.loggedMinutes, 0);
  assert.equal(history.summary.reconstructedMinutes, 0);
  assert.equal(history.weeks[0].summary.reportedMinutes, 540);
  assert.equal(history.weeks[0].reportedRecords.length, 2);
  assert.equal(history.weeks[0].weeklyUnscheduled.length, 0);
  const restored = validateBackup(state);
  assert.deepEqual(restored.studyRecords, state.studyRecords);
  restored.studyRecords = restored.studyRecords.filter(record => record.id !== 'reported-yesterday');
  restored.studyRecords[0].durationMinutes = 270;
  const same = applyReferenceWorkspace(restored, ref, { nowISO: at('2026-12-02', '21:00') });
  assert.equal(same.changed, false);
  assert.equal(same.state.studyRecords.length, 1);
  assert.equal(same.state.studyRecords[0].durationMinutes, 270);
});

test('reference study totals can gain exact times on a later revision without duplicating duration', () => {
  const base = reference(undefined, { studySessions: [{ id: 'reported', course: 'BIO101', title: 'Review', date: '2026-10-06', durationMinutes: 60 }] });
  const seeded = applyReferenceWorkspace(createEmptyState(prefs), base, { idFactory: ids(), nowISO: at('2026-10-12', '12:00') }).state;
  const revised = { ...base, revision: 'timed-reference', studySessions: [{ id: 'reported', course: 'BIO101', title: 'Review',
    start: at('2026-10-06', '09:00'), end: at('2026-10-06', '10:00'), status: 'done' }] };
  const exact = applyReferenceWorkspace(seeded, revised, { nowISO: at('2026-10-12', '12:00') }).state;
  assert.equal(exact.studyRecords.length, 0);
  assert.equal(exact.blocks.filter(block => block.id === 'reported').length, 1);
  assert.equal(exact.blocks[0].status, 'done');
  assert.equal(exact.blocks[0].provenance, 'logged');
  assert.deepEqual(applyReferenceWorkspace(exact, revised, { nowISO: at('2026-10-12', '12:00') }).state, exact);
});

test('invalid or future reference sessions fail atomically and cannot create completion evidence', () => {
  const state = workspace(), original = structuredClone(state);
  const bad = [
    { id: 'x', course: 'BIO101', date: '2026-10-13', durationMinutes: 60 },
    { id: 'x', course: 'BIO101', date: '2026-10-06', durationMinutes: 0 },
    { id: 'x', course: 'BIO101', date: '2026-10-06', durationMinutes: 1441 },
    { id: 'x', course: 'BIO101', date: '2026-10-06', durationMinutes: 60, start: at('2026-10-06', '09:00') },
    { id: 'x', course: 'BIO101', start: at('2026-10-12', '12:00'), end: at('2026-10-12', '13:00'), status: 'done' },
  ];
  for (const session of bad) {
    assert.throws(() => applyReferenceWorkspace(state, reference(undefined, { studySessions: [session] }), { idFactory: ids(), nowISO: at('2026-10-12', '12:00') }));
    assert.deepEqual(state, original);
  }
});

test('reference one-day routine exclusions and replacement events persist without changing the series', () => {
  const state = workspace({ routines: [{ id: 'class', title: 'Class', kind: 'class', days: [3], start: '18:00', end: '19:00', enabled: true,
    excludedDates: ['2026-11-25'] }] });
  const original = structuredClone(state);
  const event = { id: 'extended-work', title: 'Work', start: at('2026-12-02', '08:00'), end: at('2026-12-02', '17:30'), calendarKind: 'work' };
  const ref = reference(undefined, { routineExclusions: [{ routineId: 'class', date: '2026-12-02' }], calendarEvents: [event] });
  const result = applyReferenceWorkspace(state, ref, { idFactory: ids(), nowISO: at('2026-12-02', '23:00') }).state;
  assert.deepEqual(state, original);
  assert.deepEqual(result.routines[0].excludedDates, ['2026-11-25', '2026-12-02']);
  assert.equal(result.routines[0].start, '18:00');
  assert.equal(result.routines[0].enabled, true);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].manual, true);
  assert.equal(result.events[0].sourceId, 'manual-work');
  const restored = validateBackup(result);
  assert.deepEqual(restored.routines[0].excludedDates, result.routines[0].excludedDates);
  assert.deepEqual(restored.events, result.events);
  restored.events = [];
  const same = applyReferenceWorkspace(restored, ref, { nowISO: at('2026-12-02', '23:00') });
  assert.equal(same.changed, false);
  assert.equal(same.state.events.length, 0);
  const again = applyReferenceWorkspace(result, { ...ref, revision: 'new-calendar-revision' }, { nowISO: at('2026-12-02', '23:00') });
  assert.equal(again.state.events.length, 1);
  assert.deepEqual(again.state.routines[0].excludedDates, ['2026-11-25', '2026-12-02']);
  assert.throws(() => applyReferenceWorkspace(state, { ...ref, routineExclusions: [{ routineId: 'class', date: '2026-02-30' }] }, { idFactory: ids() }), /real YYYY-MM-DD/);
  assert.deepEqual(state, original);
});

test('date-only and timed completed study together satisfy the heavier weekly target exactly once', () => {
  const ref = reference([rawRow({ submittedAt: null, scoreText: '-', submissionStatus: 'unconfirmed', completed: false,
    dueAt: at('2026-12-09', '23:59'), dueDate: '2026-12-09' })], { historyEnd: '2026-12-02',
    courseUpdates: [{ course: 'BIO101', studyFrom: '2026-11-16', weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 480 }] }],
    studySessions: [
      { id: 'yesterday', course: 'BIO101', title: 'Project work', date: '2026-12-01', durationMinutes: 240 },
      { id: 'today', course: 'BIO101', title: 'Project work', start: at('2026-12-02', '17:30'), end: at('2026-12-02', '22:30'), status: 'done' },
    ] });
  const state = applyReferenceWorkspace(createEmptyState(prefs), ref, { idFactory: ids(), nowISO: at('2026-12-02', '23:00') }).state;
  const result = buildHistory(state, { startDate: '2026-11-30', endDate: '2026-12-02', nowISO: at('2026-12-02', '23:00') });
  assert.equal(result.summary.reportedMinutes, 240);
  assert.equal(result.summary.loggedMinutes, 300);
  assert.equal(result.summary.reconstructedMinutes, 0);
  assert.equal(result.weeks[0].weeklyUnscheduled.length, 0);
  assert.equal(result.blocks[0].start, at('2026-12-02', '17:30'));
  assert.equal(result.blocks[0].end, at('2026-12-02', '22:30'));
});

test('reference migration removes obsolete flexible filler and diagnostics with automatic planning disabled', () => {
  const rows = [rawRow({ course: 'BIO101', title: 'Final project', submittedAt: null, scoreText: '-', submissionStatus: 'unconfirmed', completed: false,
    dueAt: at('2026-12-09', '23:59'), dueDate: '2026-12-09' }),
    rawRow({ course: 'GCU102', title: 'Final quiz', submittedAt: at('2026-11-29', '20:13'), dueAt: at('2026-12-01', '23:59'), dueDate: '2026-12-01' })];
  const first = reference(rows, { historyEnd: '2026-12-02' });
  const initial = applyReferenceWorkspace(createEmptyState(prefs), first, { idFactory: ids(), nowISO: at('2026-12-02', '23:00') }).state;
  const bio = initial.courses.find(course => course.name === 'BIO101'), gcu = initial.courses.find(course => course.name === 'GCU102');
  const project = initial.tasks.find(task => task.courseId === bio.id), quiz = initial.tasks.find(task => task.courseId === gcu.id);
  bio.studyFrom = '2026-11-16'; bio.weeklyTargetMinutes = 240;
  const block = (id, extra = {}) => ({ id, taskId: null, courseId: bio.id, title: 'Study and review', kind: 'course-study', weekStart: '2026-11-30',
    start: at('2026-11-30', '09:00'), end: at('2026-11-30', '10:00'), status: 'planned', pinned: false, ...extra });
  initial.blocks = [block('obsolete-filler'), block('pinned-choice', { pinned: true }), block('manual-choice', { manual: true, provenance: 'manual' }),
    block('actual-choice', { status: 'done' }), block('other-week', { weekStart: '2026-11-23', start: at('2026-11-23', '09:00'), end: at('2026-11-23', '10:00') }),
    block('assignment-work', { taskId: project.id })];
  initial.planInfo = { warnings: ['Keep this unrelated warning.'],
    unscheduled: [{ taskId: quiz.id, minutes: 60, reason: 'Stale completed task' }, { taskId: project.id, minutes: 120, reason: 'Still unfinished' }],
    weeklyUnscheduled: [{ courseId: gcu.id, weekStart: '2026-11-30', minutes: 1200, reason: 'Stale completed course' },
      { courseId: bio.id, weekStart: '2026-11-30', minutes: 180, reason: 'Old weekly shortfall' },
      { courseId: bio.id, weekStart: '2026-11-23', minutes: 180, reason: 'Different week' }] };
  const next = { ...first, revision: 'reported-final-week', courseUpdates: [{ course: 'BIO101', weeklyTargetOverrides: [{ weekStart: '2026-11-30', minutes: 480 }] }],
    studySessions: [
      { id: 'yesterday', course: 'BIO101', title: 'Final project', start: at('2026-12-01', '18:30'), end: at('2026-12-02', '00:00'), status: 'done' },
      { id: 'today', course: 'BIO101', title: 'Final project', start: at('2026-12-02', '17:30'), end: at('2026-12-02', '22:30'), status: 'done' },
    ] };
  const before = structuredClone(initial);
  const result = applyReferenceWorkspace(initial, next, { nowISO: at('2026-12-02', '23:00') }).state;
  assert.deepEqual(initial, before);
  assert.equal(result.prefs.autoPlan, false);
  assert.equal(result.blocks.some(item => item.id === 'obsolete-filler'), false);
  for (const id of ['pinned-choice', 'manual-choice', 'actual-choice', 'other-week', 'assignment-work']) assert.ok(result.blocks.some(item => item.id === id));
  assert.equal(duration(result.blocks.filter(item => ['yesterday', 'today'].includes(item.id))), 630);
  assert.deepEqual(result.planInfo.unscheduled, [{ taskId: project.id, minutes: 120, reason: 'Still unfinished' }]);
  assert.deepEqual(result.planInfo.weeklyUnscheduled, [{ courseId: bio.id, weekStart: '2026-11-23', minutes: 180, reason: 'Different week' }]);
  assert.deepEqual(result.planInfo.warnings, before.planInfo.warnings);
  const restored = validateBackup(result);
  assert.deepEqual(restored.blocks, result.blocks);
  assert.deepEqual(restored.planInfo, result.planInfo);
  assert.equal(applyReferenceWorkspace(restored, next, { nowISO: at('2026-12-02', '23:00') }).changed, false);
});
