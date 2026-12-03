import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCanvasGrades, validateGradeImport, normalizeCourseCode, normalizeAssignmentTitle, findGradeMatch, applyGradeRecords } from '../dist/lib/grade-imports.mjs';

const wrapper = assignments => ({ type: 'nextstep-grade-import', version: 1, year: 2026, timezone: 'America/Phoenix', assignments });
const row = (extra = {}) => ({ title: 'Module 1: Quiz', course: 'BIO 101', module: 'Module 1', category: 'Tests',
  dueAt: '2026-12-11T06:59:00.000Z', dueDate: '2026-12-10', submittedAt: null, submissionStatus: 'unconfirmed',
  scoreText: '-', completed: false, submissionLate: false, issues: [], gradeKey: 'grade:v1:BIO101:2026:module-1-quiz', ...extra });
const workspace = (tasks = [], blocks = []) => ({ prefs: { timezone: 'America/Phoenix' }, courses: [{ id: 'bio', name: 'BIO 101' }, { id: 'eng', name: 'ENG 202' }], tasks, blocks });
const ids = () => { let n = 0; return prefix => `${prefix}-new-${++n}`; };

test('copied grade rows retain explicit course years, due times, and submission times', () => {
  const input = `BIO Grades for Example Student
Course
BIO 101: Biology (2027 Fall B)
Arrange By
Due Date
You can view your grades based on What-If scores so that you know how grades will be affected.
Name\tDue\tSubmitted\tStatus\tScore\tDetails
Module 1: Quiz
Tests
Sep 16 by 6pm\tSep 15 at 4:21pm
Click to test a different score8 / 10
1 Originality Report
ENG 202: Writing (2027 Fall B)
Essay Draft
Assignments
Sep 17 by 11:59pm\tSep 16 at 9:02pm
Click to test a different scoreText Entry Submission
Originality Report`;
  const parsed = parseCanvasGrades(input, { year: 2026 });
  assert.equal(parsed.assignments.length, 2);
  assert.deepEqual(parsed.warnings, []);
  const first = parsed.assignments[0];
  assert.equal(first.course, 'BIO 101');
  assert.equal(first.category, 'Tests');
  assert.equal(first.dueDate, '2027-09-16');
  assert.equal(first.dueAt, '2027-09-17T01:00:00.000Z');
  assert.equal(first.submittedAt, '2027-09-15T23:21:00.000Z');
  assert.equal(first.submissionStatus, 'submitted');
  assert.equal(first.completed, true);
  assert.equal(parsed.assignments[1].scoreText, 'Text Entry Submission');
  assert.equal(parsed.assignments[1].completed, true);
  assert.equal(parsed.assignments[1].submittedAt, '2027-09-17T04:02:00.000Z');
  assert.match(first.gradeKey, /2027-fall-b/);
});

test('grade-only attendance, explicit complete, zero grades, blanks and missing remain distinct', () => {
  const input = `BIO 101: Biology (2026 Fall B)
Attendance One
Engagement
Dec 1 by 11:59pm
Click to test a different score25 / 25
Attendance Two
Engagement
Dec 2 by 11:59pm
Click to test a different score- / 25
Reflection
Assignments
Dec 2 by 11:59pm
Click to test a different score20 (Complete)
Extra Credit
Engagement
Dec 2 by 11:59pm
missing
Click to test a different score0 / 0
Zero Score
Tests
Dec 2 by 11:59pm
Click to test a different score0 / 10
Acknowledgment
Assignments
Dec 2 by 11:59pm\tDec 1 at 9pm
Click to test a different score0 / 0
Conflict
Assignments
Dec 2 by 11:59pm\tDec 2 at 8pm
missing
Click to test a different score-
Finished activity
Assignments
Dec 2 by 11:59pm
Click to test a different score
Complete`;
  const result = parseCanvasGrades(input).assignments;
  assert.equal(result.length, 8);
  assert.deepEqual(result.map(r => r.submissionStatus), ['graded', 'unconfirmed', 'complete', 'missing', 'unconfirmed', 'submitted', 'submitted', 'complete']);
  assert.deepEqual(result.map(r => r.completed), [true, false, true, false, false, true, true, true]);
  assert.equal(result[0].submittedAt, null);
  assert.equal(result[2].submittedAt, null);
  assert.match(result[6].issues.join(' '), /missing.*submission timestamp/);
});

test('explicit Due labels override at wording and never fabricate a submission', () => {
  const input = `Essay
Assignments
Due: Dec 10 at 11:59 pm
Click to test a different score-
Another Essay
Assignments
Due: Dec 11
Click to test a different score-`;
  const { assignments } = parseCanvasGrades(input, { defaultCourse: 'ENG 202', year: 2026 });
  assert.equal(assignments[0].dueAt, '2026-12-11T06:59:00.000Z');
  assert.equal(assignments[0].submittedAt, null);
  assert.equal(assignments[0].completed, false);
  assert.equal(assignments[1].dueDate, '2026-12-11');
  assert.equal(assignments[1].dueAt, null);
  assert.match(assignments[1].issues.join(' '), /No time was assumed/);
});

test('late timestamps are exact and uncertain or invalid dates are left for review', () => {
  const input = `BIO 101: Biology (2026 Fall B)
Late Discussion
Discussions
Nov 1 by 11:59pm\tNov 2 at 8:09pm
late
Click to test a different score10 / 10
Invalid due date
Assignments
Feb 30 by 11:59pm
Click to test a different score-
Possible year rollover
Assignments
Dec 31 by 11:59pm\tJan 1 at 9am
Click to test a different score-`;
  const { assignments } = parseCanvasGrades(input);
  assert.equal(assignments[0].submissionLate, true);
  assert.equal((Date.parse(assignments[0].submittedAt) - Date.parse(assignments[0].dueAt)) / 60000, 1210);
  assert.equal(assignments[1].dueAt, null);
  assert.equal(assignments[1].completed, false);
  assert.match(assignments[1].issues.join(' '), /invalid/);
  assert.equal(assignments[2].submittedAt, null);
  assert.match(assignments[2].issues.join(' '), /calendar year/);
});

test('normalizers and deterministic grade keys handle course exports and title punctuation', () => {
  assert.equal(normalizeCourseCode('2026FallB-X-BIO101-100-200'), 'BIO101');
  assert.equal(normalizeCourseCode('BIO 101: Biology (2026 Fall B)'), 'BIO101');
  assert.equal(normalizeAssignmentTitle('Module  1 : Quiz'), normalizeAssignmentTitle('Module1 - Quiz'));
  const text = 'BIO 101: Biology (2026 Fall B)\nModule 1: Quiz\nTests\nDec 1 by 11:59pm\nClick to test a different score10 / 10';
  const first = parseCanvasGrades(text).assignments[0];
  const second = parseCanvasGrades(text.replace('Module 1: Quiz', 'Module  1 - Quiz')).assignments[0];
  assert.equal(first.gradeKey, second.gradeKey);
  assert.notEqual(first.gradeKey, parseCanvasGrades(text.replace('Fall B', 'Fall A')).assignments[0].gradeKey);
  assert.equal(/[\s<>"'`\\]/.test(first.gradeKey), false);
});

test('matching requires the same course and uniquely resolves duplicate titles by exact due date', () => {
  const tasks = [
    { id: 'wrong-course', courseId: 'eng', title: 'Module 1 Quiz', dueDate: '2026-12-10' },
    { id: 'bio-early', courseId: 'bio', title: 'Module 1:  Quiz', dueDate: '2026-12-03' },
    { id: 'bio-later', courseId: 'bio', title: 'Module  1 - Quiz', dueDate: '2026-12-10' },
  ];
  const state = workspace(tasks);
  assert.deepEqual(findGradeMatch(row(), state), { status: 'matched', taskId: 'bio-later', candidates: ['bio-later'], matchBy: 'due-date' });
  const ambiguous = findGradeMatch(row({ dueDate: null, dueAt: null }), state);
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.taskId, null);
  assert.deepEqual(ambiguous.candidates, ['bio-early', 'bio-later']);
  assert.equal(findGradeMatch(row({ title: 'Unrelated assignment' }), state).status, 'unmatched');
});

test('stable source and grade identities match renamed tasks without creating duplicates', () => {
  const state = workspace([
    { id: 'source-task', courseId: 'bio', title: 'A custom title', sourceKey: 'canvas:https://canvas.example.edu:event-assignment-1' },
    { id: 'grade-task', courseId: 'bio', title: 'My renamed quiz', gradeKey: row().gradeKey },
  ]);
  assert.equal(findGradeMatch(row({ sourceKey: state.tasks[0].sourceKey }), state).taskId, 'source-task');
  const match = findGradeMatch(row(), state);
  assert.equal(match.taskId, 'grade-task');
  assert.equal(match.matchBy, 'gradeKey');
});

test('grade wrapper validation enforces types and cannot forge submissions from unchecked metadata', () => {
  const checked = validateGradeImport(wrapper([row({
    submittedAt: 'not-a-date', submissionStatus: 'submitted', completed: 'true', submissionLate: 'true',
    dueAt: '2026-02-30T23:59:00Z', dueDate: '2026-02-30', sourceUrl: 'https://example.edu/feed/private.ics?token=secret',
    sourceKey: 'unsafe key', gradeKey: 'unsafe key',
  })])).assignments[0];
  assert.equal(checked.submittedAt, null);
  assert.equal(checked.dueAt, null);
  assert.equal(checked.dueDate, null);
  assert.equal(checked.completed, false);
  assert.equal(checked.submissionStatus, 'unconfirmed');
  assert.equal(checked.submissionLate, false);
  assert.equal(checked.sourceUrl, undefined);
  assert.equal(checked.sourceKey, undefined);
  assert.match(checked.gradeKey, /^grade:v1:/);
  assert.match(checked.issues.join(' '), /invalid.*cleared/);
  const submitted = validateGradeImport(wrapper([row({ submittedAt: '2026-12-11T09:00:00Z', submissionStatus: 'unconfirmed', submissionLate: false })])).assignments[0];
  assert.equal(submitted.submissionStatus, 'submitted');
  assert.equal(submitted.completed, true);
  assert.equal(submitted.submissionLate, true);
  assert.throws(() => validateGradeImport('{oops'), /valid JSON/);
  assert.throws(() => validateGradeImport({ ...wrapper([]), version: 2 }), /version 1/);
  assert.throws(() => validateGradeImport({ ...wrapper([]), timezone: 'Bad/Timezone' }), /valid timezone/);
  assert.throws(() => validateGradeImport(wrapper(Array.from({ length: 5001 }, () => row()))), /5,000/);
});

test('merge preserves planning inputs and source identity while removing planned blocks for completed work', () => {
  const existing = { id: 'saved', courseId: 'bio', title: 'My renamed quiz', module: 'Module 1', gradeKey: row().gradeKey,
    estimateMinutes: 90, availableAt: '2026-12-01T15:00:00Z', dueAt: '2026-12-11T06:59:00Z', dueDate: '2026-12-10', completed: false,
    sourceKey: 'canvas:https://canvas.example.edu:event-assignment-5', sourceUrl: 'https://canvas.example.edu/courses/10/assignments/5' };
  const input = workspace([existing], [
    { id: 'pinned', taskId: 'saved', status: 'planned', pinned: true },
    { id: 'history', taskId: 'saved', status: 'done' },
    { id: 'other', taskId: 'other-task', status: 'planned' },
  ]);
  const before = structuredClone(input);
  const result = applyGradeRecords(input, [row({ scoreText: '10 / 10', completed: true, submissionStatus: 'graded' })], { idFactory: ids() });
  assert.deepEqual(input, before);
  assert.equal(result.updated, 1);
  assert.equal(result.added, 0);
  const saved = result.state.tasks[0];
  assert.equal(saved.id, 'saved');
  assert.equal(saved.title, 'My renamed quiz');
  assert.equal(saved.estimateMinutes, 90);
  assert.equal(saved.availableAt, existing.availableAt);
  assert.equal(saved.sourceKey, existing.sourceKey);
  assert.equal(saved.sourceUrl, existing.sourceUrl);
  assert.equal(saved.submittedAt, null);
  assert.equal(saved.submissionStatus, 'graded');
  assert.equal(saved.completed, true);
  assert.deepEqual(result.state.blocks.map(b => b.id), ['history', 'other']);
});

test('older or null imported submissions do not wipe newer evidence or reopen completed tasks', () => {
  const existing = { id: 'saved', courseId: 'bio', title: 'Module 1 Quiz', gradeKey: row().gradeKey, completed: true,
    estimateMinutes: 75, submittedAt: '2026-12-09T22:00:00.000Z', submissionStatus: 'submitted', scoreText: '9 / 10', submissionLate: false };
  const older = row({ submittedAt: '2026-12-08T22:00:00.000Z', scoreText: '8 / 10', submissionStatus: 'submitted', completed: true });
  const first = applyGradeRecords(workspace([existing]), [older], { idFactory: ids() });
  assert.equal(first.state.tasks[0].submittedAt, existing.submittedAt);
  assert.equal(first.state.tasks[0].scoreText, '9 / 10');
  const missing = applyGradeRecords(first.state, [row({ submissionStatus: 'missing' })], { idFactory: ids() });
  assert.equal(missing.state.tasks[0].submittedAt, existing.submittedAt);
  assert.equal(missing.state.tasks[0].submissionStatus, 'submitted');
  assert.equal(missing.state.tasks[0].completed, true);
  const reopened = workspace([{ ...existing, completed: false }]);
  assert.equal(applyGradeRecords(reopened, [row()], { idFactory: ids() }).state.tasks[0].completed, false);
});

test('unchanged or older positive evidence preserves a manual reopen, while a newer submission can complete it', () => {
  const prior = { id: 'saved', courseId: 'bio', title: 'Module 1 Quiz', gradeKey: row().gradeKey, completed: false,
    submittedAt: '2026-12-09T22:00:00.000Z', submissionStatus: 'submitted', scoreText: '9 / 10', submissionLate: false };
  const same = row({ submittedAt: prior.submittedAt, submissionStatus: 'submitted', scoreText: prior.scoreText, completed: true });
  assert.equal(applyGradeRecords(workspace([prior]), [same], { idFactory: ids() }).state.tasks[0].completed, false);
  const older = { ...same, submittedAt: '2026-12-08T22:00:00.000Z' };
  assert.equal(applyGradeRecords(workspace([prior]), [older], { idFactory: ids() }).state.tasks[0].completed, false);
  const newer = { ...same, submittedAt: '2026-12-10T22:00:00.000Z' };
  assert.equal(applyGradeRecords(workspace([prior]), [newer], { idFactory: ids() }).state.tasks[0].completed, true);
  const gradeOnly = { ...prior, submittedAt: null, submissionStatus: 'graded' };
  const gradeRow = row({ submittedAt: null, submissionStatus: 'graded', scoreText: gradeOnly.scoreText, completed: true });
  assert.equal(applyGradeRecords(workspace([gradeOnly]), [gradeRow], { idFactory: ids() }).state.tasks[0].completed, false);
});

test('reimport is idempotent for new records and ambiguous matches are skipped', () => {
  const incoming = row({ completed: true, submissionStatus: 'graded', scoreText: '5 / 5' });
  const first = applyGradeRecords(workspace(), [incoming], { idFactory: ids() });
  assert.equal(first.added, 1);
  assert.equal(first.state.tasks[0].estimateMinutes, null);
  assert.equal(first.state.tasks[0].submittedAt, null);
  first.state.tasks[0].title = 'A personalized title';
  const again = applyGradeRecords(first.state, [incoming], { idFactory: ids() });
  assert.equal(again.added, 0);
  assert.equal(again.updated, 1);
  assert.equal(again.state.tasks.length, 1);
  const ambiguousState = workspace([{ id: 'a', courseId: 'bio', title: incoming.title }, { id: 'b', courseId: 'bio', title: incoming.title }]);
  const ambiguous = applyGradeRecords(ambiguousState, [incoming], { idFactory: ids() });
  assert.equal(ambiguous.skipped, 1);
  assert.equal(ambiguous.updated, 0);
  assert.equal(ambiguous.state.tasks.length, 2);
});

test('merge caps are atomic and do not mutate the original workspace', () => {
  const full = workspace(Array.from({ length: 5000 }, (_, i) => ({ id: `old-${i}`, courseId: 'bio', title: `Existing ${i}` })));
  assert.throws(() => applyGradeRecords(full, [row()], { idFactory: ids() }), /5,000 assignments/);
  assert.equal(full.tasks.length, 5000);
  const hundredCourses = { ...workspace(), courses: Array.from({ length: 100 }, (_, i) => ({ id: `course-${i}`, name: `Subject ${i}` })) };
  assert.throws(() => applyGradeRecords(hundredCourses, [row()], { idFactory: ids() }), /100 courses/);
  assert.equal(hundredCourses.courses.length, 100);
});
