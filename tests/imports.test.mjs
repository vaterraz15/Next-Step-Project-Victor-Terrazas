import test from 'node:test';
import assert from 'node:assert/strict';
import ICAL from '../dist/vendor/ical.mjs';
import { parseSyllabus, parseCalendar, parseCanvasCalendar, exportCalendar } from '../dist/lib/imports.mjs';

const calendar = events => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
const event = lines => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const window2026 = { sourceId: 'work', rangeStart: '2026-01-01T00:00:00Z', rangeEnd: '2027-01-01T00:00:00Z', timezone: 'America/Phoenix' };

test('syllabus uses explicit durations, contextual deadlines, and leaves missing facts empty', () => {
  const result = parseSyllabus(`Module 1: Foundations
Due: November 18, 2026 at 11:59 pm
Read Chapter 1 (1h30m)
Quiz 1 (45 minutes)
Module 2: Putting it into practice
Assignment 2: Research outline
Reflection E | Due: 11/25/2026 at 8 pm | Estimated: 1.5 hours`);
  assert.equal(result.assignments.length, 4);
  assert.equal(result.assignments[0].title, 'Read Chapter 1');
  assert.equal(result.assignments[0].module, 'Module 1');
  assert.equal(result.assignments[0].estimateMinutes, 90);
  assert.equal(result.assignments[0].dueAt, '2026-11-19T06:59:00.000Z');
  assert.equal(result.assignments[1].estimateMinutes, 45);
  assert.equal(result.assignments[1].dueAt, result.assignments[0].dueAt);
  assert.equal(result.assignments[2].estimateMinutes, null);
  assert.equal(result.assignments[2].dueAt, null);
  assert.equal(result.assignments[2].module, 'Module 2');
  assert.equal(result.assignments[3].estimateMinutes, 90);
  assert.equal(result.assignments[3].dueAt, '2026-11-26T03:00:00.000Z');
});

test('the sample outline has four tasks and project or reflection module headings stay as context', () => {
  const sample = `Module 12: Building resilience
Resilience reading and notes | Due: 12/03/2026 | Estimated time: 1 hour
Discussion questions | Due: 12/04/2026 | Estimated time: 30 minutes

Module 13: Next Step Project
Create the project resource | Due: 12/06/2026 | Estimated time: 3 hours
Final review and revisions | Due: 12/06/2026 | Estimated time: 1 hour`;
  const { assignments } = parseSyllabus(sample);
  assert.equal(assignments.length, 4);
  assert.deepEqual(assignments.map(task => task.estimateMinutes), [60, 30, 180, 60]);
  assert.deepEqual(assignments.map(task => task.module), ['Module 12', 'Module 12', 'Module 13', 'Module 13']);
  assert.deepEqual(assignments.map(task => task.title), ['Resilience reading and notes', 'Discussion questions', 'Create the project resource', 'Final review and revisions']);
  assert.equal(parseSyllabus('Unit 4: Reflection and growth').assignments.length, 0);
  const inline = parseSyllabus('Module 3: Essay | Due: 12/05/2026 | Estimated time: 2 hours').assignments;
  assert.equal(inline.length, 1);
  assert.equal(inline[0].title, 'Essay');
  assert.equal(inline[0].module, 'Module 3');
  assert.equal(inline[0].estimateMinutes, 120);
  assert.equal(inline[0].dueAt, '2026-12-06T06:59:00.000Z');
});

test('syllabus attaches separate metadata lines without borrowing the next task deadline', () => {
  const { assignments } = parseSyllabus(`Essay draft
Due: Nov 20, 2026 at 8pm
Available: 2026-11-15 at 9:30 am
Estimated time: 45 minutes
Quiz 2
Due: Wednesday
Estimated hours: 2`);
  assert.equal(assignments.length, 2);
  assert.equal(assignments[0].dueAt, '2026-11-21T03:00:00.000Z');
  assert.equal(assignments[0].availableAt, '2026-11-15T16:30:00.000Z');
  assert.equal(assignments[0].estimateMinutes, 45);
  assert.equal(assignments[1].dueAt, null);
  assert.equal(assignments[1].estimateMinutes, 120);
  assert.match(assignments[1].issues.join(' '), /exact calendar date/);
});

test('CSV handles quoted commas and newlines, hours/minutes, course, and release dates', () => {
  const { assignments } = parseSyllabus('title,course,module,due,estimated_hours,estimated_minutes,available_at\r\n"Essay, first draft",OGL 100,Module 3,2026-11-30T23:59:00-07:00,1.5,,2026-11-23T08:00:00-07:00\r\n"Discussion\npost",OGL 100,Module 3,12/1/2026,,30,\r\n');
  assert.equal(assignments.length, 2);
  assert.equal(assignments[0].title, 'Essay, first draft');
  assert.equal(assignments[0].course, 'OGL 100');
  assert.equal(assignments[0].estimateMinutes, 90);
  assert.equal(assignments[0].dueAt, '2026-12-01T06:59:00.000Z');
  assert.equal(assignments[0].availableAt, '2026-11-23T15:00:00.000Z');
  assert.equal(assignments[1].title, 'Discussion post');
  assert.equal(assignments[1].estimateMinutes, 30);
  assert.match(assignments[1].issues.join(' '), /No due time/);
});

test('conflicting estimates and invalid dates are flagged rather than invented', () => {
  const { assignments } = parseSyllabus('title,due,estimated_hours,estimated_minutes\nQuiz,2026-02-30,1,90\nPaper,,0,\n');
  assert.equal(assignments[0].dueAt, null);
  assert.equal(assignments[0].estimateMinutes, null);
  assert.match(assignments[0].issues.join(' '), /disagree/);
  assert.match(assignments[0].issues.join(' '), /invalid/);
  assert.equal(assignments[1].dueAt, null);
  assert.equal(assignments[1].estimateMinutes, null);
});

test('date-only and yearless deadlines have explicit review notes', () => {
  const { assignments } = parseSyllabus('Reflection | Due: Nov 25 | 30 min', { year: 2027 });
  assert.equal(assignments[0].dueAt, '2027-11-26T06:59:00.000Z');
  assert.match(assignments[0].issues.join(' '), /assumed year 2027/);
  assert.match(assignments[0].issues.join(' '), /assumed 11:59/);
  assert.equal(parseSyllabus('School information only').assignments.length, 0);
});

test('calendar keeps UTC, floating and all-day times correct and marks transparent events', () => {
  const ics = calendar([
    event(['UID:utc', 'DTSTART:20261125T160000Z', 'DTEND:20261125T170000Z', 'SUMMARY:Meeting']),
    event(['UID:floating', 'DTSTART:20261125T090000', 'DTEND:20261125T100000', 'SUMMARY:Local']),
    event(['UID:off', 'DTSTART;VALUE=DATE:20261126', 'DTEND;VALUE=DATE:20261128', 'SUMMARY:Time off']),
    event(['UID:free', 'DTSTART:20261125T190000Z', 'DTEND:20261125T200000Z', 'TRANSP:TRANSPARENT']),
    event(['UID:cancelled', 'DTSTART:20261125T210000Z', 'DTEND:20261125T220000Z', 'STATUS:CANCELLED']),
  ]);
  const { events, warnings } = parseCalendar(ics, window2026);
  assert.deepEqual(warnings, []);
  assert.equal(events.length, 4);
  assert.equal(events.find(item => item.uid === 'utc').start, '2026-11-25T16:00:00.000Z');
  assert.equal(events.find(item => item.uid === 'floating').start, '2026-11-25T16:00:00.000Z');
  const off = events.find(item => item.uid === 'off');
  assert.equal(off.allDay, true);
  assert.equal(off.start, '2026-11-26T07:00:00.000Z');
  assert.equal(off.end, '2026-11-28T07:00:00.000Z');
  assert.equal(events.find(item => item.uid === 'free').transparent, true);
});

test('recurrence expands RRULE, EXDATE, moved and cancelled occurrences with stable IDs', () => {
  const ics = calendar([
    event(['UID:weekly', 'DTSTART:20261102T160000Z', 'DTEND:20261102T170000Z', 'RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE:20261109T160000Z', 'SUMMARY:Weekly']),
    event(['UID:weekly', 'RECURRENCE-ID:20261116T160000Z', 'DTSTART:20261117T180000Z', 'DTEND:20261117T190000Z', 'SUMMARY:Moved meeting']),
    event(['UID:weekly', 'RECURRENCE-ID:20261123T160000Z', 'STATUS:CANCELLED']),
    event(['UID:unrelated', 'DTSTART:20261102T160000Z', 'DTEND:20261102T163000Z', 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:Different series']),
  ]);
  const first = parseCalendar(ics, window2026);
  assert.deepEqual(first.warnings, []);
  const weekly = first.events.filter(item => item.uid === 'weekly');
  assert.deepEqual(weekly.map(item => item.start), ['2026-11-02T16:00:00.000Z', '2026-11-17T18:00:00.000Z', '2026-11-30T16:00:00.000Z']);
  assert.match(weekly[1].id, /2026-11-16T16:00:00/);
  assert.equal(first.events.filter(item => item.uid === 'unrelated').length, 4);
  assert.deepEqual(first.events.map(item => item.id), parseCalendar(ics, window2026).events.map(item => item.id));
});

test('TZID without VTIMEZONE follows IANA daylight saving rules across recurrences', () => {
  const ics = calendar([event(['UID:ny', 'DTSTART;TZID=America/New_York:20260301T090000', 'DTEND;TZID=America/New_York:20260301T100000', 'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE:20260315T130000Z'])]);
  const { events, warnings } = parseCalendar(ics, window2026);
  assert.deepEqual(warnings, []);
  assert.deepEqual(events.map(item => item.start), ['2026-03-01T14:00:00.000Z', '2026-03-08T13:00:00.000Z']);
  assert.deepEqual(events.map(item => item.end), ['2026-03-01T15:00:00.000Z', '2026-03-08T14:00:00.000Z']);
});

test('embedded VTIMEZONE definitions are honored', () => {
  const ics = calendar([
    ['BEGIN:VTIMEZONE', 'TZID:Custom/Test', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0230', 'TZOFFSETTO:+0230', 'END:STANDARD', 'END:VTIMEZONE'].join('\r\n'),
    event(['UID:custom', 'DTSTART;TZID=Custom/Test:20261125T090000', 'DTEND;TZID=Custom/Test:20261125T100000']),
  ]);
  const { events, warnings } = parseCalendar(ics, window2026);
  assert.deepEqual(warnings, []);
  assert.equal(events[0].start, '2026-11-25T06:30:00.000Z');
});

test('range bounds include overlapping events and moved instances from outside the window', () => {
  const ics = calendar([
    event(['UID:overnight', 'DTSTART:20261124T220000Z', 'DTEND:20261125T020000Z']),
    event(['UID:moved', 'DTSTART:20261201T160000Z', 'DTEND:20261201T170000Z', 'RRULE:FREQ=DAILY;COUNT=2']),
    event(['UID:moved', 'RECURRENCE-ID:20261202T160000Z', 'DTSTART:20261125T180000Z', 'DTEND:20261125T190000Z']),
  ]);
  const { events } = parseCalendar(ics, { ...window2026, rangeStart: '2026-11-25T00:00:00Z', rangeEnd: '2026-11-26T00:00:00Z' });
  assert.equal(events.length, 2);
  assert.equal(events[1].start, '2026-11-25T18:00:00.000Z');
});

test('calendar revisions deduplicate and RDATE is expanded', () => {
  const ics = calendar([
    event(['UID:revision', 'SEQUENCE:0', 'DTSTART:20261125T160000Z', 'DTEND:20261125T170000Z', 'SUMMARY:Old']),
    event(['UID:revision', 'SEQUENCE:1', 'DTSTART:20261125T180000Z', 'DTEND:20261125T190000Z', 'SUMMARY:New']),
    event(['UID:extra', 'DTSTART:20261125T200000Z', 'DTEND:20261125T210000Z', 'RDATE:20261126T200000Z', 'SUMMARY:Extra']),
  ]);
  const { events } = parseCalendar(ics, window2026);
  assert.equal(events.length, 3);
  assert.equal(events.find(item => item.uid === 'revision').title, 'New');
  assert.equal(events.filter(item => item.uid === 'extra').length, 2);
});

test('fatal calendar input errors throw rather than returning an empty replacement', () => {
  assert.throws(() => parseCalendar('bad file', window2026), /could not be read/);
  assert.throws(() => parseCalendar('BEGIN:VCALENDAR\r\nBROKEN', window2026), /could not be read/);
  assert.throws(() => parseCalendar(event(['UID:not-a-calendar', 'DTSTART:20261125T160000Z']), window2026), /Expected a VCALENDAR file/);
  assert.throws(() => parseCalendar(calendar([])), /valid start and end/);
  assert.throws(() => parseCalendar(calendar([]), { ...window2026, timezone: 'Invalid/Timezone' }), /valid timezone/);
  // A valid calendar with no matching events is different from a failed import.
  const empty = parseCalendar(calendar([]), window2026);
  assert.deepEqual(empty.events, []);
  assert.match(empty.warnings.join(' '), /No calendar events/);
});

test('an invalid event produces a warning while valid events remain importable', () => {
  const ics = calendar([
    event(['UID:valid', 'DTSTART:20261125T160000Z', 'DTEND:20261125T170000Z', 'SUMMARY:Keep this meeting']),
    event(['UID:missing-start', 'SUMMARY:Missing start']),
  ]);
  const result = parseCalendar(ics, window2026);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].uid, 'valid');
  assert.match(result.warnings.join(' '), /Missing start.*no start time/);
});

test('large recurrence expansions are capped with a review warning', () => {
  const ics = calendar([event(['UID:many', 'DTSTART:20261101T000000Z', 'DTEND:20261101T000030Z', 'RRULE:FREQ=MINUTELY;COUNT=6000'])]);
  const result = parseCalendar(ics, { ...window2026, rangeStart: '2026-11-01T00:00:00Z', rangeEnd: '2026-11-06T00:00:00Z' });
  assert.equal(result.events.length, 5000);
  assert.match(result.warnings.join(' '), /safety limit/);
});

test('calendar export preserves text, UTC times, CRLF, and block UIDs through rescheduling', () => {
  const tasks = [{ id: 'task', title: 'Essay, part 1; outline \\ notes\nRead next', courseId: 'OGL 100', module: 'Module 1' }];
  const blocks = [{ id: 'block-123', taskId: 'task', start: '2026-11-25T09:00:00-07:00', end: '2026-11-25T09:30:00-07:00', status: 'planned', pinned: true }];
  const ics = exportCalendar(blocks, tasks, { timezone: 'America/Phoenix' });
  assert.match(ics, /DTSTART:20261125T160000Z\r\n/);
  assert.match(ics, /SUMMARY:Essay\\, part 1\\; outline \\\\ notes\\nRead next/);
  assert.equal(/(?<!\r)\n/.test(ics), false);
  const component = new ICAL.Component(ICAL.parse(ics)).getFirstSubcomponent('vevent');
  assert.equal(component.getFirstPropertyValue('summary'), tasks[0].title);
  assert.match(component.getFirstPropertyValue('description'), /Module: Module 1\nCourse: OGL 100/);
  const rescheduled = exportCalendar([{ ...blocks[0], start: '2026-11-26T09:00:00-07:00', end: '2026-11-26T09:30:00-07:00' }], tasks);
  assert.equal(new ICAL.Component(ICAL.parse(rescheduled)).getFirstSubcomponent('vevent').getFirstPropertyValue('uid'), component.getFirstPropertyValue('uid'));
  const roundTrip = parseCalendar(ics, window2026);
  assert.equal(roundTrip.events[0].start, '2026-11-25T16:00:00.000Z');
  assert.equal(roundTrip.events[0].end, '2026-11-25T16:30:00.000Z');
});

const canvasOptions = { timezone: 'America/Phoenix', nowISO: '2026-12-02T12:00:00-07:00' };
const canvasEvent = (id, extra = []) => event([
  `UID:event-assignment-${id}`,
  `URL:https://canvas.example.edu/calendar?include_contexts=course_22&month=12&year=2026&token=do-not-keep#assignment_${id}`,
  ...extra,
]);

test('Canvas date-only deadlines require real due times, including repeated VALUE parameters', () => {
  const input = calendar([
    canvasEvent('101', ['DTSTART;VALUE=DATE;VALUE=DATE:20261202', 'SUMMARY:Module 12 Reading [2026FallB-X-OGL345-100-200]', 'DESCRIPTION:Private full instructions are not needed in saved source text.']),
    canvasEvent('102', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Student Evaluation [2026FallDYN-T-UNI220-300]']),
  ]);
  const result = parseCanvasCalendar(input, canvasOptions);
  assert.equal(result.recognized, true);
  assert.equal(result.assignments.length, 2);
  const row = result.assignments[0];
  assert.equal(row.title, 'Module 12 Reading');
  assert.equal(row.module, 'Module 12');
  assert.equal(row.course, 'OGL 345');
  assert.equal(row.sourceCourseCode, '2026FallB-X-OGL345-100-200');
  assert.equal(row.dueDate, '2026-12-02');
  assert.equal(row.dueAt, null);
  assert.equal(row.estimateMinutes, null);
  assert.equal(row.availableAt, null);
  assert.equal(row.isPast, false);
  assert.equal(Object.hasOwn(row, 'completed'), false);
  assert.equal(row.sourceKey, 'canvas:https://canvas.example.edu:event-assignment-101');
  assert.match(row.sourceUrl, /#assignment_101$/);
  assert.equal(row.sourceUrl.includes('token'), false);
  assert.equal(row.sourceText.includes('Private full instructions'), false);
  assert.match(row.issues.join(' '), /actual due time/);
});

test('Canvas timed entries preserve their actual instants and DTSTAMP is not an unlock time', () => {
  const input = calendar([
    canvasEvent('201', ['DTSTART:20261203T065900Z', 'DTSTAMP:20261001T120000Z', 'SUMMARY:Paper [2026FallB-X-GCU102-400]']),
    canvasEvent('202', ['DTSTART;TZID=America/New_York:20261203T235900', 'SUMMARY:Quiz [2026FallB-X-GCU102-400]']),
    canvasEvent('203', ['DTSTART;VALUE=DATE:20261201', 'SUMMARY:Earlier assignment [2026FallB-X-GCU102-400]']),
  ]);
  const { assignments } = parseCanvasCalendar(input, canvasOptions);
  assert.equal(assignments[0].dueAt, '2026-12-03T06:59:00.000Z');
  assert.equal(assignments[0].dueDate, null);
  assert.equal(assignments[0].availableAt, null);
  assert.equal(assignments[1].dueAt, '2026-12-04T04:59:00.000Z');
  assert.equal(assignments[2].isPast, true);
});

test('Canvas estimates come only from explicit workload labels, never content lengths or timers', () => {
  const input = calendar([
    canvasEvent('301', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:All It Takes Is 10 Mindful Minutes [2026FallB-X-UNI220-500]', 'DESCRIPTION:Watch a 10 minute video.\\nThe quiz timer is 30 minutes.\\nThe submission window is 24 hours.\\nA presentation should be 2-3 minutes.']),
    canvasEvent('302', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Project draft [2026FallB-X-UNI220-500]', 'DESCRIPTION:Estimated study time: 1h30m\\nWatch the 10 minute introduction.']),
    canvasEvent('303', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Resource [2026FallB-X-UNI220-500]', 'X-ALT-DESC;FMTTYPE=text/html:<p>Estimated workload: 1.5 hours</p><p>The recording is 5 minutes.</p>']),
    canvasEvent('304', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Conflicting advice [2026FallB-X-UNI220-500]', 'DESCRIPTION:Estimated time: 30 minutes\\nEstimated workload: 2 hours']),
    canvasEvent('305', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Watch a lecture [2026FallB-X-UNI220-500]', 'DESCRIPTION:Estimated time: 20 minutes for the video.']),
  ]);
  const { assignments } = parseCanvasCalendar(input, canvasOptions);
  assert.deepEqual(assignments.map(row => row.estimateMinutes), [null, 90, 90, null, null]);
  assert.match(assignments[3].issues.join(' '), /estimates disagree/);
});

test('Canvas keeps newest revisions by origin and UID, including cancellation revisions', () => {
  const input = calendar([
    canvasEvent('401', ['SEQUENCE:0', 'DTSTAMP:20261101T000000Z', 'DTSTART;VALUE=DATE:20261203', 'SUMMARY:Old title [2026FallB-X-GCU102-600]']),
    canvasEvent('401', ['SEQUENCE:1', 'DTSTAMP:20261102T000000Z', 'DTSTART;VALUE=DATE:20261209', 'SUMMARY:Updated title [2026FallB-X-GCU102-600]']),
    canvasEvent('402', ['SEQUENCE:0', 'DTSTART;VALUE=DATE:20261203', 'SUMMARY:Cancelled later [2026FallB-X-GCU102-600]']),
    event(['UID:event-assignment-402', 'SEQUENCE:1', 'STATUS:CANCELLED']),
    event(['UID:event-assignment-401', 'URL:https://second.example.edu/courses/2/assignments/401', 'DTSTART;VALUE=DATE:20261210', 'SUMMARY:Other institution [2026FallB-X-GCU102-600]']),
  ]);
  const result = parseCanvasCalendar(input, canvasOptions);
  assert.equal(result.assignments.length, 2);
  assert.equal(result.assignments[0].title, 'Updated title');
  assert.equal(result.assignments[0].dueDate, '2026-12-09');
  assert.notEqual(result.assignments[0].sourceKey, result.assignments[1].sourceKey);
  assert.equal(result.skippedEvents, 3);
  assert.match(result.warnings.join(' '), /cancelled assignment/);
  assert.match(result.warnings.join(' '), /newest revision/);
  const repeated = parseCanvasCalendar(input, canvasOptions);
  assert.deepEqual(result.assignments.map(row => row.sourceKey), repeated.assignments.map(row => row.sourceKey));
});

test('Canvas partial invalid rows retain reviewable assignments and warn about skipped non-assignments', () => {
  const input = calendar([
    canvasEvent('501', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Valid assignment [2026FallB-X-OGL345-700]']),
    canvasEvent('502', ['DTSTART;VALUE=DATE:20260230', 'SUMMARY:Check this date [2026FallB-X-OGL345-700]']),
    canvasEvent('503', ['DTSTART;VALUE=DATE:20261209']),
    event(['UID:event-calendar-11', 'DTSTART:20261209T160000Z', 'DTEND:20261209T170000Z', 'SUMMARY:Office hours']),
  ]);
  const result = parseCanvasCalendar(input, canvasOptions);
  assert.equal(result.assignments.length, 2);
  assert.equal(result.assignments[1].dueDate, null);
  assert.equal(result.assignments[1].dueAt, null);
  assert.match(result.assignments[1].issues.join(' '), /invalid/);
  assert.equal(result.skippedEvents, 2);
  assert.match(result.warnings.join(' '), /non-assignment calendar event/);
  assert.match(result.warnings.join(' '), /could not be read/);
});

test('Canvas course sections remain distinct and assignment URLs can identify missing UIDs', () => {
  const input = calendar([
    event(['URL:https://canvas.example.edu/courses/30/assignments/601?access_token=never-save', 'DTSTART;VALUE=DATE:20261209', 'SUMMARY:Section one task [2026FallA-X-OGL345-800]']),
    canvasEvent('602', ['DTSTART;VALUE=DATE:20261209', 'SUMMARY:Section two task [2026FallB-X-OGL345-900]']),
  ]);
  const result = parseCanvasCalendar(input, canvasOptions);
  assert.equal(result.recognized, true);
  assert.equal(result.assignments.length, 2);
  assert.notEqual(result.assignments[0].course, result.assignments[1].course);
  assert.equal(result.assignments[0].sourceKey, 'canvas:https://canvas.example.edu:event-assignment-601');
  assert.equal(result.assignments[0].sourceUrl, 'https://canvas.example.edu/courses/30/assignments/601');
  const nonCanvas = parseCanvasCalendar(calendar([event(['UID:normal', 'DTSTART:20261209T160000Z', 'SUMMARY:Work meeting'])]), canvasOptions);
  assert.equal(nonCanvas.recognized, false);
  assert.deepEqual(nonCanvas.assignments, []);
  assert.throws(() => parseCanvasCalendar('BEGIN:VCALENDAR\r\nBROKEN', canvasOptions), /could not be read/);
});
