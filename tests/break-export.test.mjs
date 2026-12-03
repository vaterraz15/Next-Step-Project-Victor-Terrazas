import test from 'node:test';
import assert from 'node:assert/strict';
import ICAL from '../dist/vendor/ical.mjs';
import { deriveStudyBreaks } from '../dist/lib/breaks.mjs';
import { exportCalendar } from '../dist/lib/imports.mjs';

test('ICS includes derived breaks with rest descriptions and no claim of logged study', () => {
  const blocks = [
    { id: 'session-one', taskId: 'essay', start: '2026-12-01T02:00:00Z', end: '2026-12-01T02:45:00Z', status: 'planned', pinned: false },
    { id: 'session-two', taskId: 'essay', start: '2026-12-01T03:00:00Z', end: '2026-12-01T03:30:00Z', status: 'planned', pinned: false },
  ];
  const prefs = { timezone: 'America/Phoenix', breakMinutes: 15 };
  const tasks = [{ id: 'essay', title: 'Essay draft', courseId: 'course', module: 'Module 1' }];
  for (const reconstructed of [false, true]) {
    const sessions = blocks.map(block => ({ ...block, ...(reconstructed ? { reconstructed: true, provenance: 'reconstructed' } : {}) }));
    const breaks = deriveStudyBreaks({ blocks: sessions, prefs });
    const calendar = new ICAL.Component(ICAL.parse(exportCalendar([...sessions, ...breaks], tasks, prefs)));
    const events = calendar.getAllSubcomponents('vevent');
    assert.equal(events.length, 3);
    assert.equal(events.filter(event => event.getFirstPropertyValue('summary') === 'Essay draft').length, 2);
    const rest = events.find(event => event.getFirstPropertyValue('summary') === 'Study break');
    assert.ok(rest, 'the exported calendar must include the visible break');
    assert.equal(rest.getFirstPropertyValue('dtstart').toJSDate().toISOString(), '2026-12-01T02:45:00.000Z');
    assert.equal(rest.getFirstPropertyValue('dtend').toJSDate().toISOString(), '2026-12-01T03:00:00.000Z');
    const description = rest.getFirstPropertyValue('description');
    assert.match(description, /break between study sessions/i);
    assert.match(description, /excluded from study-hour totals/i);
    assert.match(description, /planned pause.*walk.*water.*restroom.*food/i);
    assert.doesNotMatch(description, /study time planned|study block is planned|marked done/i);
    if (reconstructed) assert.match(description, /reconstructed.*not a record of actual study or break time/is);
    else assert.doesNotMatch(description, /reconstructed/i);
  }
});
