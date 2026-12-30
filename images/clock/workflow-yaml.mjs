// What the clock needs from a workflow file, read without a YAML library: the `cron:` lines of `on.schedule` and whether `on`
// holds `workflow_dispatch`. One form of schedule is read, the one GitHub documents: a `schedule:` key in the block under `on:`,
// then a list of items, one `cron:` and an optional `timezone:` (IANA name) each on its line. Every other valid form (inline,
// anchor, tag, alias..) comes back in `problems`, so that the workflow is reported, never guessed: the strict reader stays small,
// and the file is rewritten in a minute.

// A line without its comment: a "#" starts one at the line start or after a space, outside quotes.
export function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote && quote === "'" && line[i + 1] === "'") i++; // '' is a quote inside single quotes
      else if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') i++;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:,[{-]/.test(line[i - 1])) quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

const unquote = (s) => {
  const t = s.trim();
  const m = t.match(/^(["'])(.*)\1$/);
  if (!m) return t;
  return m[1] === "'" ? m[2].replaceAll("''", "'") : m[2].replace(/\\(["\\])/g, '$1');
};

const indentOf = (line) => line.length - line.trimStart().length;
// "key: rest" with a plain or quoted key.
const keyValue = (text) => {
  const m = text.match(/^(?:"([\w-]+)"|'([\w-]+)'|([\w-]+)) *:(?:\s(.*))?$/);
  return m && { key: m[1] ?? m[2] ?? m[3], rest: (m[4] ?? '').trim() };
};
// The event names of "push" or "[push, 'pull_request']", null for any other value.
const eventNames = (value) => {
  const names = (/^\[[^[\]]*\]$/.test(value) ? value.slice(1, -1).split(',') : [value]).map(unquote);
  return names.every((n) => /^\w+$/.test(n)) ? names : null;
};
// A one-line value: unquoted, or null when it is a form the clock does not read (an alias, an anchor, a tag, a block scalar).
const plain = (v) => (/^(["']).*\1$/.test(v) ? unquote(v) : /^[^\s"'|>&*!{[][^"']*$/.test(v) ? v : null);
const unread = (text, where) => `cannot read "${text.slice(0, 60)}" under "${where}:"`;

// A cheap test, before any reading: can this file hold a `schedule` trigger? (A superset: a comment or a job named
// "schedule" passes too. A file that fails it is never scheduled.)
export const mentionsSchedule = (yaml) => /\bschedule\b/.test(yaml);

// The other top-level keys of a workflow: only they end the value of "on:" (an inline one may hold any other text at the line start).
const AFTER_ON = new Set(['name', 'run-name', 'permissions', 'env', 'defaults', 'concurrency', 'jobs']);

export function readTriggers(yaml) {
  const lines = yaml.replace(/^\uFEFF/, '').split(/\r\n?|\n/).filter((l) => l.trim());
  const topKey = (l) => (indentOf(l) === 0 ? keyValue(stripComment(l))?.key : undefined);
  const at = lines.findIndex((l) => topKey(l) === 'on');
  if (at < 0) return { crons: [], schedules: [], dispatch: false, schedule: false, problems: ['no top-level "on:" key'] };
  const next = lines.findIndex((l, i) => i > at && AFTER_ON.has(topKey(l)));
  const section = lines.slice(at, next < 0 ? undefined : next);
  const [first, ...block] = section.map(stripComment).filter((l, i) => !i || l);
  const { rest } = keyValue(first);
  const names = new Set();
  const items = []; // of the schedule: {cron, timezone}
  let problems = [];
  if (rest) {
    const events = block.length ? null : eventNames(rest);
    if (events) events.forEach((n) => names.add(n));
    else problems.push(unread(rest, 'on'));
  } else if (!block.length) {
    problems.push('"on:" has no value');
  }
  const base = rest || !block.length ? 0 : indentOf(block[0]);
  let current = null; // the event whose value is being read
  for (const l of rest ? [] : block) {
    const text = l.trim();
    const ind = indentOf(l);
    const dash = /^-(?:\s|$)/.test(text);
    // A list at the indentation of its key ("schedule:" then "- cron: .." below it) belongs to that key.
    if (ind > base || (ind === base && current && dash)) {
      if (current !== 'schedule') continue;
      if (dash) items.push({ cron: null, timezone: null });
      const pair = text.replace(/^-\s*/, '');
      const kv = keyValue(pair);
      if (!pair) continue;
      if (!kv || !items.length) problems.push(unread(text, 'schedule'));
      else if (kv.key !== 'cron' && kv.key !== 'timezone') problems.push(`unknown key "${kv.key.slice(0, 30)}" under "schedule:" (a schedule item has "cron:" and "timezone:" only)`);
      else if (!plain(kv.rest)) problems.push(`cannot read ${kv.key} value "${kv.rest.slice(0, 60)}"`);
      else items.at(-1)[kv.key] = plain(kv.rest);
      continue;
    }
    const kv = ind === base && keyValue(text);
    const event = ind === base && dash && eventNames(text.slice(1).trim()); // "on:" as a list of event names
    if (kv) {
      names.add(kv.key);
      current = kv.key;
      if (current === 'schedule' && kv.rest) problems.push(unread(text, 'on'));
    } else if (event) {
      event.forEach((n) => names.add(n));
    } else {
      problems.push(unread(text, 'on'));
      current = null;
    }
  }
  const schedule = names.has('schedule');
  if (schedule && !items.length) problems.push('"schedule" trigger without a readable cron line');
  if (items.some((c) => c.cron === null)) problems.push('a schedule item without a readable cron line');
  // What was not read matters only if a schedule may be behind it: named there, or through an alias. Comments included: inside a
  // text over several lines, a " #" is not one.
  if (!schedule && !/\bschedule\b|(?:^|[\s,:[{-])\*\w/.test(section.join('\n'))) problems = [];
  const seen = new Set();
  const schedules = items.filter((c) => c.cron !== null && !seen.has(`${c.cron}|${c.timezone}`) && seen.add(`${c.cron}|${c.timezone}`));
  return { crons: [...new Set(schedules.map((c) => c.cron))], schedules, dispatch: names.has('workflow_dispatch'), schedule, problems: problems.slice(0, 3) }; // the first ones say enough
}
