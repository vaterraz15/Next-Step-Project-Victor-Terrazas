import { addDays, startOfWeek } from './dates.mjs';

const MAX_OVERRIDES = 520;
const validMinutes = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10080;

/** Week-specific targets are explicit Monday-Sunday exceptions to the baseline. */
export function validateWeeklyTargetOverrides(value) {
  if (!Array.isArray(value) || value.length > MAX_OVERRIDES) {
    throw new RangeError('Weekly target overrides must be a list of at most 520 weeks.');
  }
  const seen = new Set();
  return value.map(row => {
    if (!row || typeof row !== 'object' || typeof row.weekStart !== 'string') {
      throw new RangeError('Each weekly target override needs a Monday date.');
    }
    let week;
    try { week = addDays(row.weekStart, 0); } catch { throw new RangeError('Weekly target overrides need valid Monday dates.'); }
    if (week !== startOfWeek(week)) throw new RangeError('Weekly target overrides must start on Monday.');
    if (seen.has(week)) throw new RangeError('Weekly target overrides cannot repeat a week.');
    if (!validMinutes(row.minutes)) throw new RangeError('Weekly targets must be between 0 and 10,080 minutes.');
    seen.add(week);
    return { weekStart: week, minutes: row.minutes };
  }).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

function validateCourseInstant(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i.test(value)) {
    throw new RangeError(`${label} needs a timestamp with a timezone offset.`);
  }
  try { addDays(value.slice(0, 10), 0); } catch { throw new RangeError(`${label} needs a valid date.`); }
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) throw new RangeError(`${label} needs a valid timestamp.`);
  return new Date(epoch).toISOString();
}

export const validateStudyCompletedAt = value => validateCourseInstant(value, 'Course completion');
export const validateFinishBy = value => validateCourseInstant(value, 'Course finish goal');

/** Only optional workload metadata, suitable for backup and reference validation. */
export function sanitizeCourseWorkload(course = {}) {
  const result = {};
  if (Object.hasOwn(course, 'weeklyTargetOverrides')) result.weeklyTargetOverrides = validateWeeklyTargetOverrides(course.weeklyTargetOverrides);
  if (course.studyCompletedAt != null && course.studyCompletedAt !== '') result.studyCompletedAt = validateStudyCompletedAt(course.studyCompletedAt);
  if (course.finishBy != null && course.finishBy !== '') result.finishBy = validateFinishBy(course.finishBy);
  return result;
}

export function weeklyTargetFor(course, weekStart) {
  const baseline = validMinutes(course?.weeklyTargetMinutes) ? course.weeklyTargetMinutes : 0;
  if (!Array.isArray(course?.weeklyTargetOverrides)) return baseline;
  const override = course.weeklyTargetOverrides.slice(0, MAX_OVERRIDES).find(row => row?.weekStart === weekStart && validMinutes(row.minutes));
  return override ? override.minutes : baseline;
}

export function courseCompletionInstant(course) {
  if (course?.studyCompletedAt == null || course.studyCompletedAt === '') return Infinity;
  try { return Date.parse(validateStudyCompletedAt(course.studyCompletedAt)); } catch { return Infinity; }
}

export function courseFinishInstant(course) {
  if (course?.finishBy == null || course.finishBy === '') return Infinity;
  try { return Date.parse(validateFinishBy(course.finishBy)); } catch { return Infinity; }
}

export function courseStudyCutoff(course) {
  return Math.min(courseCompletionInstant(course), courseFinishInstant(course));
}

/** Reported date-only study consumes a weekly goal without inventing clock times. */
export function reportedMinutesForWeek(records, courseId, weekStart, throughDate) {
  if (!Array.isArray(records)) return 0;
  const seen = new Set();
  let total = 0;
  for (const record of records.slice(0, 20000)) {
    if (!record || record.courseId !== courseId || record.status !== 'done'
      || typeof record.date !== 'string' || typeof record.durationMinutes !== 'number'
      || !Number.isFinite(record.durationMinutes) || record.durationMinutes <= 0 || record.durationMinutes > 1440) continue;
    let date;
    try { date = addDays(record.date, 0); } catch { continue; }
    if (date > throughDate || startOfWeek(date) !== weekStart) continue;
    if (typeof record.id === 'string' && record.id) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
    }
    total += record.durationMinutes;
  }
  return total;
}
