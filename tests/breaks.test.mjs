import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveStudyBreaks, isStudyBreakHidden } from '../dist/lib/breaks.mjs';
import { localDateKey, minutesBetween, zonedDateTime } from '../dist/lib/dates.mjs';
import { buildPlan, intervalsOverlap } from '../dist/lib/planner.mjs';

const TZ = 'America/Phoenix';
const at = (date, time, timezone = TZ) => zonedDateTime(date, time, timezone);
const block = (id, start, end, extra = {}) => ({ id, taskId: 'assignment',
  start: at('2026-11-30', start), end: at('2026-11-30', end), status: 'planned', pinned: false, ...extra });
const derive = input => deriveStudyBreaks({ prefs: { timezone: TZ }, ...input });

test('default breaks display existing fifteen-minute gaps without changing study sessions', () => {
  const blocks = [block('one', '19:00', '20:00'), block('two', '20:15', '21:15'), block('three', '21:30', '22:00')];
  const original = structuredClone(blocks);
  const result = derive({ blocks });
  assert.deepEqual(blocks, original);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map(item => [item.start, item.end]), [
    [at('2026-11-30', '20:00'), at('2026-11-30', '20:15')],
    [at('2026-11-30', '21:15'), at('2026-11-30', '21:30')],
  ]);
  assert.deepEqual(result.map(item => [item.afterBlockId, item.beforeBlockId]), [['one', 'two'], ['two', 'three']]);
  assert.ok(result.every(item => item.kind === 'break' && item.title === 'Study break' && item.provenance === 'planned'));
  assert.ok(result.every(item => /walk|stretch|water|restroom|snack/.test(item.description)));
  assert.deepEqual(derive({ blocks: [...blocks].reverse() }), result, 'IDs and output order are deterministic');
  for (const rest of result) for (const study of blocks) assert.equal(intervalsOverlap(rest.start, rest.end, study.start, study.end), false);
});

test('partial sessions keep the full configured break and short gaps stay unlabeled', () => {
  const blocks = [block('forty-five', '19:00', '19:45'), block('thirty', '20:15', '20:45'), block('short-gap', '20:55', '21:25')];
  const result = derive({ blocks });
  assert.equal(result.length, 1);
  assert.equal(result[0].start, at('2026-11-30', '19:45'));
  assert.equal(result[0].end, at('2026-11-30', '20:00'));
  assert.equal(minutesBetween(result[0].start, result[0].end), 15);
  assert.equal(blocks.reduce((sum, item) => sum + minutesBetween(item.start, item.end), 0), 105);
  const longer = derive({ blocks: blocks.slice(0, 2), prefs: { timezone: TZ, breakMinutes: 30 } });
  assert.equal(minutesBetween(longer[0].start, longer[0].end), 30);
  assert.deepEqual(derive({ blocks, prefs: { timezone: TZ, breakMinutes: 0 } }), []);
});

test('a final session or a gap across local days never creates an extra break', () => {
  assert.deepEqual(derive({ blocks: [block('only', '19:00', '20:00')] }), []);
  const first = block('late', '23:00', '23:45');
  const tomorrow = block('tomorrow', '00:00', '01:00', { start: at('2026-12-01', '00:00'), end: at('2026-12-01', '01:00') });
  assert.deepEqual(derive({ blocks: [first, tomorrow] }), []);
  const overnight = block('overnight', '23:30', '24:00', { end: at('2026-12-01', '00:30') });
  const next = block('next', '01:00', '02:00', { start: at('2026-12-01', '01:00'), end: at('2026-12-01', '02:00') });
  assert.deepEqual(derive({ blocks: [overnight, next] }), []);
});

test('busy commitments anywhere in the inter-session gap suppress a false free break', () => {
  const blocks = [block('one', '19:00', '20:00'), block('two', '21:00', '22:00')];
  const laterCommitment = { id: 'class', start: at('2026-11-30', '20:30'), end: at('2026-11-30', '20:45') };
  assert.deepEqual(derive({ blocks, events: [laterCommitment] }), []);
  assert.equal(derive({ blocks, events: [{ ...laterCommitment, transparent: true }] }).length, 1);
  // A long busy interval must not be hidden by a nested, shorter event.
  const nested = [
    { id: 'long-work', start: at('2026-11-30', '18:00'), end: at('2026-11-30', '20:30') },
    { id: 'nested-meeting', start: at('2026-11-30', '19:00'), end: at('2026-11-30', '19:15') },
  ];
  assert.deepEqual(derive({ blocks, events: nested }), []);
  assert.equal(derive({ blocks, events: [{ id: 'ended', start: at('2026-11-30', '18:00'), end: at('2026-11-30', '20:00') }] }).length, 1);
});

test('recurring work or class blocks rest gaps while disabled or out-of-range routines do not', () => {
  const blocks = [block('one', '19:00', '20:00'), block('two', '21:00', '22:00')];
  const routine = { id: 'class', title: 'Class', kind: 'class', days: [1], start: '20:30', end: '20:45', enabled: true };
  assert.deepEqual(derive({ blocks, routines: [routine] }), []);
  assert.equal(derive({ blocks, routines: [{ ...routine, enabled: false }] }).length, 1);
  assert.equal(derive({ blocks, routines: [{ ...routine, startDate: '2026-12-01' }] }).length, 1);
  assert.equal(derive({ blocks, routines: [{ ...routine, days: [2] }] }).length, 1);
});

test('overlapping and touching study intervals merge before a break is derived', () => {
  const blocks = [block('long', '19:00', '21:00'), block('nested', '19:30', '20:00'), block('next', '21:15', '21:45')];
  const result = derive({ blocks });
  assert.equal(result.length, 1);
  assert.equal(result[0].afterBlockId, 'long');
  assert.equal(result[0].start, at('2026-11-30', '21:00'));
  for (const study of blocks) assert.equal(intervalsOverlap(result[0].start, result[0].end, study.start, study.end), false);
  assert.deepEqual(derive({ blocks: [block('a', '19:00', '20:00'), block('b', '20:00', '21:00')] }), []);
});

test('reconstructed rest is explicit and completed study never fabricates a logged break', () => {
  const blocks = [block('one', '19:00', '20:00', { status: 'done', provenance: 'logged' }),
    block('two', '20:15', '21:15', { status: 'done', provenance: 'logged' })];
  assert.equal(derive({ blocks })[0].provenance, 'planned');
  for (const metadata of [{ reconstructed: true }, { provenance: 'reconstructed' }, { reconstructed: false, provenance: 'reconstructed' }]) {
    assert.equal(derive({ blocks: [{ ...blocks[0], ...metadata }, blocks[1]] })[0].provenance, 'reconstructed');
    assert.equal(derive({ blocks: [blocks[0], { ...blocks[1], ...metadata }] })[0].provenance, 'reconstructed');
  }
  assert.ok(derive({ blocks }).every(item => item.provenance !== 'logged'));
});

test('date filters are inclusive in the selected timezone and durations use elapsed minutes over DST', () => {
  const blocks = [block('night-one', '23:00', '23:30'), block('night-two', '23:45', '23:59')];
  const result = derive({ blocks, startDate: '2026-11-30', endDate: '2026-11-30' });
  assert.equal(result.length, 1);
  assert.equal(localDateKey(result[0].start, TZ), '2026-11-30');
  assert.equal(result[0].start.slice(0, 10), '2026-12-01');
  assert.deepEqual(derive({ blocks, startDate: '2026-12-01' }), []);
  const timezone = 'America/New_York';
  const spring = deriveStudyBreaks({ prefs: { timezone }, blocks: [
    { id: 'before-gap', start: at('2026-03-08', '01:30', timezone), end: at('2026-03-08', '01:45', timezone) },
    { id: 'after-gap', start: at('2026-03-08', '03:00', timezone), end: at('2026-03-08', '03:30', timezone) },
  ] });
  assert.equal(spring.length, 1);
  assert.equal(spring[0].start, '2026-03-08T06:45:00.000Z');
  assert.equal(spring[0].end, '2026-03-08T07:00:00.000Z');
  assert.equal(minutesBetween(spring[0].start, spring[0].end), 15);
});

test('invalid date filters reject clearly and invalid study timestamps cannot create breaks', () => {
  assert.throws(() => derive({ blocks: [], startDate: '2026-02-30' }), /real YYYY-MM-DD/);
  assert.throws(() => derive({ blocks: [], startDate: '2026-12-02', endDate: '2026-12-01' }), /end on or after/);
  assert.throws(() => deriveStudyBreaks({ blocks: [], prefs: { timezone: 'Not/AZone' } }), RangeError);
  const invalid = block('invalid', '19:00', '20:00', { start: '2026-11-30T19:00:00' });
  assert.deepEqual(derive({ blocks: [invalid, block('next', '20:15', '21:15')] }), []);
  const existingBreak = { ...block('old-break', '20:00', '20:15'), kind: 'break' };
  const result = derive({ blocks: [block('one', '19:00', '20:00'), existingBreak, block('two', '20:15', '21:15')] });
  assert.equal(result.length, 1);
  assert.equal(result[0].afterBlockId, 'one');
  assert.equal(result[0].beforeBlockId, 'two');
});

test('a deleted generated break stays hidden when an active-now refresh advances one minute', () => {
  const prefs = { timezone: TZ, planStart: '2026-11-30', horizonDays: 1, finishEarlyHours: 0,
    availability: { 1: [{ start: '19:00', end: '22:00' }] }, sessionMinutes: 60, breakMinutes: 15, dailyMaxMinutes: 180 };
  const generate = (time, taskId = 'task:read-and-review', history = false) => {
    const plan = buildPlan({ prefs, nowISO: at('2026-11-30', time), tasks: [
      { id: taskId, title: 'Read and review', estimateMinutes: 120, dueAt: at('2026-11-30', '22:00'), completed: false },
    ] });
    const blocks = history ? plan.blocks.map(item => ({ ...item, id: `history:${encodeURIComponent(item.id)}`, provenance: 'reconstructed' })) : plan.blocks;
    return deriveStudyBreaks({ blocks, prefs })[0];
  };
  const deleted = generate('19:00'), shifted = generate('19:01');
  assert.notEqual(shifted.id, deleted.id);
  assert.equal(isStudyBreakHidden(shifted, [deleted.id]), true);
  assert.equal(isStudyBreakHidden(generate('19:15'), [deleted.id]), false, 'touching but nonoverlapping breaks remain visible');
  assert.equal(isStudyBreakHidden(generate('19:01', 'different-task'), [deleted.id]), false);
  assert.equal(isStudyBreakHidden(generate('19:01', 'task:read-and-review', true), [deleted.id]), true);
  assert.equal(isStudyBreakHidden(shifted, [generate('19:00', 'task:read-and-review', true).id]), true);
});

test('break hiding keeps manual identities exact and rejects malformed identity input safely', () => {
  const manual = { id: 'manual-break:one', kind: 'break', manual: true };
  assert.equal(isStudyBreakHidden(manual, [manual.id]), true);
  assert.equal(isStudyBreakHidden({ ...manual, id: 'manual-break:two' }, [manual.id]), false);
  const first = block('manual-study:one', '19:00', '20:00'), second = block('manual-study:two', '20:15', '21:00');
  const old = derive({ blocks: [first, second] })[0];
  const moved = derive({ blocks: [{ ...first, end: at('2026-11-30', '20:01') }, { ...second, start: at('2026-11-30', '20:16') }] })[0];
  assert.equal(isStudyBreakHidden(old, [old.id]), true);
  assert.equal(isStudyBreakHidden(moved, [old.id]), false, 'manual neighboring session IDs cannot qualify as generated task identities');
  for (const hidden of [null, {}, 'not-a-list', [null, {}, 'break:%bad:next:1:900000', 'x'.repeat(2001)]]) {
    assert.equal(isStudyBreakHidden(moved, hidden), false);
  }
  assert.equal(isStudyBreakHidden(null, [old.id]), false);
  assert.equal(isStudyBreakHidden({ id: 'x'.repeat(2001) }, ['x'.repeat(2001)]), false);
});
