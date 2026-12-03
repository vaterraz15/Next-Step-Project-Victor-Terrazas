import { createDemoState } from './state.mjs';
import { applyReferenceWorkspace } from './history.mjs';
import { PROJECT_CALENDAR_ID, projectCalendarReference } from './project-calendar.mjs';

function rows(items, fields) {
  return (items || []).map(item => fields.map(field => item[field] ?? null))
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// A demo flag alone is insufficient: visitors may have edited the sample.
// Only the original sample can be replaced automatically. Other workspaces
// can opt into the semester calendar through an explicit in-app action.
export function isUnmodifiedSample(state) {
  if (!state?.demo || state.projectCalendarOptOut || state.routines?.length
    || state.studyRecords?.length || state.calendarHiddenIds?.length
    || state.blocks?.some(block => block.manual || block.pinned || block.status === 'done')) return false;
  const sample = createDemoState({ planStart: state.prefs?.planStart });
  const taskFields = ['id', 'title', 'courseId', 'module', 'estimateMinutes', 'dueAt', 'availableAt', 'completed'];
  const courseFields = ['id', 'name', 'color', 'bg', 'weeklyTargetMinutes', 'studyCompletedAt', 'finishBy'];
  const eventFields = ['id', 'uid', 'sourceId', 'title', 'start', 'end', 'allDay', 'transparent'];
  const sourceFields = ['id', 'name', 'provider', 'kind', 'fileName'];
  if (!same(rows(state.tasks, taskFields), rows(sample.tasks, taskFields))
    || !same(rows(state.courses, courseFields), rows(sample.courses, courseFields))
    || !same(rows(state.events, eventFields), rows(sample.events, eventFields))
    || !same(rows(state.sources, sourceFields), rows(sample.sources, sourceFields))) return false;
  const prefs = ['timezone', 'sessionMinutes', 'minBlockMinutes', 'breakMinutes', 'dailyMaxMinutes', 'finishEarlyHours', 'horizonDays', 'autoPlan'];
  if (prefs.some(key => state.prefs[key] !== sample.prefs[key])) return false;
  if (!same(state.prefs.dailyMaxByDay, sample.prefs.dailyMaxByDay)
    || !same(state.prefs.availability, sample.prefs.availability)) return false;
  const taskIds = new Set(sample.tasks.map(task => task.id));
  return !(state.blocks || []).some(block => !taskIds.has(block.taskId));
}

export function initializeProjectCalendar(state, {
  reference = projectCalendarReference, nowISO = new Date().toISOString(), idFactory, force = false,
} = {}) {
  const unchanged = () => ({ state, changed: false, warnings: [] });
  if (!force && (state.projectCalendarOptOut ||
    state.projectCalendarId !== PROJECT_CALENDAR_ID && !isUnmodifiedSample(state))) return unchanged();
  const starting = force ? createDemoState() : state;
  const result = applyReferenceWorkspace(starting, reference, { nowISO, idFactory });
  if (!result.changed) return unchanged();
  result.state.projectCalendarId = PROJECT_CALENDAR_ID;
  delete result.state.projectCalendarOptOut;
  return result;
}
