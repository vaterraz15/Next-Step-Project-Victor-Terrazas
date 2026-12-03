/** Calendar helpers. Every conversion is explicit about its timezone. */
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const formatters = new Map();

function utcMillis(year, month, day, hour = 0, minute = 0, second = 0, ms = 0) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

function readDateKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!match) throw new RangeError(`Invalid calendar date: ${value}`);
  const [, y, m, d] = match;
  const parts = { year: Number(y), month: Number(m), day: Number(d) };
  const date = new Date(utcMillis(parts.year, parts.month, parts.day));
  if (date.getUTCFullYear() !== parts.year || date.getUTCMonth() + 1 !== parts.month || date.getUTCDate() !== parts.day) {
    throw new RangeError(`Invalid calendar date: ${value}`);
  }
  return parts;
}

function formatter(timezone) {
  if (!formatters.has(timezone)) {
    formatters.set(timezone, new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }));
  }
  return formatters.get(timezone);
}

function wallParts(epoch, timezone) {
  const parts = {};
  for (const part of formatter(timezone).formatToParts(new Date(epoch))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return parts;
}

function wallMillis(epoch, timezone) {
  const p = wallParts(epoch, timezone);
  const millisecond = ((epoch % 1000) + 1000) % 1000;
  return utcMillis(p.year, p.month, p.day, p.hour, p.minute, p.second, millisecond);
}

function epochValue(value) {
  if (typeof value === 'string' && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    throw new RangeError(`An instant must include a timezone offset: ${value}`);
  }
  const epoch = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(epoch)) throw new RangeError(`Invalid date: ${value}`);
  return epoch;
}

/** Returns YYYY-MM-DD in timezone. A bare calendar date is already a date key. */
export function localDateKey(dateOrMs, timezone = 'America/Phoenix') {
  if (typeof dateOrMs === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrMs)) {
    readDateKey(dateOrMs);
    return dateOrMs;
  }
  const p = wallParts(epochValue(dateOrMs), timezone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Adds calendar days, independent of DST and the host timezone. */
export function addDays(dateKey, count) {
  const p = readDateKey(dateKey);
  if (!Number.isInteger(count)) throw new RangeError('Day count must be an integer.');
  const date = new Date(utcMillis(p.year, p.month, p.day) + count * DAY_MS);
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Monday's calendar date for the week containing dateKey. */
export function startOfWeek(dateKey) {
  const p = readDateKey(dateKey);
  const weekday = new Date(utcMillis(p.year, p.month, p.day)).getUTCDay();
  return addDays(dateKey, -((weekday + 6) % 7));
}

/**
 * Converts a local date and HH:mm[:ss[.sss]] into an ISO instant.
 * DST overlaps choose the earlier occurrence. A nonexistent local time advances
 * by the transition gap, matching Temporal's "compatible" disambiguation.
 * 24:00 is accepted as midnight at the end of dateKey.
 */
export function zonedDateTime(dateKey, time, timezone = 'America/Phoenix') {
  let p = readDateKey(dateKey);
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(String(time));
  if (!match) throw new RangeError(`Invalid local time: ${time}`);
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  const millisecond = Number((match[4] || '').padEnd(3, '0'));
  if (minute > 59 || second > 59 || hour > 24 || (hour === 24 && (minute || second || millisecond))) {
    throw new RangeError(`Invalid local time: ${time}`);
  }
  if (hour === 24) {
    p = readDateKey(addDays(dateKey, 1));
    hour = 0;
  }
  // Resolving with offsets sampled on both sides handles full-hour, half-hour,
  // and historical date-line transitions without relying on the machine zone.
  formatter(timezone);
  const target = utcMillis(p.year, p.month, p.day, hour, minute, second, millisecond);
  const offsets = new Set();
  for (const hours of [-48, -24, -12, 0, 12, 24, 48]) {
    const sample = target + hours * HOUR_MS;
    offsets.add(wallMillis(sample, timezone) - sample);
  }
  const candidates = [...offsets].map(offset => target - offset);
  const matches = candidates.filter(epoch => wallMillis(epoch, timezone) === target).sort((a, b) => a - b);
  if (matches.length) return new Date(matches[0]).toISOString();
  const later = candidates.map(epoch => ({ epoch, difference: wallMillis(epoch, timezone) - target }))
    .filter(candidate => candidate.difference >= 0)
    .sort((a, b) => a.difference - b.difference || a.epoch - b.epoch);
  if (later.length) return new Date(later[0].epoch).toISOString();
  throw new RangeError(`Cannot resolve ${dateKey} ${time} in ${timezone}.`);
}

export function minutesBetween(start, end) {
  return (epochValue(end) - epochValue(start)) / 60_000;
}

/** Formats a date key without allowing the host timezone to shift its day. */
export function formatDate(dateKey, options = {}) {
  const p = readDateKey(dateKey);
  const { locale = 'en-US', ...formatOptions } = options;
  return new Intl.DateTimeFormat(locale, {
    month: 'short', day: 'numeric', ...formatOptions, timeZone: 'UTC',
  }).format(new Date(utcMillis(p.year, p.month, p.day, 12)));
}
