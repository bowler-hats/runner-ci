// Cron expressions as GitHub reads them (POSIX cron, UTC or the IANA time zone of the schedule item): five fields, lists, ranges,
// steps, month and day names. Pure functions, no clock of their own: the callers pass the instant.
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS, offset: 1 },
  { name: 'day of week', min: 0, max: 7, names: DAYS, offset: 0 },
];

function value(field, text) {
  if (/^\d+$/.test(text)) return Number(text);
  const i = field.names?.indexOf(text.toUpperCase()) ?? -1;
  if (i < 0) throw new Error(`cron: "${text}" is not valid in the ${field.name} field`);
  return i + field.offset;
}

function parseField(field, text) {
  const values = new Set();
  for (const item of text.split(',')) {
    const m = item.match(/^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/);
    if (!m) throw new Error(`cron: "${item}" is not valid in the ${field.name} field`);
    const [, range, stepText] = m;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (step < 1) throw new Error(`cron: step 0 in the ${field.name} field`);
    let [lo, hi] = [field.min, field.max];
    if (range !== '*') {
      const [a, b] = range.split('-');
      lo = value(field, a);
      // "5/15" (a step without a range) is not POSIX: refused rather than guessed.
      if (b === undefined) {
        if (stepText !== undefined) throw new Error(`cron: "${item}": a step needs "*" or a range`);
        hi = lo;
      } else {
        hi = value(field, b);
      }
    }
    if (lo < field.min || hi > field.max || lo > hi) throw new Error(`cron: "${item}" is out of range in the ${field.name} field`);
    for (let v = lo; v <= hi; v += step) values.add(field.name === 'day of week' && v === 7 ? 0 : v);
  }
  return values;
}

// The time zone of a schedule item: an IANA name Intl knows (null or "UTC": UTC). Anything else throws.
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const formats = new Map();
function formatFor(zone) {
  let f = formats.get(zone);
  if (!f) {
    try {
      if (!ZONE_NAME.test(zone)) throw new Error();
      f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    } catch { throw new Error(`timezone: "${String(zone).slice(0, 60)}" is not an IANA time zone name this clock knows`); }
    formats.set(zone, f);
  }
  return f;
}

// Offset of the zone from UTC at an instant, in milliseconds (local wall clock minus UTC).
export function zoneOffset(zone, ms) {
  const p = {};
  for (const x of formatFor(zone).formatToParts(ms)) p[x.type] = x.value;
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}

// "m h dom mon dow" -> sets of allowed values. `star`: the day field starts with "*" (POSIX: when either day field does,
// both must match; when neither does, one is enough). `zone`: the IANA time zone the fields are read in (null: UTC).
export function parseCron(expression, timezone = null) {
  const parts = String(expression).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron: five fields expected in "${expression}"`);
  const [minutes, hours, dom, months, dow] = parts.map((p, i) => parseField(FIELDS[i], p));
  const zone = timezone && timezone.toUpperCase() !== 'UTC' ? timezone : null;
  if (zone) formatFor(zone);
  return { minutes, hours, dom, months, dow, domStar: parts[2].startsWith('*'), dowStar: parts[4].startsWith('*'), zone };
}

function dayMatches(cron, day) {
  if (!cron.months.has(day.getUTCMonth() + 1)) return false;
  const byDom = cron.dom.has(day.getUTCDate());
  const byDow = cron.dow.has(day.getUTCDay());
  return cron.domStar || cron.dowStar ? byDom && byDow : byDom || byDow;
}

const DAY = 86_400_000;
const desc = (set) => [...set].sort((a, b) => b - a);

// The instant of a local wall-clock time (`wall`: that time read as if it were UTC) in a zone. A time that exists twice (the
// clock goes back) is the first one; a time that does not exist (the clock jumps forward) advances to the first valid time,
// the instant of the jump: GitHub documents the second rule (a 2:30 schedule advances to 3:00), and says nothing of the first.
function wallToInstant(zone, wall) {
  const before = zoneOffset(zone, wall - DAY);
  const after = zoneOffset(zone, wall + DAY);
  const valid = [...new Set([before, after])].map((o) => wall - o).filter((i) => zoneOffset(zone, i) === wall - i).sort((a, b) => a - b);
  if (valid.length) return valid[0];
  // In the gap: the first second at which the offset is the later one.
  let lo = Math.floor((wall - Math.max(before, after)) / 1000);
  let hi = Math.ceil((wall - Math.min(before, after)) / 1000);
  const late = Math.max(before, after);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (zoneOffset(zone, mid * 1000) === late) hi = mid; else lo = mid;
  }
  return hi * 1000;
}

// Latest instant of the schedule at or before `at` (a Date or milliseconds), as a Date, or null when none in the 8 last
// years (a 29 February schedule has one every 4 years at most).
export function lastSlot(cron, at) {
  const t = new Date(at).getTime();
  const zone = cron.zone;
  const local = zone ? t + zoneOffset(zone, t) : t; // the wall clock of the schedule, read as UTC
  const midnight = Math.floor(local / DAY) * DAY;
  // Within three hours after `local` a wall time can still be at or before `t`, but only next to a change of offset (the
  // clock went back, or goes back soon): elsewhere the wall times after `local` are all in the future.
  const near = zone ? [-3, 3].some((h) => zoneOffset(zone, t + h * 3_600_000) !== zoneOffset(zone, t)) : false;
  const reach = near ? 3 * 3_600_000 : 0;
  for (let back = 0; back <= 366 * 8; back++) {
    const dayStart = midnight - back * DAY;
    if (!dayMatches(cron, new Date(dayStart))) continue;
    for (const h of desc(cron.hours)) {
      for (const m of desc(cron.minutes)) {
        const wall = dayStart + (h * 60 + m) * 60_000;
        if (wall > local + reach) continue;
        const slot = zone ? wallToInstant(zone, wall) : wall;
        if (slot <= t) return new Date(slot);
      }
    }
  }
  return null;
}
