// Decisions of the clock, as pure functions: which accounts are served, whether a workflow can be launched by the clock,
// which slot is due, what to do about it, which runs are duplicates, which workflows are late. No network, no clock of
// their own: every instant is passed in.
import { parseCron, lastSlot } from './cron.mjs';
import { mentionsSchedule, readTriggers } from './workflow-yaml.mjs';

const MINUTE = 60_000;
export const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

// "5m", "300s", "2h" -> milliseconds. The unit is required, so that "5" is never read as seconds or minutes by guess.
export function parseDuration(text, name) {
  const m = String(text).trim().match(/^(\d+)\s*([smh])$/i);
  if (!m || Number(m[1]) < 1) throw new Error(`${name}: "${text}" is not a duration (a number and s, m or h, like 5m)`);
  return Number(m[1]) * { s: 1000, m: MINUTE, h: 60 * MINUTE }[m[2].toLowerCase()];
}

// Accounts the clock acts on: CLOCK_ACCOUNTS, else the organization alone.
export function parseAccounts(value, org) {
  const list = String(value ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.length ? [...new Set(list)] : [org.toLowerCase()];
}

// Installations of the App split into the served ones (account listed, not suspended) and the others, with the reason.
export function selectInstallations(installations, accounts) {
  const served = [];
  const ignored = [];
  for (const i of installations) {
    const login = i.account?.login ?? '';
    if (!accounts.includes(login.toLowerCase())) ignored.push({ login, reason: 'account not listed in CLOCK_ACCOUNTS' });
    else if (i.suspended_at) ignored.push({ login, reason: 'installation suspended' });
    else served.push(i);
  }
  return { served, ignored };
}

// Can the clock launch this workflow? `state` is the workflow's state in the API, `text` its file at the default branch
// (null: no such file there, for a workflow GitHub knows from another branch or a pull request, which it never schedules).
// status: covered (has crons and workflow_dispatch), uncovered (scheduled but out of the clock's reach, with the reason),
// unscheduled (no schedule: nothing to do), ignored (deleted, or disabled by a person).
export function classifyWorkflow({ state, text }) {
  if (state !== 'active' && state !== 'disabled_inactivity') return { status: 'ignored', crons: [], reason: state };
  if (text == null) return { status: 'ignored', crons: [], reason: 'not on the default branch' };
  if (!mentionsSchedule(text)) return { status: 'unscheduled', crons: [], reason: '' }; // whatever its form, nothing to launch
  const t = readTriggers(text);
  if (!t.schedule && !t.problems.length) return { status: 'unscheduled', crons: [], reason: '' };
  const problems = [...t.problems];
  const crons = []; // {cron, timezone}
  for (const c of t.schedules) {
    try {
      parseCron(c.cron, c.timezone);
      crons.push(c);
    } catch (e) {
      problems.push(e.message);
    }
  }
  if (problems.length) return { status: 'uncovered', crons, reason: problems.join('; ') };
  if (state === 'disabled_inactivity') return { status: 'uncovered', crons, reason: 'disabled by GitHub for inactivity' };
  if (!t.dispatch) return { status: 'uncovered', crons, reason: 'no workflow_dispatch trigger' };
  return { status: 'covered', crons, reason: '' };
}

// A schedule item as the clock keeps it: {cron, timezone} (a bare string is a cron in UTC).
const parsed = (c) => (typeof c === 'string' ? parseCron(c) : parseCron(c.cron, c.timezone));

// Latest slot over all the crons of a workflow, as a Date (null when none). One dispatch serves every cron: a run created
// since the latest slot serves the earlier slots of the other crons too.
export function slotAt(crons, at) {
  let best = null;
  for (const c of crons) {
    const s = lastSlot(parsed(c), at);
    if (s && (!best || s > best)) best = s;
  }
  return best;
}

// The slot before `slot` (a Date), over all the crons.
export const slotBefore = (crons, slot) => slotAt(crons, slot.getTime() - 1);

// The grace time that applies to a slot: CLOCK_GRACE, or half of the gap to the slot before when that is shorter, so that a
// schedule as frequent as every 5 minutes is served within its own interval.
export function graceFor(crons, slot, grace) {
  const before = slotBefore(crons, slot);
  return before ? Math.min(grace, (slot - before) / 2) : grace;
}

// The events whose runs serve a slot, on the default branch only: GitHub's own schedule, and a launch (by the clock or by a
// person). A run of a pull request or of a push checks that change: it does not do the scheduled work.
export const SERVING_EVENTS = ['schedule', 'workflow_dispatch'];

// Accounts where the clock saw scheduled workflows and sees none any more, as sentences. `seen`: login -> number last seen;
// `counts`: login -> number seen now, only for the accounts whose reading was complete.
export function blindAccounts(seen, counts) {
  return Object.entries(counts).filter(([login, n]) => n === 0 && seen[login] > 0)
    .map(([login]) => `no scheduled workflow seen any more on ${login} (${seen[login]} before): App uninstalled, suspended, or left without its repositories?`);
}

// What to do with a workflow now. `runs`: its latest serving runs ({id, event, status, created_at}, newest first);
// `launched`: the slot (ISO) and time the clock last dispatched it ({slot, at}) or undefined; `createdAt`: when the workflow
// was created (a slot before that was not this workflow's: it did not exist). A modified workflow keeps its slots.
export function decide({ now, crons, grace, runs, launched, createdAt }) {
  const slot = slotAt(crons, now);
  if (!slot) return { action: 'none', reason: 'no slot', slot: null };
  const iso = slot.toISOString();
  if (createdAt && slot < new Date(createdAt)) return { action: 'none', reason: 'workflow created after the slot', slot: iso };
  if (now - slot < graceFor(crons, slot, grace)) return { action: 'none', reason: 'within the grace time', slot: iso };
  if (launched?.slot === iso) return { action: 'none', reason: 'already launched by the clock', slot: iso };
  if (runs.some((r) => Date.parse(r.created_at) >= slot.getTime())) return { action: 'none', reason: 'a run exists since the slot', slot: iso };
  return { action: 'dispatch', reason: 'no run since the slot', slot: iso };
}

// Runs of event `schedule` still queued or running whose slot was served by another run: the clock's own dispatch of that
// slot (created before them), or an earlier `schedule` run of the same slot. The earliest run of a slot is kept. Runs of any
// other event are never returned. A late run counts for the slot it is created in (it cannot be told from the next one).
export function duplicates({ crons, runs, launched }) {
  const bySlot = new Map();
  for (const r of runs) {
    if (r.event !== 'schedule') continue;
    const slot = slotAt(crons, Date.parse(r.created_at));
    if (!slot) continue;
    const key = slot.toISOString();
    bySlot.set(key, [...(bySlot.get(key) ?? []), r]);
  }
  const cancel = [];
  for (const [slot, group] of bySlot) {
    group.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const dispatchedAt = launched?.slot === slot ? Date.parse(launched.at) : null;
    group.forEach((r, i) => {
      const served = i > 0 || (dispatchedAt !== null && Date.parse(r.created_at) >= dispatchedAt);
      if (served && ACTIVE.has(r.status)) cancel.push(r.id);
    });
  }
  return cancel;
}

// A covered workflow is late when two slots in a row went unserved: no serving run since the second-last slot that is due
// (a slot is due once older than its grace time; the last one when due, else the one before). `since`: its latest serving run, else
// the date the workflow appeared. No estimate of a period: the slots themselves say what two in a row are (weekdays only,
// office hours, an irregular list).
export function isLate({ now, crons, grace, since }) {
  if (since == null) return false;
  const last = slotAt(crons, now);
  if (!last) return false;
  const due = now - last >= graceFor(crons, last, grace) ? last : slotBefore(crons, last);
  const previous = due && slotBefore(crons, due);
  return Boolean(previous) && Date.parse(since) < previous.getTime();
}

// When a covered workflow's runs are read again: every round from the end of the grace time for ten minutes, then every five
// minutes until the next slot (a late `schedule` run of a slot already served is cancelled whenever it shows up in that time).
// `grace`: the grace time of this slot (graceFor).
export function dueForCheck({ now, slot, grace, lastCheck, checkedSlot }) {
  const age = now - slot;
  if (age < grace) return false;
  if (checkedSlot !== slot.toISOString()) return true;
  if (age < grace + 10 * MINUTE) return true;
  return now - lastCheck >= 5 * MINUTE;
}
