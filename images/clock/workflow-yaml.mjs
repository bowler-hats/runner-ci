// What the clock needs from a workflow file, read without a YAML library: the `cron:` lines of `on.schedule` and whether
// `on` holds `workflow_dispatch`. Handles the forms workflows use: `on: push`, `on: [a, b]`, `on: {a: .., b: ..}`, `on:`
// as a block of keys or of list items, quoted keys, comments. A schedule item is a `cron:` and an optional `timezone:` (IANA
// name). Anything it cannot read comes back in `problems`, so that the workflow is reported instead of guessed.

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
  const m = text.match(/^(?:"([^"]*)"|'([^']*)'|([^\s:#"'[\]{},&*!|>%@`-][^:#]*?|-[^\s:][^:#]*?))\s*:(?:\s+(.*)|\s*)$/);
  return m ? { key: m[1] ?? m[2] ?? m[3].trim(), rest: (m[4] ?? '').trim() } : null;
};

const unknownKey = (key) => `unknown key "${key.slice(0, 30)}" under "schedule:" (a schedule item has "cron:" and "timezone:" only)`;

// A one-line value: unquoted, or null when it is a form the clock does not read (an alias, an anchor, a tag, a block scalar).
const plain = (v) => (/^(["']).*\1$/.test(v) ? unquote(v) : /^[^\s"'|>&*!{[][^"']*$/.test(v) ? v : null);

// The parts of an inline list or mapping ("[a, b]", "{a: .., b: ..}"), and whether its bracket is closed. As in stripComment, a
// quote opens only after a separator: the one in "don't" is a letter.
function flowItems(t) {
  const items = [];
  let depth = 0;
  let start = 1;
  let quote = null;
  for (let i = 1; i < t.length; i++) {
    const c = t[i];
    if (quote) {
      if (c === quote && quote === "'" && t[i + 1] === "'") i++;
      else if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') i++;
    } else if (c === '"' || c === "'") {
      if (/[\s:,[{]/.test(t[i - 1])) quote = c;
    } else if (c === '[' || c === '{') {
      depth++;
    } else if ((c === ']' || c === '}') && depth-- === 0) {
      return { items: [...items, t.slice(start, i)].map((x) => x.trim()).filter(Boolean), closed: true };
    } else if (c === ',' && depth === 0) {
      items.push(t.slice(start, i));
      start = i + 1;
    }
  }
  return { items: [...items, t.slice(start)].map((x) => x.trim()).filter(Boolean), closed: false };
}

// "key: value" inside an inline value (a quoted key needs no space after its colon).
const flowPair = (text) => {
  const m = text.match(/^(?:"([^"]*)"\s*:|'([^']*)'\s*:|([\w-]+)\s*:(?=\s|$|[[{"']))\s*(.*)$/);
  return m && { key: m[1] ?? m[2] ?? m[3], value: m[4] };
};

// The schedule items of an inline value: "[{cron: .., timezone: ..}, ..]". What is not such an item goes to `problems`, as a key
// other than those two does: GitHub's own scheduler would not read it either.
function flowSchedules(value, problems) {
  const out = [];
  for (const item of value.startsWith('[') ? flowItems(value).items : [value]) {
    const read = { cron: null, timezone: null };
    for (const part of item.startsWith('{') ? flowItems(item).items : [item]) {
      const pair = flowPair(part);
      const v = pair && plain(pair.value);
      if (pair && pair.key !== 'cron' && pair.key !== 'timezone') problems.push(unknownKey(pair.key));
      else if (!v) problems.push(`cannot read "${part.slice(0, 60)}" under "schedule:"`);
      else read[pair.key] = v;
    }
    out.push(read);
  }
  return out;
}

// Triggers named by an inline value: "push", "[push, pull_request]", "{push: {}, schedule: [{cron: '0 0 * * *'}]}".
function flowTriggers(t, problems) {
  if (!/^[[{]/.test(t)) return { names: [unquote(t)], crons: [] };
  const pairs = flowItems(t).items.map((x) => (t[0] === '{' && flowPair(x)) || { key: unquote(x), value: '' });
  return { names: pairs.map((x) => x.key), crons: pairs.filter((x) => x.key === 'schedule' && x.value).flatMap((x) => flowSchedules(x.value, problems)) };
}

// Is `name` a key somewhere in this text (at the start of a line, of a list item or of an inline mapping)?
const hasKey = (text, name) => new RegExp(`(?:^|[-{,])\\s*["']?${name}["']?\\s*:`, 'm').test(text);

// A cheap test, before any reading: can this file hold a `schedule` trigger? (A superset: a comment or a job named
// "schedule" passes too. A file that fails it is never scheduled.)
export const mentionsSchedule = (yaml) => /\bschedule\b/.test(yaml);

export function readTriggers(yaml) {
  const problems = [];
  const lines = yaml.replace(/\r/g, '').split('\n').map(stripComment);
  const at = lines.findIndex((l) => l.trim() && indentOf(l) === 0 && keyValue(l)?.key === 'on');
  if (at < 0) return { crons: [], schedules: [], dispatch: false, schedule: false, problems: ['no top-level "on:" key'] };
  let { rest } = keyValue(lines[at]);
  // `on: {` or `on: [` closed on a later line: one inline value, its lines joined.
  if (/^[[{]/.test(rest)) {
    for (let i = at + 1; i < lines.length && !flowItems(rest).closed; i++) rest += ` ${lines[i].trim()}`;
    if (!flowItems(rest).closed) problems.push('"on:" opens a bracket that is never closed');
  }
  const names = new Set();
  const crons = []; // {cron, timezone}
  let schedule = false;
  let item = null; // the schedule item being read
  if (rest) {
    const t = flowTriggers(rest, problems);
    t.names.forEach((n) => names.add(n));
    crons.push(...t.crons);
    schedule = names.has('schedule');
  } else {
    const block = [];
    for (const l of lines.slice(at + 1)) {
      if (l.trim() && indentOf(l) === 0) break;
      if (l.trim()) block.push(l);
    }
    if (!block.length) problems.push('"on:" has no value');
    const base = Math.min(...block.map(indentOf));
    let current = null;
    for (const l of block) {
      const text = l.trim();
      const ind = indentOf(l);
      // A list item at the indentation of its key ("schedule:" then "- cron: .." below it) belongs to that key.
      if (ind === base && !(current && text.startsWith('- '))) {
        if (text.startsWith('- ')) {
          // "on:" as a list of event names
          names.add(unquote(text.slice(2)));
          continue;
        }
        const kv = keyValue(text);
        if (!kv) {
          problems.push(`cannot read "${text.slice(0, 60)}" under "on:"`);
          current = null;
          continue;
        }
        names.add(kv.key);
        current = kv.key;
        if (kv.key === 'schedule') {
          schedule = true;
          if (kv.rest) crons.push(...flowSchedules(kv.rest, problems));
        }
        item = null;
      } else if (current === 'schedule') {
        const starts = /^-(?:\s|$)/.test(text);
        if (starts) { item = { cron: null, timezone: null }; crons.push(item); }
        const m = text.match(/^(?:-\s+)?([A-Za-z_-]+)\s*:\s*(.*)$/);
        if (m && (m[1] === 'cron' || m[1] === 'timezone')) {
          if (!item) { item = { cron: null, timezone: null }; crons.push(item); }
          const v = plain(m[2].trim());
          if (v === null || (m[1] === 'timezone' && !v)) problems.push(`cannot read ${m[1]} value "${m[2].trim().slice(0, 60)}"`);
          else item[m[1]] = v;
        } else if (m) {
          problems.push(unknownKey(m[1]));
        } else if (!/^-\s*$/.test(text)) {
          problems.push(`cannot read "${text.slice(0, 60)}" under "schedule:"`);
        }
      }
    }
  }
  // The last net: a schedule that no form above read (behind an anchor or a tag, for example) is reported, never dropped.
  if (!schedule && !problems.length) {
    const next = lines.findIndex((l, i) => i > at && l.trim() && indentOf(l) === 0);
    const section = `${rest}\n${lines.slice(at + 1, next < 0 ? undefined : next).join('\n')}`;
    if (hasKey(section, 'schedule') && hasKey(section, 'cron')) problems.push('a schedule under "on:" that the clock cannot read');
  }
  const seen = new Set();
  const schedules = crons.filter((c) => c.cron !== null && !seen.has(`${c.cron}|${c.timezone}`) && seen.add(`${c.cron}|${c.timezone}`));
  if (schedule && !schedules.length) problems.push('"schedule" trigger without a readable cron line');
  return { crons: [...new Set(schedules.map((c) => c.cron))], schedules, dispatch: names.has('workflow_dispatch'), schedule, problems };
}
