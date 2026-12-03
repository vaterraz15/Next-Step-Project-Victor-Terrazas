import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, intervalsOverlap } from '../dist/lib/planner.mjs';
import { addDays, localDateKey, zonedDateTime, startOfWeek, minutesBetween, formatDate } from '../dist/lib/dates.mjs';

const TZ = 'America/Phoenix';
const at = (date, time, tz = TZ) => zonedDateTime(date, time, tz);
const availability = windows => Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, windows]));
const basePrefs = {
  timezone: TZ,
  availability: { 0: [], 1: [{ start: '19:00', end: '22:00' }], 2: [{ start: '19:00', end: '22:00' }],
    3: [{ start: '19:00', end: '22:00' }], 4: [{ start: '19:00', end: '22:00' }], 5: [{ start: '19:00', end: '22:00' }], 6: [] },
  sessionMinutes: 60, minBlockMinutes: 15, breakMinutes: 15, dailyMaxMinutes: 180,
  finishEarlyHours: 24, horizonDays: 7, planStart: '2026-11-30',
};
const task = (id, extra = {}) => ({ id, title: `Task ${id}`, courseId: 'course-1', module: '1',
  estimateMinutes: 60, dueAt: at('2026-12-07', '23:59'), availableAt: null, completed: false, ...extra });
const plan = ({ tasks = [task('one')], events = [], routines = [], blocks = [], prefs = {}, nowISO = at('2026-11-30', '09:00') } = {}) =>
  buildPlan({ tasks, events, routines, blocks, prefs: { ...basePrefs, ...prefs }, nowISO });
const total = blocks => blocks.reduce((sum, block) => sum + minutesBetween(block.start, block.end), 0);
function assertConflictFree(blocks, events = []) {
  for (let i = 0; i < blocks.length; i++) {
    for (const other of blocks.slice(i + 1)) {
      assert.equal(intervalsOverlap(blocks[i].start, blocks[i].end, other.start, other.end), false, 'study blocks overlap');
    }
    for (const event of events.filter(event => !event.transparent)) {
      assert.equal(intervalsOverlap(blocks[i].start, blocks[i].end, event.start, event.end), false, 'study overlaps busy time');
    }
  }
}

test('calendar helpers use explicit zones, Monday weeks, and real calendar days', () => {
  assert.equal(localDateKey('2026-12-01T02:00:00Z', TZ), '2026-11-30');
  assert.equal(localDateKey('2026-12-01T02:00:00Z', 'Asia/Tokyo'), '2026-12-01');
  assert.equal(localDateKey('2026-12-01', TZ), '2026-12-01');
  assert.equal(at('2026-11-30', '19:00'), '2026-12-01T02:00:00.000Z');
  assert.equal(at('2026-11-30', '19:00:37.125'), '2026-12-01T02:00:37.125Z');
  assert.equal(at('2026-11-30', '24:00'), '2026-12-01T07:00:00.000Z');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(startOfWeek('2026-12-06'), '2026-11-30');
  assert.equal(formatDate('2026-11-30'), 'Nov 30');
  assert.throws(() => at('2026-02-30', '12:00'), RangeError);
  assert.throws(() => at('2026-11-30', '24:01'), RangeError);
  assert.throws(() => localDateKey('2026-11-30T19:00:00', TZ), RangeError);
});

test('DST conversion handles spring gaps, fall overlaps, and half-hour transitions', () => {
  const ny = 'America/New_York';
  assert.equal(at('2026-03-08', '01:30', ny), '2026-03-08T06:30:00.000Z');
  assert.equal(at('2026-03-08', '02:30', ny), '2026-03-08T07:30:00.000Z');
  assert.equal(at('2026-03-08', '03:30', ny), '2026-03-08T07:30:00.000Z');
  assert.equal(at('2026-11-01', '01:30', ny), '2026-11-01T05:30:00.000Z');
  assert.equal(at('2026-11-01', '02:30', ny), '2026-11-01T07:30:00.000Z');
  assert.equal(at('2026-10-04', '02:15', 'Australia/Lord_Howe'), '2026-10-03T15:45:00.000Z');
  assert.equal(at('2026-04-05', '01:45', 'Australia/Lord_Howe'), '2026-04-04T14:45:00.000Z');
});

test('deterministic generation replaces unpinned plans without mutating input', () => {
  const input = { tasks: [task('one')], events: [], blocks: [
    { id: 'old-plan', taskId: 'one', start: at('2026-12-01', '19:00'), end: at('2026-12-01', '20:00'), status: 'planned', pinned: false },
  ], prefs: { ...basePrefs }, nowISO: at('2026-11-30', '09:00') };
  const original = structuredClone(input);
  const result = buildPlan(input);
  assert.deepEqual(result, buildPlan(input));
  assert.deepEqual(input, original);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0].start, at('2026-11-30', '19:00'));
  assert.equal(result.blocks.some(block => block.id === 'old-plan'), false);
  assert.deepEqual(result.stats, { scheduledMinutes: 60, taskCount: 1, blockCount: 1 });
});

test('busy meetings are excluded, transparent events do not block, and deadlines win', () => {
  const events = [
    { id: 'meeting', title: 'Meeting', start: at('2026-11-30', '19:00'), end: at('2026-11-30', '20:00') },
    { id: 'transparent', title: 'Reminder', start: at('2026-11-30', '20:00'), end: at('2026-11-30', '22:00'), transparent: true },
  ];
  const result = plan({ tasks: [task('later'), task('urgent', { dueAt: at('2026-12-02', '22:00') })], events });
  assertConflictFree(result.blocks, events);
  assert.equal(result.blocks[0].taskId, 'urgent');
  assert.equal(result.blocks[0].start, at('2026-11-30', '20:00'));
  assert.equal(total(result.blocks), 120);
  assert.equal(result.unscheduled.length, 0);
});

test('weekday availability, overnight busy events, and all-day events are respected', () => {
  const events = [
    { id: 'late', title: 'Overnight shift', start: at('2026-11-29', '23:00'), end: at('2026-11-30', '20:30') },
    { id: 'all-day', title: 'Away', allDay: true, start: at('2026-12-01', '00:00'), end: at('2026-12-02', '00:00') },
  ];
  const result = plan({ tasks: [task('long', { estimateMinutes: 240 })], events });
  assertConflictFree(result.blocks, events);
  assert.equal(result.blocks[0].start, at('2026-11-30', '20:30'));
  assert.equal(result.blocks.some(block => localDateKey(block.start, TZ) === '2026-12-01'), false);
  for (const block of result.blocks) {
    const key = localDateKey(block.start, TZ);
    const day = new Date(`${key}T12:00:00Z`).getUTCDay();
    assert.ok(day >= 1 && day <= 5);
    assert.ok(Date.parse(block.start) >= Date.parse(at(key, '19:00')));
    assert.ok(Date.parse(block.end) <= Date.parse(at(key, '22:00')));
  }
});

test('release times, now, and an elapsed-hour deadline buffer constrain sessions', () => {
  const nowISO = at('2026-11-30', '19:37:41');
  const result = plan({ nowISO, prefs: { horizonDays: 1 }, tasks: [
    task('released', { estimateMinutes: 180, availableAt: at('2026-11-30', '20:00'), dueAt: at('2026-12-01', '21:30') }),
    task('finished', { completed: true }),
    task('expired', { dueAt: at('2026-11-30', '18:00') }),
  ] });
  assert.ok(result.blocks.every(block => block.taskId === 'released'));
  assert.equal(result.blocks[0].start, at('2026-11-30', '20:00'));
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(nowISO)));
  assert.ok(result.blocks.every(block => Date.parse(block.end) <= Date.parse(at('2026-11-30', '21:30'))));
  assert.equal(total(result.blocks), 75);
  assert.equal(result.unscheduled.find(item => item.taskId === 'released').minutes, 105);
  assert.match(result.unscheduled.find(item => item.taskId === 'expired').reason, /deadline has passed/i);
});

test('long assignments use focus sessions and breaks without exceeding the daily limit', () => {
  const result = plan({ prefs: { availability: availability([{ start: '09:00', end: '22:00' }]), dailyMaxMinutes: 90 },
    tasks: [task('large', { estimateMinutes: 200 })] });
  assert.equal(total(result.blocks), 200);
  const byDate = new Map();
  for (const block of result.blocks) {
    const key = localDateKey(block.start, TZ);
    byDate.set(key, (byDate.get(key) || 0) + minutesBetween(block.start, block.end));
    assert.ok(minutesBetween(block.start, block.end) <= 60);
  }
  assert.ok([...byDate.values()].every(minutes => minutes <= 90));
  for (let i = 1; i < result.blocks.length; i++) {
    assert.ok(minutesBetween(result.blocks[i - 1].end, result.blocks[i].start) >= 15);
  }
  assert.equal(result.unscheduled.length, 0);
});

test('small final remainders preserve the exact estimate without sub-five-minute blocks', () => {
  const result = plan({ tasks: [task('awkward', { estimateMinutes: 62 })] });
  assert.deepEqual(result.blocks.map(block => minutesBetween(block.start, block.end)), [57, 5]);
  assert.equal(total(result.blocks), 62);
  assert.equal(result.unscheduled.length, 0);
  const tiny = plan({ tasks: [task('tiny', { estimateMinutes: 3 })] });
  assert.equal(tiny.blocks.length, 0);
  assert.equal(tiny.unscheduled[0].minutes, 3);
});

test('done and pinned time is preserved, deducted, and charged to daily capacity', () => {
  const blocks = [
    { id: 'done', taskId: 'one', start: at('2026-11-30', '09:00'), end: at('2026-11-30', '09:30'), status: 'done', pinned: false },
    { id: 'pinned', taskId: 'one', start: at('2026-11-30', '20:00'), end: at('2026-11-30', '20:30'), status: 'planned', pinned: true },
  ];
  const result = plan({ blocks, nowISO: at('2026-11-30', '10:00'), prefs: { dailyMaxMinutes: 90 },
    tasks: [task('one', { estimateMinutes: 120 })] });
  assert.deepEqual(result.blocks.find(block => block.id === 'done'), blocks[0]);
  assert.deepEqual(result.blocks.find(block => block.id === 'pinned'), blocks[1]);
  assert.equal(result.stats.scheduledMinutes, 60);
  assert.equal(total(result.blocks), 120);
  assert.equal(total(result.blocks.filter(block => localDateKey(block.start, TZ) === '2026-11-30')), 90);
  assertConflictFree(result.blocks);
  assert.ok(result.blocks.filter(block => !['done', 'pinned'].includes(block.id)).every(block =>
    !intervalsOverlap(block.start, block.end, at('2026-11-30', '19:45'), at('2026-11-30', '20:45'))));
});

test('pinned conflicts survive with a warning and do not create more conflicts', () => {
  const blocks = [{ id: 'pin', taskId: 'one', start: at('2026-11-30', '19:00'), end: at('2026-11-30', '20:00'), status: 'planned', pinned: true }];
  const events = [{ id: 'meeting', title: 'Meeting', start: at('2026-11-30', '19:30'), end: at('2026-11-30', '20:30') }];
  const result = plan({ blocks, events, tasks: [task('one', { estimateMinutes: 120 })] });
  assert.equal(result.blocks.find(block => block.id === 'pin').start, blocks[0].start);
  assert.ok(result.warnings.some(warning => /overlaps a busy calendar event/i.test(warning)));
  assertConflictFree(result.blocks.filter(block => block.id !== 'pin'), events);
  assert.equal(result.stats.scheduledMinutes, 60);
});

test('existing done/pinned conflicts and fully covered tasks with missing deadlines remain visible', () => {
  const blocks = [
    { id: 'recorded', taskId: 'one', start: at('2026-11-30', '19:00'), end: at('2026-11-30', '19:30'), status: 'done', pinned: false },
    { id: 'pin', taskId: 'one', start: at('2026-11-30', '19:15'), end: at('2026-11-30', '19:45'), status: 'planned', pinned: true },
  ];
  const result = plan({ blocks, tasks: [task('one', { dueAt: null })] });
  assert.equal(result.blocks.length, 2);
  assert.equal(result.stats.scheduledMinutes, 0);
  assert.ok(result.warnings.some(warning => /retained blocks.*overlap/i.test(warning)));
  assert.ok(result.warnings.some(warning => /still needs a valid deadline/i.test(warning)));
});

test('missing metadata and impossible workload are reported without inventing totals', () => {
  const result = plan({ prefs: { horizonDays: 1, availability: availability([{ start: '19:00', end: '20:00' }]) }, tasks: [
    task('missing-estimate', { estimateMinutes: null }), task('missing-deadline', { dueAt: null }),
    task('too-large', { estimateMinutes: 300 }),
  ] });
  assert.equal(result.unscheduled.find(item => item.taskId === 'missing-estimate').minutes, null);
  assert.equal(result.unscheduled.find(item => item.taskId === 'missing-deadline').minutes, 60);
  assert.equal(result.unscheduled.find(item => item.taskId === 'too-large').minutes, 240);
  assert.equal(result.stats.scheduledMinutes, 60);
});

test('daily caps and windows follow the chosen timezone across a DST change', () => {
  const tz = 'America/New_York';
  const result = plan({ nowISO: at('2026-03-07', '12:00', tz), prefs: {
    timezone: tz, planStart: '2026-03-08', horizonDays: 2, finishEarlyHours: 0,
    availability: availability([{ start: '00:00', end: '04:00' }]),
    dailyMaxMinutes: 180, sessionMinutes: 60, breakMinutes: 0,
  }, tasks: [task('dst', { estimateMinutes: 240, dueAt: at('2026-03-10', '04:00', tz) })] });
  const sunday = result.blocks.filter(block => localDateKey(block.start, tz) === '2026-03-08');
  const monday = result.blocks.filter(block => localDateKey(block.start, tz) === '2026-03-09');
  assert.equal(total(sunday), 180); // 00:00 to 04:00 is only three elapsed hours.
  assert.equal(total(monday), 60);
  assert.ok(sunday.every(block => Date.parse(block.end) <= Date.parse(at('2026-03-08', '04:00', tz))));
  assertConflictFree(result.blocks);
});

test('overnight availability carries into the next day without bypassing daily caps', () => {
  const result = plan({ nowISO: at('2026-11-30', '20:00'), prefs: {
    availability: { 1: [{ start: '22:00', end: '02:00' }] }, horizonDays: 2,
    finishEarlyHours: 0, breakMinutes: 0, dailyMaxMinutes: 90,
  }, tasks: [task('night', { estimateMinutes: 180 })] });
  assert.equal(total(result.blocks), 180);
  assert.equal(total(result.blocks.filter(block => localDateKey(block.start, TZ) === '2026-11-30')), 90);
  assert.equal(total(result.blocks.filter(block => localDateKey(block.start, TZ) === '2026-12-01')), 90);
  assert.ok(result.blocks.every(block => Date.parse(block.start) >= Date.parse(at('2026-11-30', '22:00')) &&
    Date.parse(block.end) <= Date.parse(at('2026-12-01', '02:00'))));
});

test('half-open overlap boundaries and invalid offset-free inputs are explicit', () => {
  assert.equal(intervalsOverlap(at('2026-11-30', '19:00'), at('2026-11-30', '20:00'), at('2026-11-30', '20:00'), at('2026-11-30', '21:00')), false);
  assert.equal(intervalsOverlap(at('2026-11-30', '19:00'), at('2026-11-30', '20:01'), at('2026-11-30', '20:00'), at('2026-11-30', '21:00')), true);
  assert.throws(() => plan({ nowISO: '2026-11-30T12:00:00' }), /timezone offset/i);
});

test('recurring work, Wednesday class and commuting reserve time through the planning horizon', () => {
  const routines = [
    { id: 'work', title: 'Work', kind: 'work', days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', enabled: true },
    { id: 'to-class', title: 'Commute to class', kind: 'commute', days: [3], start: '18:00', end: '19:00', enabled: true },
    { id: 'class', title: 'Evening class', kind: 'class', days: [3], start: '19:00', end: '21:00', enabled: true },
    { id: 'home', title: 'Commute home', kind: 'commute', days: [3], start: '21:00', end: '21:30', enabled: true },
  ];
  const original = structuredClone(routines);
  const result = plan({ routines, prefs: { horizonDays: 3, finishEarlyHours: 0, breakMinutes: 0,
    availability: availability([{ start: '09:00', end: '22:00' }]) }, tasks: [task('large', { estimateMinutes: 600 })] });
  assert.deepEqual(routines, original);
  assert.equal(total(result.blocks), 390);
  assert.equal(result.unscheduled[0].minutes, 210);
  const wednesday = result.blocks.filter(block => localDateKey(block.start, TZ) === '2026-12-02');
  assert.equal(wednesday.length, 1);
  assert.equal(wednesday[0].start, at('2026-12-02', '21:30'));
  assert.equal(wednesday[0].end, at('2026-12-02', '22:00'));
  for (const block of result.blocks) {
    const date = localDateKey(block.start, TZ);
    assert.ok(Date.parse(block.start) >= Date.parse(at(date, '18:00')));
    assert.ok(Date.parse(block.end) <= Date.parse(at(date, '22:00')));
  }
  assertConflictFree(result.blocks);
});

test('weekend daily overrides allow six hours while weekday budgets remain three hours', () => {
  const input = { nowISO: at('2026-12-04', '08:00'), prefs: {
    planStart: '2026-12-04', horizonDays: 3, finishEarlyHours: 0,
    availability: availability([{ start: '09:00', end: '22:00' }]),
    dailyMaxMinutes: 180, dailyMaxByDay: { 6: 360, 0: 360 },
  }, tasks: [task('weekend', { estimateMinutes: 900, dueAt: at('2026-12-07', '23:59') })] };
  const result = plan(input);
  for (const [date, expected] of [['2026-12-04', 180], ['2026-12-05', 360], ['2026-12-06', 360]]) {
    const blocks = result.blocks.filter(block => localDateKey(block.start, TZ) === date);
    assert.equal(total(blocks), expected);
    assert.ok(blocks.every(block => Date.parse(block.end) <= Date.parse(at(date, '22:00'))));
  }
  assert.equal(result.unscheduled.length, 0);
  assertConflictFree(result.blocks);
  const limitedWindow = plan({ ...input, prefs: { ...input.prefs, breakMinutes: 0,
    availability: availability([{ start: '19:00', end: '22:00' }]) } });
  assert.equal(total(limitedWindow.blocks), 540, 'a larger cap never extends study availability');
  assert.ok(limitedWindow.blocks.every(block => Date.parse(block.end) <= Date.parse(at(localDateKey(block.start, TZ), '22:00'))));
});

test('zero per-day limits disable study and retained course blocks consume the selected daily budget', () => {
  const retained = { id: 'course-session', taskId: null, kind: 'course-study', courseId: 'course-1',
    title: 'Course study', weekStart: '2026-11-30', start: at('2026-12-05', '09:00'), end: at('2026-12-05', '13:00'), status: 'done', pinned: false };
  const result = plan({ nowISO: at('2026-12-04', '08:00'), blocks: [retained], prefs: {
    planStart: '2026-12-04', horizonDays: 3, finishEarlyHours: 0, breakMinutes: 0,
    availability: availability([{ start: '09:00', end: '22:00' }]), dailyMaxByDay: { 5: 0, 6: 360, 0: 0 },
  }, tasks: [task('assignment', { estimateMinutes: 180 })] });
  assert.deepEqual(result.blocks.find(block => block.id === retained.id), retained);
  assert.equal(result.stats.scheduledMinutes, 120);
  assert.equal(result.unscheduled[0].minutes, 60);
  assert.ok(result.blocks.every(block => localDateKey(block.start, TZ) === '2026-12-05'));
  assert.equal(total(result.blocks), 360);
  assertConflictFree(result.blocks);
});

test('omitted new preferences preserve legacy plans and malformed per-day caps fall back explicitly', () => {
  assert.deepEqual(plan(), plan({ routines: [], prefs: { dailyMaxByDay: {} } }));
  const bad = plan({ prefs: { horizonDays: 1, finishEarlyHours: 0, breakMinutes: 0,
    availability: availability([{ start: '09:00', end: '22:00' }]), dailyMaxByDay: { 1: '360' } },
    tasks: [task('large', { estimateMinutes: 300 })] });
  assert.equal(total(bad.blocks), 180);
  assert.ok(bad.warnings.some(warning => /invalid daily limit for weekday 1/i.test(warning)));
});
