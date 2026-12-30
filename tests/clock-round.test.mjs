// Clock: discovery and rounds against a simulated GitHub (fetch simulated, no network): launches, duplicates, accounts,
// coverage, errors, Healthchecks signals, state, secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClock, ROUND_MS } from '../images/clock/clock.mjs';
import { createClient, createTokens } from '../images/clock/github.mjs';
import { createPinger } from '../images/clock/healthchecks.mjs';
import { loadState } from '../images/clock/state.mjs';
import { createLogger } from '../images/clock/redact.mjs';
import { KEYS, fakeFetch, wf, repo, DAILY } from './clock-fake.mjs';

// A clock over a world; `world.clock` is the simulated time in milliseconds.
function setup(world, { hc = true, config = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-'));
  world.now ??= () => world.time;
  const { fetch, calls } = fakeFetch(world);
  const logs = [];
  const log = createLogger((l) => logs.push(l), () => new Date(world.time));
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); world.onSleep?.(ms); };
  const client = createClient({ fetch, sleep, now: world.now });
  const app = { id: 42, slug: null, pem: KEYS.privateKey };
  const tokens = createTokens({ client, app, now: world.now });
  const state = loadState(dir);
  const pinger = createPinger({ key: hc ? 'KEY123' : '', fetch, sleep, log });
  const cfg = { accounts: ['org'], grace: 300_000, hcSlug: 'clock', dataDir: dir, ...config };
  const clock = createClock({ config: cfg, app, client, tokens, state, pinger, log, now: world.now, sleep });
  const count = (re) => calls.filter((c) => re.test(`${c.method} ${c.path}`));
  const pings = () => calls.filter((c) => c.path.startsWith('/KEY123')).map((c) => `${c.path}${c.query}`);
  const pingBodies = () => calls.filter((c) => c.path.startsWith('/KEY123')).map((c) => c.body);
  const lastBody = (check) => calls.filter((c) => c.path.startsWith(`/KEY123/${check}`)).at(-1)?.body;
  return { clock, calls, count, state, dir, logs, sleeps, pings, pingBodies, lastBody, world };
}
const world = (repos, extra = {}) => ({
  time: Date.parse('2026-12-11T05:20:00Z'),
  installations: [{ id: 1, account: { login: 'org' } }],
  repos: { 1: repos },
  ...extra,
});
const advance = (w, to) => { w.time = Date.parse(to); };

test('launch: no run since the slot, grace over: one dispatch on the default branch, never twice, state kept', async () => {
  const w = world([repo('org/a', [wf(10, { runs: [{ id: 1, event: 'schedule', status: 'completed', created_at: '2026-12-10T05:25:00Z' }] })])]);
  const t = setup(w);
  advance(w, '2026-12-11T05:25:00Z');
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 0, 'within the grace time (slot 05:23)');
  advance(w, '2026-12-11T05:29:00Z');
  await t.clock.round();
  const [d] = t.count(/dispatches/);
  assert.equal(t.count(/dispatches/).length, 1);
  assert.equal(d.path, '/repos/org/a/actions/workflows/10/dispatches');
  assert.deepEqual(JSON.parse(d.body), { ref: 'main' });
  assert.match(d.auth, /^Bearer ghs_FAKE1x/, 'installation token, not the App JWT');
  advance(w, '2026-12-11T05:30:00Z');
  await t.clock.round();
  advance(w, '2026-12-11T06:30:00Z');
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 1, 'the slot is served: not launched again');
  const saved = JSON.parse(fs.readFileSync(path.join(t.dir, 'state.json'), 'utf8'));
  assert.equal(saved.launched['org/a#10'].slot, '2026-12-11T05:23:00.000Z');
  assert.equal(fs.statSync(path.join(t.dir, 'state.json')).mode & 0o777, 0o600);
  // A restart: the state is read back from the file, so the slot is not launched again even if its run vanished.
  w.repos[1][0].workflows[0].runs = [];
  const restarted = setup(w);
  restarted.state.launched = loadState(t.dir).launched;
  await restarted.clock.round();
  assert.equal(restarted.count(/dispatches/).length, 0);
});

test('a schedule or workflow_dispatch run on the default branch serves the slot; a pull request, a push or another branch does not', async () => {
  const launches = async (run) => {
    const w = world([repo('org/a', [wf(10, { runs: [{ id: 1, status: 'queued', created_at: '2026-12-11T05:24:00Z', ...run }] })])]);
    const t = setup(w);
    advance(w, '2026-12-11T05:40:00Z');
    await t.clock.round();
    return t.count(/dispatches/).length;
  };
  for (const event of ['schedule', 'workflow_dispatch']) assert.equal(await launches({ event }), 0, event);
  assert.equal(await launches({ event: 'pull_request', head_branch: 'topic' }), 1, 'pull request');
  assert.equal(await launches({ event: 'push' }), 1, 'push');
  assert.equal(await launches({ event: 'workflow_dispatch', head_branch: 'topic' }), 1, 'launched on another branch');
});

test('reads: the runs of one event on the default branch; the launches only when the slot is still empty', async () => {
  const reads = (t) => t.calls.filter((c) => c.path.endsWith('/runs')).map((c) => c.query);
  const served = world([repo('org/a', [wf(10, { runs: [{ id: 1, event: 'schedule', status: 'completed', created_at: '2026-12-11T05:24:00Z' }] })], { default_branch: 'release/1&2' })]);
  served.repos[1][0].workflows[0].runs[0].head_branch = 'release/1&2';
  const t = setup(served);
  advance(served, '2026-12-11T05:40:00Z');
  await t.clock.round();
  assert.deepEqual(reads(t), ['?per_page=100&event=schedule&branch=release%2F1%262']);
  assert.equal(t.count(/dispatches/).length, 0);
  const empty = world([repo('org/a', [wf(10)])]);
  const u = setup(empty);
  advance(empty, '2026-12-11T05:40:00Z');
  await u.clock.round();
  assert.equal(reads(u).length, 2, 'both events before a launch');
  advance(empty, '2026-12-11T05:46:00Z');
  await u.clock.round();
  assert.equal(reads(u).length, 3, 'launched by the clock: only the late schedule run is still looked for');
});

test('blind (RC-79): an account that had scheduled workflows and shows none fails the rounds, across a restart, until they are back', async () => {
  const full = () => [repo('org/a', [wf(10), wf(11)])];
  const losses = {
    'no repository left': (w) => { w.repos[1] = []; },
    'no scheduled workflow left': (w) => { w.repos[1] = [repo('org/a', [wf(10, { file: 'on: push\n' })])]; },
    'App uninstalled': (w) => { w.installations = []; },
    'installation suspended': (w) => { w.installations = [{ ...w.installations[0], suspended_at: '2026-12-11T05:30:00Z' }]; },
  };
  for (const [name, lose] of Object.entries(losses)) {
    const w = world(full());
    const t = setup(w);
    assert.equal((await t.clock.round()).failure, null, name);
    assert.deepEqual(loadState(t.dir).seen, { org: 2 });
    t.state.launched['org/a#10'] = { slot: '2026-12-11T05:23:00.000Z', at: '2026-12-11T05:25:00Z' };
    lose(w);
    advance(w, '2026-12-11T05:36:00Z');
    assert.match((await t.clock.round()).failure, /^no scheduled workflow seen any more on org \(2 before\)/, name);
    assert.ok(t.pings().at(-1).startsWith('/KEY123/clock/log'), 'logged at first');
    advance(w, '2026-12-11T06:07:00Z');
    await t.clock.round();
    assert.ok(t.pings().at(-1).startsWith('/KEY123/clock/fail'), 'red once it has lasted 30 minutes');
    assert.ok(t.state.launched['org/a#10'], 'the launches are kept meanwhile');
    // A restart (an update of the stack) does not clear the alarm.
    const again = setup(w);
    again.state.seen = loadState(t.dir).seen;
    assert.match((await again.clock.round()).failure, /seen any more on org/, `${name}, after a restart`);
    w.repos[1] = full();
    w.installations = [{ id: 1, account: { login: 'org' } }];
    advance(w, '2026-12-11T06:30:00Z');
    assert.equal((await t.clock.round()).failure, null, `${name}, back`);
  }
});

test('blind (RC-79): one account lost among two is named; nothing ever seen, an unreadable repository or an account taken out is not a loss', async () => {
  const two = world([repo('org/a', [wf(10)])], { installations: [{ id: 1, account: { login: 'Org' } }, { id: 2, account: { login: 'other' } }] });
  two.repos[2] = [repo('other/x', [wf(20)])];
  const t = setup(two, { config: { accounts: ['org', 'other'] } });
  await t.clock.round();
  assert.deepEqual(t.state.seen, { org: 1, other: 1 });
  two.repos[2] = [];
  advance(two, '2026-12-11T05:36:00Z');
  assert.match((await t.clock.round()).failure, /any more on other \(1 before\)/);
  const out = setup(two);
  out.state.seen = { org: 1, other: 1 };
  assert.equal((await out.clock.round()).failure, null, 'taken out of CLOCK_ACCOUNTS');
  assert.deepEqual(out.state.seen, { org: 1 });
  const fresh = setup(world([]));
  assert.equal((await fresh.clock.round()).failure, null, 'nothing seen yet');
  const w = world([repo('org/a', [wf(10)])]);
  w.fail = (m, p) => (p === '/repos/org/a/actions/workflows' ? new Response('{"message":"Not Found"}', { status: 404 }) : undefined);
  const refused = setup(w);
  refused.state.seen = { org: 1 }; // a restart: nothing known, and the only repository refuses
  assert.equal((await refused.clock.round()).failure, null, 'reported as coverage unknown instead');
  assert.deepEqual(refused.state.seen, { org: 1 });
  w.fail = (m, p) => (p === '/installation/repositories' ? new Response('{"message":"Forbidden"}', { status: 403 }) : undefined);
  const unlisted = setup(w);
  unlisted.state.seen = { org: 1 };
  assert.equal((await unlisted.clock.round()).failure, null, 'the list of repositories refused: unknown, not lost');
});

test('after an outage only the last missed slot is caught up, not a burst', async () => {
  const w = world([repo('org/a', [wf(10, { runs: [{ id: 1, event: 'schedule', status: 'completed', created_at: '2026-12-07T05:24:00Z' }] })])]);
  const t = setup(w);
  advance(w, '2026-12-11T09:00:00Z');
  await t.clock.round();
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 1);
});

test('duplicates: a late schedule run of a slot the clock served is cancelled, other events never', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  const t = setup(w);
  advance(w, '2026-12-11T05:29:00Z');
  await t.clock.round(); // dispatch
  const runs = w.repos[1][0].workflows[0].runs;
  advance(w, '2026-12-11T05:41:00Z');
  runs.push({ id: 501, event: 'schedule', status: 'queued', created_at: '2026-12-11T05:41:00Z' },
    { id: 502, event: 'push', status: 'queued', created_at: '2026-12-11T05:41:30Z' },
    { id: 503, event: 'schedule', status: 'completed', created_at: '2026-12-11T05:40:00Z' });
  await t.clock.round();
  assert.deepEqual(t.count(/cancel/).map((c) => c.path), ['/repos/org/a/actions/runs/501/cancel']);
  assert.equal(runs.find((r) => r.id === 502).status, 'queued');
  assert.equal(t.count(/dispatches/).length, 1);
});

test('accounts: an installation outside CLOCK_ACCOUNTS is ignored, reported, and never given a token', async () => {
  const w = world([repo('org/a', [wf(10)])], { installations: [{ id: 1, account: { login: 'org' } }, { id: 2, account: { login: 'stranger' } }] });
  w.repos[2] = [repo('stranger/x', [wf(20)])];
  const t = setup(w);
  advance(w, '2026-12-11T05:40:00Z');
  await t.clock.round();
  assert.equal(t.count(/installations\/2\/access_tokens/).length, 0);
  assert.ok(!t.calls.some((c) => c.path.includes('stranger')));
  const s = t.clock.status();
  assert.deepEqual(s.served, ['org']);
  assert.deepEqual(s.ignored, [{ login: 'stranger', reason: 'account not listed in CLOCK_ACCOUNTS' }]);
  assert.ok(t.logs.some((l) => /installation of stranger ignored/.test(l)));
});

test('coverage: archived repositories skipped, uncovered workflows reported, the late check fails with the list', async () => {
  const noDispatch = DAILY.replace('  workflow_dispatch:\n', '');
  const w = world([
    repo('org/a', [wf(10), wf(11, { file: noDispatch }), wf(12, { state: 'disabled_inactivity' }), wf(13, { state: 'disabled_manually' }), wf(14, { file: 'on: push\n' }), wf(15, { file: null }), wf(16, { path: '.github/workflows/a#b?.yml', file: noDispatch })]),
    repo('org/old', [wf(30, { file: noDispatch })], { archived: true }),
  ]);
  const t = setup(w);
  advance(w, '2026-12-11T05:24:00Z');
  await t.clock.round();
  const s = t.clock.status();
  assert.deepEqual([s.covered, s.uncovered, s.problems], [1, 3, 0], 'counts only: what is not covered is not a problem of the clock');
  assert.ok(!/org\/|w1\d\.yml/.test(JSON.stringify(s)), 'no repository or workflow name in the status');
  const log = t.logs.join('\n');
  assert.match(log, /to report: not covered, org\/a w11\.yml: no workflow_dispatch trigger/, 'the names are in the log');
  assert.match(log, /to report: not covered, org\/a w12\.yml: disabled by GitHub for inactivity/);
  // Three checks: the round, the delays (green: nothing is late), what is not covered (red, with the list).
  assert.deepEqual(t.pings(), ['/KEY123/clock?create=1', '/KEY123/clock-late?create=1', '/KEY123/clock-uncovered/fail?create=1']);
  assert.equal(t.lastBody('clock-late'), '', 'nothing late: the uncovered workflows are not in -late');
  const body = t.lastBody('clock-uncovered');
  assert.match(body, /org\/a w11\.yml: no workflow_dispatch trigger/);
  assert.match(body, /org\/a w12\.yml: disabled by GitHub for inactivity/);
  assert.ok(!/old|w13|w14|w15/.test(body), 'archived, manually disabled, unscheduled and absent from the default branch are not reported');
  assert.match(body, /org\/a a#b\?\.yml: no workflow_dispatch trigger/, 'a file name with # or ? is read, each path segment encoded');
  assert.equal(t.logs.filter((l) => /org\/a w15\.yml: not on the default branch, left out/.test(l)).length, 1, 'left out, and said once in the log');
});

test('signals: success each round, failure when the API fails, late and uncovered checks green when all is covered', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  const t = setup(w);
  advance(w, '2026-12-11T05:24:00Z');
  await t.clock.round();
  assert.deepEqual(t.pings(), ['/KEY123/clock?create=1', '/KEY123/clock-late?create=1', '/KEY123/clock-uncovered?create=1']);
  // The API goes down: 5xx on the runs of the workflow, once retried: a log (and no late signal: unknown).
  w.fail = (m, p) => (p.endsWith('/runs') ? new Response('{"message":"down"}', { status: 500 }) : undefined);
  advance(w, '2026-12-11T05:40:00Z');
  const before = t.calls.length;
  const report = await t.clock.round();
  assert.match(report.failure, /1 API error/);
  assert.deepEqual(t.calls.slice(before).filter((c) => c.path.startsWith('/KEY123')).map((c) => c.path), ['/KEY123/clock/log']);
});

test('signals: authentication failure (App refused) fails the round', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  w.fail = (m, p) => (p === '/app/installations' ? new Response('{"message":"A JSON web token could not be decoded"}', { status: 401 }) : undefined);
  const t = setup(w);
  const report = await t.clock.round();
  assert.match(report.failure, /HTTP 401/);
  assert.deepEqual(t.pings(), ['/KEY123/clock/log?create=1']);
});

test('signals: failed rounds are logged, the check fails only once they have lasted 30 minutes in a row', async () => {
  const w = world([], { installations: [] }); // no account served yet: every round reads the installations
  const t = setup(w);
  const down = (m, p) => (p === '/app/installations' ? new Response('{"message":"down"}', { status: 500 }) : undefined);
  const start = Date.parse('2026-12-11T06:00:00Z');
  const signals = [];
  const minute = async (m, fail) => {
    w.time = start + m * 60_000;
    w.fail = fail ? down : undefined;
    const before = t.pings().length;
    await t.clock.round();
    signals[m] = t.pings().slice(before).find((p) => /\/clock(\/|\?)/.test(p)).replace('/KEY123/clock', '').replace('?create=1', '');
  };
  await minute(0, false);
  for (let m = 1; m <= 20; m++) await minute(m, true);
  await minute(21, false); // one good round: the count starts again
  for (let m = 22; m <= 60; m++) await minute(m, true);
  assert.match(t.lastBody('clock'), /^rounds failing since 2026-12-11T06:22:00\.000Z\n.*HTTP 500/s, 'since when, then the reason');
  await minute(61, false);
  const at = (kind) => signals.flatMap((s, m) => (s === kind ? [m] : []));
  assert.deepEqual(at(''), [0, 21, 61], 'green on every good round, at once');
  assert.deepEqual(at('/fail'), [52, 53, 54, 55, 56, 57, 58, 59, 60], 'red from 30 minutes after the first failed round of the row');
  assert.equal(at('/log').length, 20 + 30);
});

test('signals: after a discovery GitHub failed, the next one comes 5 minutes later: short errors far apart raise no alarm', async () => {
  for (const errors of [[15, 30], [15, 35]]) { // the minutes of the discoveries, every 15 minutes then 5 minutes after an error
    const w = world([repo('org/a', [wf(10)])]);
    const t = setup(w);
    const start = Date.parse('2026-12-11T06:00:00Z');
    const signals = [];
    for (let m = 0; m <= 60; m++) {
      w.time = start + m * 60_000;
      w.fail = errors.includes(m) ? (_m, p) => (p === '/installation/repositories' ? new Response('{"message":"down"}', { status: 502 }) : undefined) : undefined;
      const before = t.pings().length;
      await t.clock.round();
      signals.push(t.pings().slice(before).find((p) => /\/clock(\/|\?)/.test(p)).replace('/KEY123/clock', '').replace('?create=1', ''));
    }
    assert.deepEqual(signals.slice(14, 21), ['', '/log', '/log', '/log', '/log', '/log', ''], 'green again at the next discovery');
    assert.ok(!signals.includes('/fail'), signals.join(' '));
  }
});

test('without CLOCK_HC_PING_KEY nothing is sent to Healthchecks', async () => {
  const t = setup(world([repo('org/a', [wf(10)])]), { hc: false });
  await t.clock.round();
  assert.equal(t.pings().length + t.calls.filter((c) => c.path.includes('hc-ping')).length, 0);
});

test('a repository in error does not stop the others', async () => {
  const w = world([repo('org/bad', [wf(10)]), repo('org/good', [wf(20)])]);
  w.fail = (m, p) => (p === '/repos/org/bad/actions/workflows' ? new Response('{"message":"Not Found"}', { status: 404 }) : undefined);
  const t = setup(w);
  advance(w, '2026-12-11T05:40:00Z');
  const report = await t.clock.round();
  assert.deepEqual(t.count(/dispatches/).map((c) => c.path), ['/repos/org/good/actions/workflows/20/dispatches']);
  assert.equal(report.failure, null, 'a refusal on one repository is not an API failure');
  // A single discovery in error is not reported: -late stays green (the 404 may be a passing one)...
  assert.ok(t.pings().includes('/KEY123/clock-late?create=1'));
  assert.ok(!t.pings().some((p) => p.includes('clock-late/fail')));
  // ...two discoveries in a row in error are.
  advance(w, '2026-12-11T05:56:00Z');
  await t.clock.round();
  assert.ok(t.pings().includes('/KEY123/clock-late/fail?create=1'));
  assert.match(t.lastBody('clock-late'), /coverage unknown, org\/bad: GET \/repos\/org\/bad\/actions\/workflows\S*: HTTP 404/);
  // It recovers: the next discovery without the error, -late green again.
  w.fail = undefined;
  advance(w, '2026-12-11T06:12:00Z');
  await t.clock.round();
  assert.equal(t.pings().at(-2), '/KEY123/clock-late?create=1');
});

test('a refused dispatch is reported and retried a limited number of times', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  w.fail = (m, p) => (p.endsWith('/dispatches') ? new Response('{"message":"Workflow does not have workflow_dispatch trigger"}', { status: 422 }) : undefined);
  const t = setup(w);
  advance(w, '2026-12-11T05:29:00Z');
  for (let i = 0; i < 10; i++) { await t.clock.round(); w.time += 60_000; }
  assert.equal(t.count(/dispatches/).length, 6, 'six attempts for the slot');
  assert.match(t.lastBody('clock-late'), /dispatch of slot 2026-12-11T05:23:00\.000Z refused/, 'a refused launch is a -late matter');
  assert.equal(JSON.stringify(t.state.launched), '{}', 'a refused dispatch is not remembered as launched');
});

test('rate limit: a short wait is respected, a long one pauses the clock without a single call', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  let limited = 1;
  w.fail = (m, p) => (p === '/app/installations' && limited-- > 0 ? new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'retry-after': '3' } }) : undefined);
  const t = setup(w);
  advance(w, '2026-12-11T05:40:00Z');
  const report = await t.clock.round();
  assert.equal(report.failure, null);
  assert.ok(t.sleeps.includes(3000));
  // Primary limit exhausted, reset in 50 minutes: the round fails, the next ones make no call until then.
  w.fail = (m, p) => (p === '/repos/org/a/actions/workflows/10/runs' ? new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(w.time / 1000 + 3000) } }) : undefined);
  advance(w, '2026-12-12T05:40:00Z');
  const r2 = await t.clock.round();
  assert.match(r2.failure, /rate limited until/);
  const n = t.calls.length;
  w.time += 60_000;
  const r3 = await t.clock.round();
  assert.match(r3.failure, /rate limited until/);
  assert.equal(t.calls.slice(n).filter((c) => !c.path.startsWith('/KEY123')).length, 0, 'no call to GitHub while paused');
});

test('the private key and the tokens appear in no log, no status, no signal', async () => {
  const w = world([repo('org/a', [wf(10)]), repo('org/b', [wf(11, { file: 'on:\n  schedule:\n    - cron: "0 0 * * *"\n' })])]);
  const t = setup(w);
  advance(w, '2026-12-11T05:40:00Z');
  await t.clock.round();
  const everything = [...t.logs, JSON.stringify(t.clock.status()), ...t.pingBodies(), ...t.pings()].join('\n');
  assert.ok(!/PRIVATE KEY|ghs_FAKE|eyJ/.test(everything));
  assert.ok(!everything.includes('KEY123') || t.pings().every((p) => p.startsWith('/KEY123')), 'the ping key only in the ping URLs');
  assert.ok(!t.logs.join('\n').includes('KEY123'));
});

test('a stop request cuts the round short without a signal', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  const t = setup(w);
  const stop = new AbortController();
  stop.abort();
  await t.clock.round(stop.signal);
  assert.equal(t.calls.filter((c) => c.path.startsWith('/KEY123')).length, 0);
});

test('the loop runs a round per minute, waits what is left of it, and ends on the stop signal', async () => {
  const w = world([repo('org/a', [wf(10, { runs: [{ id: 1, event: 'schedule', status: 'completed', created_at: '2026-12-11T05:24:00Z' }] })])]);
  const stop = new AbortController();
  w.onSleep = (ms) => { w.time += ms; if (w.time > Date.parse('2026-12-11T05:23:00Z') + 3 * ROUND_MS) stop.abort(); };
  const t = setup(w);
  advance(w, '2026-12-11T05:23:00Z');
  await t.clock.loop(stop.signal);
  const waits = t.sleeps.filter((ms) => ms > 1000);
  assert.ok(waits.length >= 3 && waits.every((ms) => ms === ROUND_MS), `waits ${waits}`);
  assert.equal(t.pings().filter((p) => /^\/KEY123\/clock\?/.test(p)).length, waits.length, 'one signal per round');
});

test('status: counts, accounts and times only; the names of what is to report are logged once, when the list changes', async () => {
  const noDispatch = DAILY.replace('  workflow_dispatch:\n', '');
  const w = world([repo('org/secret-repo', [wf(10), wf(11, { file: noDispatch })])]);
  const t = setup(w, { hc: false });
  advance(w, '2026-12-11T05:24:00Z');
  await t.clock.round();
  advance(w, '2026-12-11T05:25:00Z');
  await t.clock.round();
  const s = t.clock.status();
  assert.deepEqual(Object.keys(s).sort(), ['app', 'covered', 'discoveredAt', 'ignored', 'installUrl', 'lastTour', 'problems', 'served', 'uncovered']);
  assert.deepEqual(Object.keys(s.lastTour).sort(), ['at', 'cancelled', 'dispatched']);
  assert.ok(!/secret-repo|w1[01]\.yml/.test(JSON.stringify(s)));
  assert.equal(t.logs.filter((l) => /to report: not covered, org\/secret-repo w11\.yml/.test(l)).length, 1, 'logged once for two rounds');
});

const EVERY5 = 'name: often\non:\n  schedule:\n    - cron: "*/5 * * * *"\n  workflow_dispatch:\njobs: {}\n';
const PARIS = 'name: paris\non:\n  schedule:\n    - cron: "0 9 * * *"\n      timezone: "Europe/Paris"\n  workflow_dispatch:\njobs: {}\n';

test('timezone (B2): the slot is read in the zone, so the native run of that slot is neither doubled nor cancelled', async () => {
  // 09:00 in Paris in December is 08:00Z. GitHub's own run, created at 08:00:40Z, is the run of the slot.
  const native = { id: 7, event: 'schedule', status: 'in_progress', created_at: '2026-12-11T08:00:40Z' };
  const w = world([repo('org/a', [wf(10, { file: PARIS, runs: [native] })])]);
  const t = setup(w);
  advance(w, '2026-12-11T09:05:00Z');
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 0, 'no second run an hour after the right one');
  assert.equal(t.count(/cancel/).length, 0, 'the legitimate run is not cancelled');
  // Without that run, the clock launches the slot at 08:00Z + grace, not at 09:00Z.
  const w2 = world([repo('org/a', [wf(10, { file: PARIS })])]);
  const t2 = setup(w2);
  advance(w2, '2026-12-11T08:06:00Z');
  await t2.clock.round();
  assert.equal(t2.count(/dispatches/).length, 1);
  assert.equal(t2.state.launched['org/a#10'].slot, '2026-12-11T08:00:00.000Z');
});

test('timezone (B2): a zone that does not exist makes the workflow not covered, with the reason', async () => {
  const w = world([repo('org/a', [wf(10, { file: PARIS.replace('Europe/Paris', 'Mars/Olympus') })])]);
  const t = setup(w);
  advance(w, '2026-12-11T09:30:00Z');
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 0);
  assert.equal(t.clock.status().uncovered, 1);
  assert.match(t.lastBody('clock-uncovered'), /org\/a w10\.yml: timezone: "Mars\/Olympus" is not an IANA time zone name/);
  assert.ok(t.pings().includes('/KEY123/clock-uncovered/fail?create=1'));
});

test('grace (C2): a */5 schedule is served within its own interval although CLOCK_GRACE is 5 minutes', async () => {
  const w = world([repo('org/a', [wf(10, { file: EVERY5 })])]);
  const t = setup(w); // CLOCK_GRACE 5 minutes
  advance(w, '2026-12-11T12:02:00Z');
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 0, 'slot 12:00, half of the 5-minute gap not over');
  advance(w, '2026-12-11T12:03:00Z');
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 1, 'served at 12:03, before the slot 12:05');
  assert.equal(t.state.launched['org/a#10'].slot, '2026-12-11T12:00:00.000Z');
});

test('duplicates (C3): a schedule run that GitHub creates hours after a slot the clock served is cancelled, with few reads', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  const t = setup(w);
  advance(w, '2026-12-11T05:29:00Z');
  await t.clock.round(); // dispatch of slot 05:23
  const runs = w.repos[1][0].workflows[0].runs;
  const reads = () => t.count(/workflows\/10\/runs/).length;
  let before = reads();
  for (let m = 5 * 60 + 30; m <= 7 * 60 + 30; m++) { w.time = Date.parse('2026-12-11T00:00:00Z') + m * 60_000; await t.clock.round(); }
  // From 05:30 to 07:30: every round for 10 minutes after the grace, then one read per five minutes.
  assert.ok(reads() - before <= 10 + 24 + 1, `sober: ${reads() - before} reads in two hours`);
  runs.push({ id: 601, event: 'schedule', status: 'queued', created_at: '2026-12-11T08:30:00Z' }); // 3 h after the slot
  before = reads();
  for (let m = 8 * 60 + 31; m <= 8 * 60 + 36; m++) { w.time = Date.parse('2026-12-11T00:00:00Z') + m * 60_000; await t.clock.round(); }
  assert.deepEqual(t.count(/cancel/).map((c) => c.path), ['/repos/org/a/actions/runs/601/cancel'], 'seen within five minutes and cancelled');
  assert.ok(reads() - before <= 2, 'one read per five minutes at that age');
  // And a run of the next slot is nobody's duplicate.
  runs.push({ id: 602, event: 'schedule', status: 'queued', created_at: '2026-12-12T05:24:00Z' });
  advance(w, '2026-12-12T05:30:00Z');
  await t.clock.round();
  assert.equal(t.count(/cancel/).length, 1);
});

test('launch (M1): a lost answer, a timeout or a 5xx on the dispatch is never retried; the next round reads the runs first', async () => {
  for (const mode of ['network', '502']) {
    const w = world([repo('org/a', [wf(10)])]);
    let first = true;
    w.fail = (m, p) => {
      if (!p.endsWith('/dispatches') || !first) return undefined;
      first = false;
      w.repos[1][0].workflows[0].runs.push({ id: 700, event: 'workflow_dispatch', status: 'queued', created_at: new Date(w.time).toISOString() }); // GitHub did create it
      if (mode === 'network') throw new TypeError('fetch failed');
      return new Response('{"message":"bad gateway"}', { status: 502 });
    };
    const t = setup(w);
    advance(w, '2026-12-11T05:29:00Z');
    const report = await t.clock.round();
    assert.equal(t.count(/dispatches/).length, 1, `${mode}: one request, no retry`);
    assert.ok(report.failure, `${mode}: the round is reported as failed`);
    assert.ok(!t.sleeps.length, `${mode}: no backoff wait`);
    for (let i = 0; i < 5; i++) { w.time += 60_000; await t.clock.round(); }
    assert.equal(t.count(/dispatches/).length, 1, `${mode}: the run that appeared is not launched again`);
  }
  // Nothing appeared: a new launch only after the hold of two minutes, once the runs were read again.
  const w = world([repo('org/a', [wf(10)])]);
  let first = true;
  w.fail = (m, p) => { if (p.endsWith('/dispatches') && first) { first = false; return new Response('{"message":"unavailable"}', { status: 503 }); } return undefined; };
  const t = setup(w);
  advance(w, '2026-12-11T05:29:00Z');
  await t.clock.round();
  w.time += 60_000;
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 1, 'held one minute after');
  w.time += 60_000;
  await t.clock.round();
  assert.equal(t.count(/dispatches/).length, 2, 'then launched again, since no run appeared');
});

test('errors (M6): an error on one workflow is reported only once it has lasted, and the next good read clears it', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  let broken = false;
  w.fail = (m, p) => (broken && p.endsWith('/workflows/10/runs') ? new Response('{"message":"Not Found"}', { status: 404 }) : undefined);
  const t = setup(w);
  advance(w, '2026-12-11T05:24:00Z');
  await t.clock.round();
  broken = true;
  advance(w, '2026-12-11T05:40:00Z'); // 404 between two discoveries
  await t.clock.round();
  advance(w, '2026-12-11T05:41:00Z');
  await t.clock.round();
  assert.ok(!t.pings().some((p) => p.includes('clock-late/fail')), 'a passing 404 does not turn -late red');
  broken = false;
  advance(w, '2026-12-11T05:55:00Z');
  await t.clock.round();
  assert.ok(!t.pings().some((p) => p.includes('clock-late/fail')));
  // The error that does not stop: reported after two discovery periods.
  broken = true;
  for (let m = 6 * 60; m <= 6 * 60 + 40; m += 5) { w.time = Date.parse('2026-12-11T00:00:00Z') + m * 60_000; await t.clock.round(); }
  assert.ok(t.pings().includes('/KEY123/clock-late/fail?create=1'), 'lasting error: reported');
  assert.match(t.lastBody('clock-late'), /org\/a w10\.yml: GET \S+: HTTP 404/);
});

test('errors (N2): a cancel that keeps failing is reported after the hold, although the reads of the runs succeed meanwhile', async () => {
  const w = world([repo('org/a', [wf(10, { runs: [
    { id: 5, event: 'schedule', status: 'queued', created_at: '2026-12-11T05:23:30Z' },
    { id: 6, event: 'schedule', status: 'in_progress', created_at: '2026-12-11T05:23:40Z' },
  ] })])]);
  let refuse = true;
  w.fail = (m, p) => (refuse && p.endsWith('/cancel') ? new Response('{"message":"Resource not accessible by integration"}', { status: 403 }) : undefined);
  const t = setup(w, { config: { grace: 120_000 } });
  const start = Date.parse('2026-12-11T05:20:00Z');
  const redAt = [];
  for (let m = 0; m < 180; m++) {
    w.time = start + m * 60_000;
    const before = t.pings().length;
    await t.clock.round();
    if (t.pings().slice(before).includes('/KEY123/clock-late/fail?create=1')) redAt.push(m);
  }
  assert.ok(redAt.length > 0, 'reported');
  assert.ok(redAt[0] >= 30 && redAt[0] <= 40, `after the hold of 30 minutes, not before (first red at minute ${redAt[0]})`);
  assert.equal(redAt.at(-1), 179, 'and still red while it lasts');
  assert.match(t.lastBody('clock-late'), /org\/a w10\.yml: cancel of run \d: POST \S+: HTTP 403/);
  // The cancel works again: the report goes.
  refuse = false;
  for (let m = 0; m < 6; m++) { w.time += 60_000; await t.clock.round(); } // the runs are read every five minutes at that age
  assert.ok(t.pings().at(-2).endsWith('clock-late?create=1'), t.pings().slice(-3).join(' '));
  assert.equal(t.count(/cancel/).filter((c) => c.path.includes('/runs/6/')).length > 0, true, 'the duplicate is the later run');
});

test('launch (M-c): a slot given up after the launch attempts is reported in -late, until a run appears or the next slot', async () => {
  const build = () => {
    const w = world([repo('org/a', [wf(10, { runs: [{ id: 4, event: 'schedule', status: 'completed', created_at: '2026-12-10T05:23:40Z' }] })])]);
    w.fail = (m, p) => (m === 'POST' && p.endsWith('/dispatches') ? new Response('', { status: 502 }) : undefined);
    return { w, t: setup(w, { config: { grace: 120_000 } }), start: Date.parse('2026-12-11T05:20:00Z') };
  };
  const { w, t, start } = build();
  const late = [];
  for (let m = 0; m < 23 * 60; m++) { // up to the next slot
    w.time = start + m * 60_000;
    const before = t.pings().length;
    await t.clock.round();
    late.push(t.pings().slice(before).includes('/KEY123/clock-late/fail?create=1'));
  }
  assert.equal(t.count(/dispatches/).length, 6, 'six attempts for the slot, no more');
  const first = late.indexOf(true);
  assert.ok(first > 0 && first <= 30, `red once the slot is given up (minute ${first})`);
  assert.ok(late.slice(first).every(Boolean), 'and stays red until the next slot');
  assert.match(t.pingBodies().find((b) => /given up/.test(b ?? '')), /launch of slot 2026-12-11T05:23:00\.000Z given up after 6 attempts/);
  assert.ok(t.logs.some((l) => /given up after 6 attempts/.test(l)), 'and written in the log');
  // The run of the slot appears (someone ran the workflow): the report goes.
  const other = build();
  for (let m = 0; m < 60; m++) { other.w.time = other.start + m * 60_000; await other.t.clock.round(); }
  assert.match(other.t.lastBody('clock-late'), /given up/);
  other.w.repos[1][0].workflows[0].runs.push({ id: 9, event: 'workflow_dispatch', status: 'completed', created_at: new Date(other.w.time).toISOString() });
  for (let m = 0; m < 6; m++) { other.w.time += 60_000; await other.t.clock.round(); }
  assert.ok(!/given up/.test(other.t.lastBody('clock-late') ?? ''), 'cleared once a run exists');
});

test('etag cache (N1): the file of an unscheduled workflow is not kept, the list and the scheduled file are', async () => {
  const w = world([repo('org/a', [wf(10), wf(11, { file: 'name: ci\non: push\njobs: {}\n' })])]);
  w.now = () => w.time;
  const base = fakeFetch(w);
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (!/\/(contents|actions\/workflows$)/.test(u.pathname) || u.pathname.endsWith('/runs')) return base.fetch(url, init);
    const etag = `"${u.pathname}"`;
    calls.push({ path: u.pathname, validator: init.headers['if-none-match'] });
    if (init.headers['if-none-match'] === etag) return new Response(null, { status: 304 });
    const r = await base.fetch(url, init);
    return new Response(await r.text(), { status: r.status, headers: { etag } });
  };
  const client = createClient({ fetch, sleep: async () => {}, now: () => w.time });
  const app = { id: 42, slug: 'org-clock', pem: KEYS.privateKey };
  const tokens = createTokens({ client, app, now: () => w.time });
  const log = createLogger(() => {}, () => new Date(w.time));
  const clock = createClock({ config: { accounts: ['org'], grace: 300_000, hcSlug: 'clock', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'clock-')) }, app, client, tokens, state: { launched: {} }, pinger: { enabled: false }, log, now: () => w.time, sleep: async () => {}, persist: () => {} });
  await clock.discover();
  w.time += 15 * 60_000;
  await clock.discover();
  const second = calls.slice(calls.length / 2);
  const validator = (re) => second.find((c) => re.test(c.path)).validator;
  assert.ok(validator(/actions\/workflows$/), 'the list is read with a validator');
  assert.ok(validator(/w10\.yml/), 'the scheduled file too');
  assert.equal(validator(/w11\.yml/), undefined, 'the unscheduled file is read in full: never kept');
  assert.equal(clock.status().covered, 1);
});

test('healthy (M4): alive during a first round and right after the clock is created, not when a round is stuck', async () => {
  const w = world([repo('org/a', [wf(10)])]);
  const seen = [];
  let t;
  w.fail = (m, p) => {
    if (p === '/app/installations') { // the first round is running
      seen.push(t.clock.healthy());
      w.time += 6 * 60_000;
      seen.push(t.clock.healthy());
      w.time += 2 * 60_000; // a round that lasts 8 minutes is stuck
      seen.push(t.clock.healthy());
    }
    return undefined;
  };
  t = setup(w);
  assert.equal(t.clock.healthy(), true, 'just created (the App has just been made, the process is older)');
  await t.clock.round();
  assert.deepEqual(seen, [true, true, false]);
  assert.equal(t.clock.healthy(), false, 'the round that lasted 8 minutes started 8 minutes ago');
  w.fail = undefined;
  await t.clock.round(); // the next round
  w.time += 60_000;
  assert.equal(t.clock.healthy(), true, 'a round started a minute ago');
  w.time += 8 * 60_000;
  assert.equal(t.clock.healthy(), false, 'no round for 9 minutes');
});

test('no account served yet (the App just created): every round looks again for installations, then every 15 minutes', async () => {
  const w = world([repo('org/a', [wf(10)])], { installations: [] });
  const t = setup(w);
  advance(w, '2026-12-11T05:21:00Z');
  await t.clock.round();
  assert.deepEqual(t.clock.status().served, []);
  w.installations = [{ id: 1, account: { login: 'org' } }]; // the owner installs the App
  advance(w, '2026-12-11T05:22:00Z');
  await t.clock.round();
  assert.deepEqual(t.clock.status().served, ['org'], 'seen at the next round, not 15 minutes later');
  assert.equal(t.clock.status().covered, 1);
  const looks = t.count(/GET \/app\/installations$/).length;
  advance(w, '2026-12-11T05:23:00Z');
  await t.clock.round();
  assert.equal(t.count(/GET \/app\/installations$/).length, looks, 'an account served: back to one discovery every 15 minutes');
});

test('App installed on ignored accounts only: a discovery every round, the ignored installation written once', async () => {
  const w = world([repo('org/a', [wf(10)])], { installations: [{ id: 2, account: { login: 'stranger' } }] });
  const t = setup(w);
  for (const at of ['05:21', '05:22', '05:23']) {
    advance(w, `2026-12-11T${at}:00Z`);
    await t.clock.round();
  }
  assert.equal(t.count(/GET \/app\/installations$/).length, 3, 'no account served: looked again at every round');
  assert.equal(t.logs.filter((l) => /installation of stranger ignored/.test(l)).length, 1, 'written when it changes only');
});
