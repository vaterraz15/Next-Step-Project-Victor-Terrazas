import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPlanningSetup, expandRoutines, normalizeCourseCode, sanitizeRoutine, validatePlanningSetup, weeklyCapacity } from '../dist/lib/routines.mjs';
import { localDateKey, minutesBetween, zonedDateTime } from '../dist/lib/dates.mjs';

const TZ = 'America/Phoenix';
const WEEK = '2027-01-04';
const at = (date, time, timezone = TZ) => zonedDateTime(date, time, timezone);
const routine = (extra = {}) => ({ id: 'commitment-a', title: 'Recurring appointment', kind: 'personal',
  days: [1], start: '10:00', end: '11:00', enabled: true, ...extra });
const setup = (extra = {}) => ({ type: 'nextstep-planning-setup', version: 1, timezone: TZ,
  routines: [routine()], availability: { 1: [{ start: '09:00', end: '13:00' }] },
  dailyMaxByDay: { 1: 180 }, weeklyTargets: [{ course: 'PHY 101', minutes: 240 }], ...extra });
const capacity = (extra = {}) => weeklyCapacity({ weekStart: WEEK, routines: [], events: [],
  ...extra, prefs: { timezone: TZ, sessionMinutes: 60, minBlockMinutes: 15, breakMinutes: 15,
    dailyMaxMinutes: 720, availability: { 1: [{ start: '09:00', end: '13:00' }] }, ...extra.prefs } });

test('routine validation preserves disabled/empty schedules, strips extra fields, and omits absent dates', () => {
  const input = routine({ enabled: false, days: [], ignored: 'not saved' });
  const original = structuredClone(input);
  assert.deepEqual(sanitizeRoutine(input), { id: 'commitment-a', title: 'Recurring appointment', kind: 'personal',
    days: [], start: '10:00', end: '11:00', enabled: false });
  assert.deepEqual(input, original);
  assert.deepEqual(sanitizeRoutine(routine({ days: [4, 1, 4, 2], enabled: undefined })).days, [1, 2, 4]);
  assert.equal(sanitizeRoutine(routine({ enabled: undefined })).enabled, true);
  assert.equal(Object.hasOwn(sanitizeRoutine(routine()), 'startDate'), false);
});

test('routine validation rejects invalid clock, date, type, weekday, and overnight values', () => {
  for (const change of [
    { start: '9:00' }, { start: '24:00' }, { end: '24:01' }, { start: '11:00', end: '11:00' },
    { start: '23:00', end: '02:00' }, { startDate: '2027-02-29' }, { endDate: null },
    { startDate: '2027-03-01', endDate: '2027-02-28' }, { days: [7] }, { days: ['1'] },
    { enabled: 'false' }, { kind: 'meeting' }, { title: '' }, { id: '' },
  ]) assert.throws(() => sanitizeRoutine(routine(change)), undefined, JSON.stringify(change));
  const midnight = sanitizeRoutine(routine({ start: '15:00', end: '24:00' }));
  assert.equal(midnight.end, '24:00');
});

test('expansion applies weekdays, enabled state, inclusive bounds, and stable identity without mutation', () => {
  const list = [routine({ days: [1, 2, 3, 4, 5], startDate: '2027-01-05', endDate: '2027-01-07' }),
    routine({ id: 'disabled', enabled: false }), routine({ id: 'no-days', days: [] })];
  const original = structuredClone(list);
  const events = expandRoutines(list, { startDate: WEEK, days: 14, timezone: TZ });
  assert.equal(events.length, 3);
  assert.deepEqual(events.map(event => localDateKey(event.start, TZ)), ['2027-01-05', '2027-01-06', '2027-01-07']);
  for (const event of events) {
    assert.equal(event.sourceId, 'routine');
    assert.equal(event.routineId, 'commitment-a');
    assert.equal(event.kind, 'personal');
    assert.equal(event.allDay, false);
    assert.equal(event.transparent, false);
    assert.equal(event.uid, event.id);
    assert.equal(minutesBetween(event.start, event.end), 60);
  }
  assert.deepEqual(expandRoutines(list, { startDate: '2027-01-06', days: 1, timezone: TZ }), [events[1]]);
  assert.deepEqual(list, original);
  assert.deepEqual(expandRoutines(list, { startDate: WEEK, days: 0, timezone: TZ }), []);
});

test('excluding one occurrence keeps the rest of the series and frees only that date', () => {
  const original = [routine({ start: '09:00', end: '10:00' })];
  const excluded = [routine({ start: '09:00', end: '10:00', excludedDates: [WEEK] })];
  const before = expandRoutines(original, { startDate: WEEK, days: 15, timezone: TZ });
  const after = expandRoutines(excluded, { startDate: WEEK, days: 15, timezone: TZ });
  assert.equal(before.length, 3);
  assert.deepEqual(after, before.slice(1), 'other occurrences retain their IDs and exact times');
  const prefs = { availability: { 1: [{ start: '09:00', end: '10:00' }] }, breakMinutes: 0 };
  assert.equal(capacity({ routines: original, prefs }).usableMinutes, 0);
  assert.equal(capacity({ routines: excluded, prefs }).usableMinutes, 60);
  assert.equal(capacity({ weekStart: '2027-01-11', routines: excluded, prefs }).usableMinutes, 0);
  assert.deepEqual(excluded[0].excludedDates, [WEEK]);
});

test('routine exclusions normalize unique real dates and reject oversized or malformed lists', () => {
  assert.deepEqual(sanitizeRoutine(routine({ excludedDates: ['2028-02-29', '2027-01-04', '2028-02-29'] })).excludedDates,
    ['2027-01-04', '2028-02-29']);
  assert.deepEqual(sanitizeRoutine(routine({ excludedDates: [] })).excludedDates, []);
  assert.equal(Object.hasOwn(sanitizeRoutine(routine()), 'excludedDates'), false);
  for (const excludedDates of [null, {}, '2027-01-04', ['2027-02-29'], ['2027-04-31'], ['2027-01-04T10:00:00Z'], [20270104]]) {
    assert.throws(() => sanitizeRoutine(routine({ excludedDates })));
  }
  assert.throws(() => sanitizeRoutine(routine({ excludedDates: Array(1001).fill(WEEK) })), /1,000/);
});

test('planning setup round trips exclusions and applies them using the local occurrence date', () => {
  const input = setup({ routines: [routine({ start: '23:00', end: '24:00', excludedDates: [WEEK] })] });
  const checked = validatePlanningSetup(JSON.parse(JSON.stringify(input)));
  const applied = applyPlanningSetup({ courses: [{ id: 'course', name: 'PHY 101' }], prefs: { timezone: TZ } }, checked).state;
  assert.deepEqual(applied.routines[0].excludedDates, [WEEK]);
  assert.deepEqual(expandRoutines(applied.routines, { startDate: WEEK, days: 1, timezone: TZ }), []);
  const next = expandRoutines(applied.routines, { startDate: '2027-01-11', days: 1, timezone: TZ });
  assert.equal(next.length, 1);
  assert.equal(next[0].start, at('2027-01-11', '23:00'));
  assert.equal(next[0].end, at('2027-01-12', '00:00'));
});

test('expansion rejects duplicate identities and bounded/invalid inputs', () => {
  assert.throws(() => expandRoutines([routine(), routine()], { startDate: WEEK }), /duplicate routine/i);
  assert.throws(() => expandRoutines(Array.from({ length: 101 }, (_, index) => routine({ id: String(index) })), { startDate: WEEK }), /100/);
  assert.throws(() => expandRoutines([], { startDate: WEEK, days: 367 }), /366/);
  assert.throws(() => expandRoutines([], { startDate: '2027-02-30' }), /real/);
  assert.throws(() => expandRoutines([], { startDate: WEEK, timezone: 'Invalid/Zone' }), /timezone/i);
});

test('routine wall time survives DST and 24:00 ends on the following local date', () => {
  const timezone = 'America/New_York';
  const events = expandRoutines([routine({ days: [0], start: '09:00', end: '10:00' })], { startDate: '2026-03-01', days: 8, timezone });
  assert.equal(events[0].start, '2026-03-01T14:00:00.000Z');
  assert.equal(events[1].start, '2026-03-08T13:00:00.000Z');
  const endOfDay = expandRoutines([routine({ start: '15:00', end: '24:00' })], { startDate: WEEK, days: 1, timezone: TZ });
  assert.equal(endOfDay[0].end, at('2027-01-05', '00:00'));
  assert.equal(minutesBetween(endOfDay[0].start, endOfDay[0].end), 540);
  assert.throws(() => expandRoutines([routine({ days: [0], start: '02:30', end: '03:00' })],
    { startDate: '2026-03-08', days: 1, timezone }), /clock change/);
});

test('planning setup normalizes known fields and allows zero targets and daily opt-outs', () => {
  const input = setup({ dailyMaxByDay: { 0: 0, 6: 420 }, weeklyTargets: [{ course: ' PHY-101 ', minutes: 0 }],
    label: ' My plan ', notes: [' Keep one flexible afternoon '], ignored: true,
    availability: { 6: [{ start: '15:00', end: '24:00' }] } });
  const original = structuredClone(input);
  const result = validatePlanningSetup(input);
  assert.equal(result.label, 'My plan');
  assert.deepEqual(result.notes, ['Keep one flexible afternoon']);
  assert.deepEqual(result.weeklyTargets, [{ course: 'PHY-101', minutes: 0 }]);
  assert.deepEqual(result.availability[1], []);
  assert.equal(result.availability[6][0].end, '24:00');
  assert.deepEqual(result.dailyMaxByDay, { 0: 0, 6: 420 });
  assert.equal(Object.hasOwn(result, 'ignored'), false);
  assert.deepEqual(input, original);
  assert.equal(normalizeCourseCode('Introduction to physics (PHY 101)'), 'PHY101');
  assert.equal(normalizeCourseCode('phy-101'), 'PHY101');
});

test('planning setup rejects invalid versions, limits, duplicate targets, windows, and unsupported zones', () => {
  for (const change of [
    { type: 'backup' }, { version: 2 }, { timezone: 'No/Timezone' }, { routines: null },
    { dailyMaxByDay: { 1: 721 } }, { dailyMaxByDay: { 1: '180' } }, { dailyMaxByDay: { 1: -1 } },
    { dailyMaxByDay: { 7: 60 } }, { availability: { 1: [{ start: '22:00', end: '02:00' }] } },
    { availability: { 1: [{ start: '09:00', end: '09:00' }] } }, { availability: { monday: [] } },
    { weeklyTargets: [{ course: 'PHY101', minutes: 60 }, { course: 'PHY 101', minutes: 90 }] },
    { weeklyTargets: [{ course: 'PHY101', minutes: Infinity }] }, { notes: 'a note' },
  ]) assert.throws(() => validatePlanningSetup(setup(change)), undefined, JSON.stringify(change));
});

test('applying a setup replaces routines and preferences while retaining task, calendar, and history data', () => {
  const state = { courses: [{ id: 'course-a', name: 'PHY101: Physics', color: 'blue', weeklyTargetMinutes: 15 },
    { id: 'course-b', name: 'MAT202', weeklyTargetMinutes: 90 }],
  routines: [routine({ id: 'old' })], prefs: { timezone: 'UTC', sessionMinutes: 45, autoPlan: true, dailyMaxByDay: { 5: 200 } },
  tasks: [{ id: 'task', completed: true, estimateMinutes: 80, sourceKey: 'source-key', gradeStatus: 'submitted' }],
  events: [{ id: 'event', sourceId: 'import' }], blocks: [{ id: 'done', status: 'done' }, { id: 'pinned', pinned: true }],
  sources: [{ id: 'import' }], history: [{ note: 'Kept intact' }] };
  const original = structuredClone(state);
  const result = applyPlanningSetup(state, setup({ weeklyTargets: [{ course: 'phy 101', minutes: 0 }, { course: 'BIO303', minutes: 120 }] }));
  assert.deepEqual(state, original);
  assert.equal(result.state.courses[0].weeklyTargetMinutes, 0);
  assert.equal(result.state.courses[1].weeklyTargetMinutes, 90);
  assert.equal(result.state.courses.length, 2);
  assert.equal(result.state.routines[0].id, 'commitment-a');
  assert.deepEqual(result.state.prefs.dailyMaxByDay, { 1: 180 });
  assert.equal(result.state.prefs.sessionMinutes, 45);
  assert.equal(result.state.prefs.autoPlan, true);
  for (const key of ['tasks', 'events', 'blocks', 'sources', 'history']) assert.deepEqual(result.state[key], original[key]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /BIO303/);
  result.state.tasks[0].completed = false;
  assert.equal(state.tasks[0].completed, true);
});

test('ambiguous course target matches reject the entire setup without altering state', () => {
  const state = { courses: [{ id: 'a', name: 'PHY101 morning' }, { id: 'b', name: 'PHY 101 evening' }],
    routines: [routine({ id: 'original' })], prefs: { timezone: 'UTC' } };
  const original = structuredClone(state);
  assert.throws(() => applyPlanningSetup(state, setup()), /more than one course/);
  assert.deepEqual(state, original);
});

test('capacity merges study windows and overlapping commitments and ignores transparent/outside events', () => {
  const input = { routines: [routine()], events: [
    { id: 'overlap', start: at(WEEK, '10:30'), end: at(WEEK, '11:30') },
    { id: 'transparent', start: at(WEEK, '09:00'), end: at(WEEK, '14:00'), transparent: true },
    { id: 'outside', start: at(WEEK, '15:00'), end: at(WEEK, '18:00') },
  ], prefs: { availability: { 1: [{ start: '09:00', end: '12:00' }, { start: '11:00', end: '14:00' }] } } };
  const original = structuredClone(input);
  const result = capacity(input);
  assert.deepEqual(result.byDay[0], { date: WEEK, windowMinutes: 300, busyMinutes: 90, availableMinutes: 210, usableMinutes: 180 });
  assert.equal(result.availableMinutes, 210);
  assert.equal(result.usableMinutes, 180);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(input, original);
});

test('capacity includes break remainder across short interruptions and does not charge a final break', () => {
  const result = capacity({ events: [{ id: 'short-call', start: at(WEEK, '10:00'), end: at(WEEK, '10:05') }],
    prefs: { availability: { 1: [{ start: '09:00', end: '11:00' }] } } });
  assert.equal(result.availableMinutes, 115);
  assert.equal(result.usableMinutes, 105);
  assert.equal(capacity({ prefs: { availability: { 1: [{ start: '09:00', end: '10:00' }] } } }).usableMinutes, 60);
});

test('capacity respects per-day zero/partial caps, default fallback, and minimum fragments', () => {
  const result = capacity({ prefs: { dailyMaxMinutes: 120, dailyMaxByDay: { 1: 0, 2: 75 }, availability: {
    1: [{ start: '09:00', end: '13:00' }], 2: [{ start: '09:00', end: '13:00' }], 3: [{ start: '09:00', end: '13:00' }],
    4: [{ start: '09:00', end: '09:10' }],
  } } });
  assert.deepEqual(result.byDay.slice(0, 4).map(day => day.usableMinutes), [0, 75, 120, 0]);
  assert.equal(result.availableMinutes, 730);
  assert.equal(result.usableMinutes, 195);
});

test('all-day and overnight busy events reduce only their intersection with study windows', () => {
  const result = capacity({ events: [
    { id: 'overnight', start: at('2027-01-03', '23:00'), end: at(WEEK, '10:00') },
    { id: 'all-day', allDay: true, start: at('2027-01-05', '00:00'), end: at('2027-01-06', '00:00') },
  ], prefs: { breakMinutes: 0, availability: { 1: [{ start: '09:00', end: '12:00' }], 2: [{ start: '09:00', end: '12:00' }] } } });
  assert.equal(result.byDay[0].busyMinutes, 60);
  assert.equal(result.byDay[0].usableMinutes, 120);
  assert.equal(result.byDay[1].busyMinutes, 180);
  assert.equal(result.byDay[1].usableMinutes, 0);
});

test('capacity uses actual timezone elapsed time across DST transitions and legacy overnight windows', () => {
  const prefs = { timezone: 'America/New_York', breakMinutes: 0, availability: { 0: [{ start: '01:00', end: '04:00' }] } };
  assert.equal(capacity({ weekStart: '2026-03-02', prefs }).availableMinutes, 120);
  assert.equal(capacity({ weekStart: '2026-10-26', prefs }).availableMinutes, 240);
  const overnight = capacity({ prefs: { breakMinutes: 0, availability: { 0: [{ start: '23:00', end: '01:00' }] } } });
  assert.equal(overnight.byDay[0].availableMinutes, 60);
  assert.equal(overnight.byDay[6].availableMinutes, 60);
  assert.equal(overnight.usableMinutes, 120);
});

test('capacity reports routine overlaps once without double-counting or warning for touching boundaries', () => {
  const result = capacity({ routines: [routine({ days: [1, 2] }),
    routine({ id: 'second', title: 'Second commitment', days: [1, 2], start: '10:30', end: '11:30' }),
    routine({ id: 'third', title: 'Later commitment', days: [1, 2], start: '11:30', end: '12:00' }),
  ], prefs: { breakMinutes: 0 } });
  assert.equal(result.byDay[0].busyMinutes, 120);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /shared time is counted only once/);
});

test('capacity explicitly warns when invalid events or preferences cannot be used', () => {
  const result = capacity({ events: [{ id: 'bad', start: '2027-01-04T09:00:00', end: '2027-01-04T10:00:00' }],
    prefs: { dailyMaxByDay: { 1: -1 }, breakMinutes: -5 } });
  assert.equal(result.warnings.length, 3);
  assert.ok(result.warnings.some(warning => /invalid times/.test(warning)));
  assert.ok(result.warnings.some(warning => /Invalid daily limit/.test(warning)));
  assert.ok(result.warnings.some(warning => /Invalid breakMinutes/.test(warning)));
});
