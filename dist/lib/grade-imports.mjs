import { localDateKey, zonedDateTime } from './dates.mjs';
import { sanitizeTaskMetadata, PALETTE } from './state.mjs';

const DEFAULT_ZONE = 'America/Phoenix';
const MAX_ROWS = 5000;
const STATUSES = new Set(['submitted', 'graded', 'complete', 'missing', 'unconfirmed']);
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const MONTH_PATTERN = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_PATTERN = new RegExp(`\\b(?:${MONTH_PATTERN}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)`, 'gi');
const clean = value => String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const plain = (value, max = 500) => typeof value === 'string' ? clean(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')).slice(0, max) : '';
const pad = value => String(value).padStart(2, '0');
const unique = values => [...new Set(values.filter(Boolean))];

function checkedZone(timezone) {
  if (typeof timezone !== 'string') throw new Error('Choose a valid timezone for the grade import.');
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0); return timezone; }
  catch { throw new Error('Choose a valid timezone for the grade import.'); }
}
function checkedYear(year) {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) throw new Error('Choose a valid four-digit year for the grade import.');
  return year;
}

export function normalizeCourseCode(value) {
  const text = clean(value).normalize('NFKC').toUpperCase();
  const match = /(?:^|[^A-Z])([A-Z]{2,5})\s*(\d{3}[A-Z]?)(?=$|[^A-Z0-9])/.exec(text);
  return match ? `${match[1]}${match[2]}` : text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function normalizeAssignmentTitle(value) {
  return clean(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[’']/g, '').replace(/&/g, ' and ')
    .replace(/\b(module|week|chapter|quiz)(\d+)\b/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function contextFor(value, fallbackYear) {
  const header = plain(value, 300), normalized = normalizeCourseCode(header);
  const code = /^([A-Z]{2,5})(\d{3}[A-Z]?)$/.exec(normalized);
  const year = Number(/\b((?:19|20|21)\d{2})\b/.exec(header)?.[1] || fallbackYear);
  const term = /\b(?:19|20|21)\d{2}\s+(?:fall|spring|summer|winter)(?:\s+(?:DYN|A|B|C))?\b/i.exec(header)?.[0];
  return { course: code ? `${code[1]} ${code[2]}` : header, year, term: clean(term || String(year)).toLowerCase().replace(/\s+/g, '-'), header };
}

function safeIdentity(value) {
  return typeof value === 'string' && value.trim() && value.trim().length <= 500 && !/[\s<>"'`\\\u0000-\u001f\u007f]/.test(value.trim()) ? value.trim() : null;
}
function identityPart(value) { return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, '-'); }
function titleHash(value) {
  let first = 2166136261, second = 3339675911;
  for (const char of value) { first = Math.imul(first ^ char.codePointAt(0), 16777619); second = Math.imul(second ^ char.codePointAt(0), 2246822519); }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}
function gradeIdentity(row, context) {
  const course = normalizeCourseCode(row.course), title = normalizeAssignmentTitle(row.title);
  const stem = `grade:v1:${identityPart(course)}:${identityPart(context.term || String(context.year))}:`;
  const key = stem + identityPart(title);
  return key.length <= 500 ? key : `${stem.slice(0, 450)}hash-${titleHash(`${course}|${context.term}|${title}`)}`;
}

function parseDatePart(value, year, timezone, kind) {
  const text = clean(value), issues = [];
  let y = year, month, day, match, explicitYear = false;
  if ((match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text))) { y = Number(match[1]); month = Number(match[2]); day = Number(match[3]); explicitYear = true; }
  else if ((match = new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, 'i').exec(text))) {
    month = MONTHS.findIndex(name => name.slice(0, 3).toLowerCase() === match[1].slice(0, 3).toLowerCase()) + 1; day = Number(match[2]);
    if (match[3]) { y = Number(match[3]); explicitYear = true; }
  } else if ((match = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/.exec(text))) {
    month = Number(match[1]); day = Number(match[2]);
    if (match[3]) { y = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]); explicitYear = true; }
  } else return { date: null, iso: null, explicitYear: false, issues: [`The ${kind} date could not be confirmed.`] };
  const date = `${y}-${pad(month)}-${pad(day)}`;
  try {
    zonedDateTime(date, '00:00', timezone);
    const clock = /(?:\b|T)(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*([ap]\.?m\.?)\b/i.exec(text)
      || /(?:\b|T)(\d{1,2}):(\d{2})(?::(\d{2}))?\b/.exec(text);
    if (!clock) return { date, iso: null, explicitYear, issues: [`The ${kind} time was not supplied. No time was assumed.`] };
    let hour = Number(clock[1]);
    if (clock[4]) {
      if (hour < 1 || hour > 12) throw new Error('Invalid clock time');
      hour = hour % 12 + (/^p/i.test(clock[4]) ? 12 : 0);
    }
    return { date, iso: zonedDateTime(date, `${pad(hour)}:${clock[2] || '00'}:${clock[3] || '00'}`, timezone), explicitYear, issues };
  } catch { return { date: null, iso: null, explicitYear, issues: [`The ${kind} date or time is invalid. Check the original grade page.`] }; }
}

function dateColumns(line, context, timezone) {
  const matches = [...String(line).matchAll(DATE_PATTERN)];
  if (!matches.length) return null;
  // Grade rows place the date at the beginning, or after an explicit column label.
  if (!/^(?:due(?: date)?\s*:?\s*|submitted\s*:?\s*)?$/i.test(line.slice(0, matches[0].index).trim())) return null;
  const result = { due: null, submitted: null, issues: [] };
  const explicitDue = /^due(?: date)?\s*:?\s*/i.test(line);
  const explicitSubmitted = /^submitted\s*:?\s*/i.test(line);
  for (let i = 0; i < matches.length; i++) {
    const piece = line.slice(matches[i].index, matches[i + 1]?.index ?? line.length);
    const isSubmitted = i === 0 && explicitDue ? false : explicitSubmitted || i > 0 || /\bat\s+\d/i.test(piece);
    const kind = isSubmitted ? 'submission' : 'due';
    const parsed = parseDatePart(piece, context.year, timezone, kind);
    result[isSubmitted ? 'submitted' : 'due'] = parsed;
    result.issues.push(...parsed.issues);
  }
  if (result.due?.iso && result.submitted?.iso && !result.submitted.explicitYear && Math.abs(Date.parse(result.submitted.iso) - Date.parse(result.due.iso)) > 183 * 86400000) {
    result.submitted.iso = null;
    result.issues.push('The submission may cross a calendar year. Confirm its year before treating it as a timestamp.');
  }
  return result;
}

function positiveScore(scoreText) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:\/|\(|%|$)/.exec(scoreText);
  return !!match && Number(match[1]) > 0;
}
function explicitComplete(scoreText) { return !/\b(?:incomplete|not complete)\b/i.test(scoreText) && /\bcomplete\b/i.test(scoreText); }
function classifyEvidence({ submittedAt, scoreText, missing = false, complete = false }) {
  if (submittedAt) return { submissionStatus: 'submitted', completed: true };
  if (missing) return { submissionStatus: 'missing', completed: false };
  if (complete || explicitComplete(scoreText)) return { submissionStatus: 'complete', completed: true };
  if (positiveScore(scoreText)) return { submissionStatus: 'graded', completed: true };
  return { submissionStatus: 'unconfirmed', completed: false };
}
const noiseLine = line => !line || /\bGrades for\b/i.test(line) || /^(?:Course|Arrange By|Due Date|Name(?:\s+Due.*)?|Details|Submission Progress Status|Originality Report|\d+(?:\s+Originality Report)?)$/i.test(line)
  || /^You can view your grades based on What-If/i.test(line);
const scoreValue = line => /^(?:-\s*(?:\/\s*\d+(?:\.\d+)?)?|\d+(?:\.\d+)?\s*(?:\/\s*\d+(?:\.\d+)?|\([^)]*\)|%)?|complete|incomplete|text entry submission|file upload submission|not yet graded)$/i.test(line);

/** Parse copied Canvas grade rows without treating blanks as missing work. */
export function parseCanvasGrades(text, { year = 2026, timezone = DEFAULT_ZONE, defaultCourse = '' } = {}) {
  checkedYear(year); checkedZone(timezone);
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const assignments = [], warnings = [];
  let context = contextFor(defaultCourse, year), pending = [];
  function finish(scoreText = '') {
    if (!pending.length) return;
    const title = plain(pending[0]), issues = [], dates = [];
    let category = '', missing = false, late = false;
    for (const raw of pending.slice(1)) {
      const line = clean(raw);
      if (/^missing$/i.test(line)) { missing = true; continue; }
      if (/^late$/i.test(line)) { late = true; continue; }
      const columns = dateColumns(raw, context, timezone);
      if (columns) { dates.push(columns); issues.push(...columns.issues); }
      else if (!noiseLine(line) && !category) category = plain(line, 120);
    }
    const due = dates.find(entry => entry.due)?.due, submitted = dates.find(entry => entry.submitted)?.submitted;
    const dueAt = due?.iso || null, dueDate = due?.date || null, submittedAt = submitted?.iso || null;
    if (!dueDate) issues.push('No exact due date was found for this row.');
    if (!context.course) issues.push('Choose the course for this grade row.');
    if (missing && submittedAt) issues.push('The row says missing but also contains a submission timestamp. Review the conflict.');
    else if (missing && (positiveScore(scoreText) || explicitComplete(scoreText))) issues.push('The missing flag conflicts with the grade. Review the original page.');
    const evidence = classifyEvidence({ submittedAt, scoreText, missing });
    const submissionLate = late || !!(submittedAt && dueAt && Date.parse(submittedAt) > Date.parse(dueAt));
    if (late && submittedAt && dueAt && Date.parse(submittedAt) <= Date.parse(dueAt)) issues.push('The late flag and recorded times disagree. Check whether the deadline changed.');
    const moduleMatch = /\b(module|week|unit)\s+(\d+[A-Z]?)\b/i.exec(title);
    const row = { title, course: context.course, module: moduleMatch ? `${moduleMatch[1][0].toUpperCase()}${moduleMatch[1].slice(1).toLowerCase()} ${moduleMatch[2]}` : '', category,
      dueAt, dueDate, submittedAt, ...evidence, scoreText: plain(scoreText, 120), submissionLate, issues: unique(issues), term: context.term, year: context.year };
    row.gradeKey = gradeIdentity(row, context);
    assignments.push(row); pending = [];
    if (assignments.length > MAX_ROWS) throw new Error(`Import at most ${MAX_ROWS.toLocaleString('en-US')} grade rows at once.`);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = clean(lines[i]);
    if (noiseLine(line)) continue;
    if (/^[A-Z]{2,5}\s*\d{3}[A-Z]?(?:\s*:\s*.+|\s*\(\d{4}.+\))$/i.test(line)) {
      if (pending.length) finish();
      context = contextFor(line, year); continue;
    }
    const marker = /^Click to test a different score\s*(.*)$/i.exec(line);
    if (marker) {
      let score = marker[1];
      if (!score && scoreValue(clean(lines[i + 1]))) score = clean(lines[++i]);
      if (pending.length) finish(score); else warnings.push('A grade without a preceding assignment title was skipped.');
      continue;
    }
    if (pending.length && scoreValue(line) && !/^\d+$/.test(line)) { finish(line); continue; }
    pending.push(lines[i].trim());
  }
  if (pending.length) {
    if (pending.some(line => dateColumns(line, context, timezone))) finish();
    else warnings.push('Some trailing text did not form a grade row and was not imported.');
  }
  if (!assignments.length) warnings.push('No grade rows were found. Copy the assignment rows, including the course heading, due dates, and score column.');
  if (assignments.some(row => !row.course)) warnings.push('Some rows do not identify a course. Choose a course or include the Canvas course heading.');
  return { assignments, warnings: unique(warnings) };
}

function dateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try { zonedDateTime(value, '00:00', 'UTC'); return value; } catch { return null; }
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return null;
  const day = dateKey(value.slice(0, 10));
  if (!day) return null;
  try {
    const clock = /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)/i.exec(value)[1];
    zonedDateTime(day, clock, 'UTC');
    const epoch = Date.parse(value); return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null;
  } catch { return null; }
}

/** Validate a portable grade-import wrapper; no executable input is accepted. */
export function validateGradeImport(input) {
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { throw new Error('The grade import is not valid JSON.'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.type !== 'nextstep-grade-import' || value.version !== 1) throw new Error('Choose a NextStep grade import file with version 1.');
  const year = checkedYear(value.year), timezone = checkedZone(value.timezone);
  if (!Array.isArray(value.assignments) || value.assignments.length > MAX_ROWS) throw new Error(`A grade import must contain at most ${MAX_ROWS.toLocaleString('en-US')} assignment rows.`);
  const assignments = value.assignments.map((source, index) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error(`Grade row ${index + 1} is invalid.`);
    const title = plain(source.title), course = plain(source.course, 200);
    if (!title || !course) throw new Error(`Grade row ${index + 1} needs a title and course.`);
    const issues = Array.isArray(source.issues) ? source.issues.filter(issue => typeof issue === 'string').slice(0, 30).map(issue => plain(issue, 500)) : [];
    const dueAt = instant(source.dueAt), submittedAt = instant(source.submittedAt);
    let dueDate = dateKey(source.dueDate);
    for (const [name, parsed] of [['dueAt', dueAt], ['submittedAt', submittedAt], ['dueDate', dueDate]]) if (source[name] != null && source[name] !== '' && !parsed) issues.push(`The ${name} value was invalid and was cleared for review.`);
    if (dueAt) {
      const actualDate = localDateKey(dueAt, timezone);
      if (dueDate && dueDate !== actualDate) issues.push('The due date did not match its timestamp. The confirmed timestamp was kept.');
      dueDate = actualDate;
    }
    const status = STATUSES.has(source.submissionStatus) ? source.submissionStatus : 'unconfirmed';
    if (source.submissionStatus != null && !STATUSES.has(source.submissionStatus)) issues.push('The submission status was invalid and was reset for review.');
    const scoreText = plain(source.scoreText, 120);
    const evidence = classifyEvidence({ submittedAt, scoreText, missing: status === 'missing', complete: status === 'complete' });
    if (status === 'missing' && submittedAt) issues.push('The missing flag conflicts with a submission timestamp. The timestamp was retained for review.');
    const context = contextFor(source.sourceCourseCode || course, Number.isInteger(source.year) ? checkedYear(source.year) : year);
    if (typeof source.term === 'string' && /^[\w-]{1,80}$/.test(source.term)) context.term = source.term;
    const row = { ...sanitizeTaskMetadata(source), title, course, module: plain(source.module, 100), category: plain(source.category, 120), dueAt, dueDate, submittedAt,
      ...evidence, scoreText, submissionLate: source.submissionLate === true || !!(submittedAt && dueAt && Date.parse(submittedAt) > Date.parse(dueAt)),
      issues: unique(issues), term: context.term, year: context.year };
    // Sanitized provenance cannot override the checked calendar date above.
    row.dueDate = dueDate;
    row.gradeKey = safeIdentity(source.gradeKey) || gradeIdentity(row, context);
    return row;
  });
  return { type: 'nextstep-grade-import', version: 1, year, timezone, assignments };
}

function rowDueDate(row, timezone) {
  if (dateKey(row.dueDate)) return row.dueDate;
  const date = instant(row.dueAt);
  return date ? localDateKey(date, timezone) : null;
}

/** Match only unique identities or a unique course/title with an exact date tie-break. */
export function findGradeMatch(row, state) {
  const tasks = Array.isArray(state?.tasks) ? state.tasks : [], courses = Array.isArray(state?.courses) ? state.courses : [];
  const timezone = state?.prefs?.timezone || DEFAULT_ZONE;
  let candidates = [], matchBy = null;
  if (row.sourceKey) { candidates = tasks.filter(task => task.sourceKey === row.sourceKey); if (candidates.length) matchBy = 'sourceKey'; }
  if (!candidates.length && row.gradeKey) { candidates = tasks.filter(task => task.gradeKey === row.gradeKey); if (candidates.length) matchBy = 'gradeKey'; }
  if (!candidates.length) {
    const course = normalizeCourseCode(row.sourceCourseCode || row.course), title = normalizeAssignmentTitle(row.title);
    if (course && title) candidates = tasks.filter(task => {
      const savedCourse = courses.find(item => item.id === task.courseId);
      return normalizeCourseCode(task.sourceCourseCode || savedCourse?.sourceCourseCode || savedCourse?.name || task.course) === course && normalizeAssignmentTitle(task.title) === title;
    });
    if (candidates.length) matchBy = 'course-title';
  }
  if (!candidates.length) return { status: 'unmatched', taskId: null, candidates: [], matchBy: null };
  if (candidates.length === 1) return { status: 'matched', taskId: candidates[0].id, candidates: [candidates[0].id], matchBy };
  const due = rowDueDate(row, timezone);
  const sameDate = due ? candidates.filter(task => rowDueDate(task, timezone) === due) : [];
  if (sameDate.length === 1) return { status: 'matched', taskId: sameDate[0].id, candidates: [sameDate[0].id], matchBy: 'due-date' };
  return { status: 'ambiguous', taskId: null, candidates: candidates.map(task => task.id), matchBy };
}

function usefulScore(value) {
  const score = plain(value, 120);
  return !!score && !/^(?:-\s*(?:\/\s*\d+(?:\.\d+)?)?|text entry submission|file upload submission|not yet graded)$/i.test(score);
}

/** Merge reviewed records without overwriting planning inputs or newer evidence. */
export function applyGradeRecords(state, rows, { idFactory = prefix => `${prefix}-${globalThis.crypto.randomUUID()}` } = {}) {
  if (!state || !Array.isArray(state.tasks) || !Array.isArray(state.courses) || !Array.isArray(state.blocks)) throw new Error('The current workspace is invalid.');
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new Error(`Import at most ${MAX_ROWS.toLocaleString('en-US')} grade rows at once.`);
  if (typeof idFactory !== 'function') throw new Error('The ID factory must be a function.');
  const next = structuredClone(state), warnings = [];
  const usedIds = new Set([...next.courses, ...next.tasks, ...next.blocks].map(item => item.id));
  const timezone = checkedZone(next.prefs?.timezone || DEFAULT_ZONE);
  let added = 0, updated = 0, skipped = 0;
  const makeId = prefix => {
    const id = idFactory(prefix);
    if (typeof id !== 'string' || !id.trim() || usedIds.has(id)) throw new Error('A unique record ID could not be created.');
    usedIds.add(id); return id;
  };
  for (const row of rows) {
    if (!row || !plain(row.title) || !plain(row.course, 200)) throw new Error('Every grade row needs an assignment title and course.');
    const match = findGradeMatch(row, next);
    if (match.status === 'ambiguous') { skipped++; warnings.push(`"${plain(row.title)}" matches more than one assignment and was not changed.`); continue; }
    let old = match.status === 'matched' ? next.tasks.find(task => task.id === match.taskId) : null;
    if (!old) {
      const code = normalizeCourseCode(row.sourceCourseCode || row.course);
      let courses = next.courses.filter(course => normalizeCourseCode(course.sourceCourseCode || course.name) === code
        || next.tasks.some(task => task.courseId === course.id && task.sourceCourseCode && normalizeCourseCode(task.sourceCourseCode) === code));
      if (courses.length > 1) {
        const exact = courses.filter(course => clean(course.name).toLowerCase() === clean(row.course).toLowerCase());
        if (exact.length === 1) courses = exact;
      }
      if (courses.length > 1) { skipped++; warnings.push(`"${plain(row.title)}" matches more than one course and was not added.`); continue; }
      let course = courses[0];
      if (!course) {
        if (next.courses.length >= 100) throw new Error('This import would exceed the limit of 100 courses.');
        course = { id: makeId('course'), name: plain(row.course, 200), ...PALETTE[next.courses.length % PALETTE.length] };
        next.courses.push(course);
      }
      if (next.tasks.length >= MAX_ROWS) throw new Error(`This import would exceed the limit of ${MAX_ROWS.toLocaleString('en-US')} assignments.`);
      old = { id: makeId('task'), title: plain(row.title), courseId: course.id, module: plain(row.module, 100), estimateMinutes: null,
        dueAt: null, dueDate: null, availableAt: null, completed: false };
      next.tasks.push(old); added++;
    } else updated++;
    const incoming = sanitizeTaskMetadata(row);
    const oldSubmitted = instant(old.submittedAt), newSubmitted = instant(row.submittedAt);
    const keepOldSubmission = !!oldSubmitted && (!newSubmitted || Date.parse(oldSubmitted) > Date.parse(newSubmitted));
    const newestSubmission = keepOldSubmission ? oldSubmitted : newSubmitted || oldSubmitted;
    const wasComplete = old.completed === true;
    const completionEvidence = row.completed === true;
    const recordedCompletion = !!oldSubmitted || ['submitted', 'graded', 'complete'].includes(old.submissionStatus) || positiveScore(old.scoreText || '') || explicitComplete(old.scoreText || '');
    const sameGradeEvidence = clean(old.scoreText).toLowerCase() === clean(row.scoreText).toLowerCase()
      && old.submissionStatus === row.submissionStatus;
    const preserveManualReopen = old.completed === false && recordedCompletion && (oldSubmitted
      ? !newSubmitted || Date.parse(newSubmitted) <= Date.parse(oldSubmitted)
      : !newSubmitted && sameGradeEvidence);
    const incomingDue = instant(row.dueAt), incomingDate = rowDueDate(row, timezone);
    if (incomingDue) { old.dueAt = incomingDue; old.dueDate = localDateKey(incomingDue, timezone); }
    else if (incomingDate) {
      if (rowDueDate(old, timezone) !== incomingDate) old.dueAt = null;
      old.dueDate = incomingDate;
    }
    if (!old.module && row.module) old.module = plain(row.module, 100);
    if (!old.sourceKey && incoming.sourceKey) old.sourceKey = incoming.sourceKey;
    if (!old.sourceUrl && incoming.sourceUrl) old.sourceUrl = incoming.sourceUrl;
    if (!old.sourceCourseCode && incoming.sourceCourseCode) old.sourceCourseCode = incoming.sourceCourseCode;
    if (!old.gradeKey) old.gradeKey = safeIdentity(row.gradeKey) || gradeIdentity(row, contextFor(row.sourceCourseCode || row.course, row.year || Number(incomingDate?.slice(0, 4)) || new Date().getFullYear()));
    if (row.category) old.category = plain(row.category, 120);
    if (usefulScore(row.scoreText) && !(keepOldSubmission && newSubmitted)) old.scoreText = plain(row.scoreText, 120);
    else if (!old.scoreText && row.scoreText) old.scoreText = plain(row.scoreText, 120);
    old.completed = wasComplete || (completionEvidence && !preserveManualReopen);
    if (newestSubmission) {
      old.submittedAt = newestSubmission;
      old.submissionStatus = 'submitted';
      if (!keepOldSubmission) old.submissionLate = row.submissionLate === true;
      else if (typeof old.submissionLate !== 'boolean') old.submissionLate = false;
    } else {
      old.submittedAt = null;
      if (completionEvidence) old.submissionStatus = row.submissionStatus === 'complete' ? 'complete' : 'graded';
      else if (!wasComplete && row.submissionStatus === 'missing') old.submissionStatus = 'missing';
      else if (!STATUSES.has(old.submissionStatus)) old.submissionStatus = 'unconfirmed';
      if (row.submissionLate === true) old.submissionLate = true;
      else if (typeof old.submissionLate !== 'boolean') old.submissionLate = false;
    }
  }
  const completeIds = new Set(next.tasks.filter(task => task.completed === true).map(task => task.id));
  next.blocks = next.blocks.filter(block => block.status !== 'planned' || !completeIds.has(block.taskId));
  return { state: next, added, updated, skipped, warnings: unique(warnings) };
}
