// Clock: decisions as pure functions (accounts, coverage, slot due, duplicates, lateness), no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration, parseAccounts, selectInstallations, classifyWorkflow, decide, duplicates, isLate, dueForCheck, graceFor, slotAt } from '../images/clock/decide.mjs';
import { readConfig } from '../images/clock/config.mjs';

const MIN = 60_000;
const at = (s) => Date.parse(s);
const crons = ['23 5 * * *'];
const grace = 5 * MIN;

test('accounts: only the listed ones are served, the others are reported', () => {
  assert.deepEqual(parseAccounts('', 'Org'), ['org'], 'default: the organization');
  assert.deepEqual(parseAccounts(' A, b ,a', 'org'), ['a', 'b']);
  const inst = [{ id: 1, account: { login: 'Org' } }, { id: 2, account: { login: 'other' } }, { id: 3, account: { login: 'org2' }, suspended_at: '2026-01-01' }];
  const { served, ignored } = selectInstallations(inst, ['org', 'org2']);
  assert.deepEqual(served.map((i) => i.id), [1]);
  assert.deepEqual(ignored.map((i) => [i.login, i.reason]), [['other', 'account not listed in CLOCK_ACCOUNTS'], ['org2', 'installation suspended']]);
});

test('durations need a unit', () => {
  assert.equal(parseDuration('5m', 'X'), 300_000);
  assert.equal(parseDuration('90s', 'X'), 90_000);
  assert.equal(parseDuration('2H', 'X'), 7_200_000);
  for (const bad of ['5', '', '0m', 'm', '5 min', '-1m']) assert.throws(() => parseDuration(bad, 'CLOCK_GRACE'), /CLOCK_GRACE/);
});

test('coverage: needs a cron, workflow_dispatch, and not disabled for inactivity', () => {
  const file = (on) => `name: x\non:\n${on}\njobs: {}\n`;
  const sched = '  schedule:\n    - cron: "0 * * * *"\n';
  assert.equal(classifyWorkflow({ state: 'active', text: file(`${sched}  workflow_dispatch:`) }).status, 'covered');
  const noDispatch = classifyWorkflow({ state: 'active', text: file(sched) });
  assert.deepEqual([noDispatch.status, noDispatch.reason], ['uncovered', 'no workflow_dispatch trigger']);
  const inactive = classifyWorkflow({ state: 'disabled_inactivity', text: file(`${sched}  workflow_dispatch:`) });
  assert.deepEqual([inactive.status, inactive.reason], ['uncovered', 'disabled by GitHub for inactivity']);
  assert.equal(classifyWorkflow({ state: 'active', text: file('  push:') }).status, 'unscheduled');
  assert.equal(classifyWorkflow({ state: 'disabled_manually', text: file(sched) }).status, 'ignored');
  assert.equal(classifyWorkflow({ state: 'deleted', text: '' }).status, 'ignored');
  const bad = classifyWorkflow({ state: 'active', text: file('  schedule:\n    - cron: "61 * * * *"\n  workflow_dispatch:') });
  assert.equal(bad.status, 'uncovered');
  assert.match(bad.reason, /minute/);
  assert.equal(classifyWorkflow({ state: 'active', text: null }).status, 'ignored', 'no file on the default branch: never scheduled by GitHub');
});

test('coverage (RC-79): a file without a readable "on:" is reported when it mentions a schedule, and ignored when it does not', () => {
  const on = (text) => { const c = classifyWorkflow({ state: 'active', text }); return [c.status, c.reason]; };
  assert.deepEqual(on('{"on": {"schedule": [{"cron": "5 4 * * *"}]}, "jobs": {}}\n'), ['uncovered', 'no top-level "on:" key']);
  for (const text of ['{"on": {"push": {}}, "jobs": {}}\n', '? on\n: push\n', 'on: {push: \n', 'on:\n  workflow_dispatch:\n    inputs:\n      x:\n        description: "a cron: 5"\n']) {
    assert.deepEqual(on(text), ['unscheduled', ''], text);
  }
});

test('coverage (M-d): a key other than cron and timezone in a schedule item makes the workflow not covered, with the reason', () => {
  const classify = (on) => classifyWorkflow({ state: 'active', text: `name: x\non:\n${on}\njobs: {}\n` });
  for (const on of [
    '  schedule:\n    - cron: "0 9 * * *"\n      tz: Europe/Paris\n  workflow_dispatch:',
    '  schedule:\n    - tz: Europe/Paris\n      cron: "0 9 * * *"\n  workflow_dispatch:',
    "  schedule: [{cron: '0 9 * * *', tz: 'Europe/Paris'}]\n  workflow_dispatch:",
  ]) {
    const c = classify(on);
    assert.equal(c.status, 'uncovered', on);
    assert.match(c.reason, /unknown key "tz" under "schedule:"/, on);
  }
  const whole = classifyWorkflow({ state: 'active', text: "on: {schedule: [{cron: '0 9 * * *', tz: Europe/Paris}], workflow_dispatch: {}}\n" });
  assert.equal(whole.status, 'uncovered');
  assert.match(whole.reason, /unknown key "tz"/);
  // What is read stays covered: both known keys, in either order, in a block or inline.
  for (const on of [
    '  schedule:\n    - cron: "0 9 * * *"\n      timezone: Europe/Paris\n  workflow_dispatch:',
    '  schedule:\n    - timezone: Europe/Paris\n      cron: "0 9 * * *"\n  workflow_dispatch:',
    "  schedule: [{cron: '0 9 * * *', timezone: 'Europe/Paris'}]\n  workflow_dispatch:",
    "  schedule: [{cron: '*/5 * * * *'}]\n  workflow_dispatch:",
  ]) assert.equal(classify(on).status, 'covered', on);
});

test('decision: launch, nothing, or wait', () => {
  const base = { crons, grace, runs: [], launched: undefined, createdAt: '2026-01-01T00:00:00Z' };
  const d = (now, over = {}) => decide({ now: at(now), ...base, ...over });
  assert.equal(d('2026-12-11T05:25:00Z').reason, 'within the grace time', 'slot 05:23, grace not over');
  assert.equal(d('2026-12-11T05:28:00Z').action, 'dispatch', 'grace over, no run: launch');
  assert.equal(d('2026-12-11T05:28:00Z').slot, '2026-12-11T05:23:00.000Z');
  const run = (event, created_at) => ({ id: 1, event, status: 'completed', created_at });
  for (const event of ['schedule', 'push', 'workflow_dispatch', 'pull_request'])
    assert.equal(d('2026-12-11T05:40:00Z', { runs: [run(event, '2026-12-11T05:24:00Z')] }).action, 'none', `a ${event} run since the slot serves it`);
  assert.equal(d('2026-12-11T05:40:00Z', { runs: [run('schedule', '2026-12-10T05:25:00Z')] }).action, 'dispatch', 'yesterday\'s run does not');
  assert.equal(d('2026-12-11T05:40:00Z', { launched: { slot: '2026-12-11T05:23:00.000Z', at: '2026-12-11T05:28:00Z' } }).reason, 'already launched by the clock');
  assert.equal(d('2026-12-11T05:40:00Z', { launched: { slot: '2026-12-10T05:23:00.000Z', at: '2026-12-10T05:28:00Z' } }).action, 'dispatch', 'yesterday\'s launch is not today\'s');
  assert.equal(d('2026-12-11T05:40:00Z', { createdAt: '2026-12-11T05:30:00Z' }).reason, 'workflow created after the slot', 'a workflow created after the slot did not exist for it');
  assert.equal(d('2026-12-11T05:40:00Z', { createdAt: '2026-12-11T05:10:00Z' }).action, 'dispatch', 'a workflow created before the slot is launched (the date of its last change does not matter)');
  assert.equal(d('2026-12-11T05:40:00Z', { changedAt: '2026-12-11T05:30:00Z' }).action, 'dispatch', 'a modification of the file never skips a slot (M5)');
  assert.equal(d('2026-12-11T05:23:00Z').action, 'none');
});

test('decision: after an outage only the last missed slot is launched, once', () => {
  // Three days without the clock and without any run: one launch, for the last slot.
  const first = decide({ now: at('2026-12-11T09:00:00Z'), crons, grace, runs: [{ id: 1, event: 'schedule', status: 'completed', created_at: '2026-12-08T05:25:00Z' }] });
  assert.deepEqual([first.action, first.slot], ['dispatch', '2026-12-11T05:23:00.000Z']);
  const again = decide({ now: at('2026-12-11T09:01:00Z'), crons, grace, runs: [], launched: { slot: first.slot, at: '2026-12-11T09:00:00Z' } });
  assert.equal(again.action, 'none');
});

test('several crons: one launch serves them all', () => {
  const two = ['0 * * * *', '30 5 * * *'];
  assert.equal(decide({ now: at('2026-12-11T05:40:00Z'), crons: two, grace, runs: [] }).slot, '2026-12-11T05:30:00.000Z');
  assert.equal(decide({ now: at('2026-12-11T05:40:00Z'), crons: two, grace, runs: [{ id: 1, event: 'push', status: 'completed', created_at: '2026-12-11T05:31:00Z' }] }).action, 'none');
});

test('duplicates: a late schedule run of a served slot is cancelled, nothing else is', () => {
  const r = (id, event, status, created_at) => ({ id, event, status, created_at });
  const launched = { slot: '2026-12-11T05:23:00.000Z', at: '2026-12-11T05:28:00.000Z' };
  const runs = [
    r(1, 'schedule', 'queued', '2026-12-11T05:41:00Z'), // late run of the slot the clock served at 05:28
    r(2, 'workflow_dispatch', 'in_progress', '2026-12-11T05:28:01Z'), // the clock's own run
    r(3, 'push', 'queued', '2026-12-11T05:42:00Z'), // another event: never touched
    r(4, 'schedule', 'completed', '2026-12-11T05:50:00Z'), // finished: nothing to cancel
    r(5, 'schedule', 'in_progress', '2026-12-10T05:24:00Z'), // yesterday's, first of its slot: kept
    r(6, 'schedule', 'queued', '2026-12-10T05:26:00Z'), // second schedule run of yesterday's slot
    r(7, 'pull_request', 'queued', '2026-12-10T05:27:00Z'),
  ];
  assert.deepEqual(duplicates({ crons, runs, launched }).sort(), [1, 6]);
  assert.deepEqual(duplicates({ crons, runs: runs.filter((x) => x.event !== 'schedule') , launched }), [], 'no schedule run: nothing');
  // Without the clock's launch, a lone schedule run is the legitimate one.
  assert.deepEqual(duplicates({ crons, runs: [r(1, 'schedule', 'queued', '2026-12-11T05:41:00Z')], launched: undefined }), []);
  // A schedule run created before the clock's dispatch is not served by it.
  assert.deepEqual(duplicates({ crons, runs: [r(1, 'schedule', 'queued', '2026-12-11T05:27:00Z')], launched }), []);
});

test('lateness: two slots in a row without a run, whatever the shape of the schedule', () => {
  const late = (crons, now, since) => isLate({ now: at(now), crons, grace, since });
  // Regular: every hour. Slots 11:00 and 12:00 are the two last due ones at 12:06.
  const hourly = ['0 * * * *'];
  assert.equal(late(hourly, '2026-12-11T10:30:00Z', '2026-12-11T10:00:10Z'), false);
  assert.equal(late(hourly, '2026-12-11T12:04:00Z', '2026-12-11T10:00:10Z'), false, '12:00 is not due yet: only 11:00 is unserved');
  assert.equal(late(hourly, '2026-12-11T12:06:00Z', '2026-12-11T10:00:10Z'), true, '11:00 and 12:00 unserved');
  assert.equal(late(hourly, '2026-12-11T12:06:00Z', null), false, 'unknown: not late');
  // Weekdays at midnight (Friday 11 December 2026): the weekend is not a delay.
  const weekdays = ['0 0 * * 1-5'];
  const friday = '2026-12-11T00:00:10Z';
  for (const now of ['2026-12-12T12:00:00Z', '2026-12-13T00:10:00Z', '2026-12-13T12:00:00Z', '2026-12-14T00:03:00Z', '2026-12-14T00:10:00Z', '2026-12-14T12:00:00Z'])
    assert.equal(late(weekdays, now, friday), false, `weekdays only, last run on Friday, now ${now}`);
  assert.equal(late(weekdays, '2026-12-15T00:10:00Z', friday), true, 'Monday and Tuesday both unserved');
  assert.equal(late(weekdays, '2026-12-14T12:00:00Z', '2026-12-10T00:00:10Z'), true, 'last run on Thursday: Friday and Monday unserved');
  // Office hours: the night is not a delay.
  const office = ['0 9-17 * * *'];
  const evening = '2026-12-10T17:00:10Z';
  for (const now of ['2026-12-10T19:10:00Z', '2026-12-11T03:00:00Z', '2026-12-11T08:59:00Z', '2026-12-11T09:10:00Z'])
    assert.equal(late(office, now, evening), false, `office hours, last run at 17:00, now ${now}`);
  assert.equal(late(office, '2026-12-11T10:10:00Z', evening), true, '09:00 and 10:00 unserved');
  // Irregular: two close slots a day.
  const two = ['0 0,1 * * *'];
  assert.equal(late(two, '2026-12-11T23:00:00Z', '2026-12-11T01:00:10Z'), false);
  assert.equal(late(two, '2026-12-12T00:30:00Z', '2026-12-11T01:00:10Z'), false);
  assert.equal(late(two, '2026-12-12T01:10:00Z', '2026-12-11T01:00:10Z'), true, '00:00 and 01:00 of the 12th unserved');
  // The zone of the schedule counts.
  const paris = [{ cron: '0 9 * * *', timezone: 'Europe/Paris' }];
  assert.equal(late(paris, '2026-12-12T08:10:00Z', '2026-12-11T08:00:10Z'), false);
  assert.equal(late(paris, '2026-12-13T08:10:00Z', '2026-12-11T08:00:10Z'), true);
});

test('grace: at most half of the gap to the previous slot, so that a */5 schedule is served', () => {
  const five = ['*/5 * * * *'];
  const slot = (iso) => new Date(iso);
  assert.equal(graceFor(five, slot('2026-12-11T12:00:00Z'), 5 * MIN), 150_000);
  assert.equal(graceFor(crons, slot('2026-12-11T05:23:00Z'), 5 * MIN), 5 * MIN, 'a daily schedule keeps CLOCK_GRACE');
  assert.equal(graceFor(['0 * * * *'], slot('2026-12-11T12:00:00Z'), 2 * 3_600_000), 30 * MIN, 'a long grace is cut to half of an hour');
  const d = (now) => decide({ now: at(now), crons: five, grace: 5 * MIN, runs: [], createdAt: '2026-01-01T00:00:00Z' });
  assert.equal(d('2026-12-11T12:02:00Z').action, 'none');
  assert.equal(d('2026-12-11T12:02:30Z').action, 'dispatch', 'served 2.5 minutes after the slot, not never');
  // lateness uses the same grace: at 12:03 the slot 12:00 is due, and 11:55 and 12:00 unserved make it late
  assert.equal(isLate({ now: at('2026-12-11T12:03:00Z'), crons: five, grace: 5 * MIN, since: '2026-12-11T11:50:00Z' }), true);
  assert.equal(isLate({ now: at('2026-12-11T12:03:00Z'), crons: five, grace: 5 * MIN, since: '2026-12-11T11:55:30Z' }), false);
});

test('timezone: coverage, and the decision at both daylight saving changes of Europe/Paris', () => {
  const file = (z) => `name: x\non:\n  schedule:\n    - cron: "30 2 * * *"\n${z}  workflow_dispatch:\njobs: {}\n`;
  const ok = classifyWorkflow({ state: 'active', text: file('      timezone: Europe/Paris\n') });
  assert.deepEqual([ok.status, ok.crons], ['covered', [{ cron: '30 2 * * *', timezone: 'Europe/Paris' }]]);
  const bad = classifyWorkflow({ state: 'active', text: file('      timezone: Mars/Olympus\n') });
  assert.deepEqual([bad.status, bad.crons], ['uncovered', []]);
  assert.match(bad.reason, /timezone: "Mars\/Olympus" is not an IANA time zone name/);
  const paris = ok.crons;
  const d = (now, over = {}) => decide({ now: at(now), crons: paris, grace: 2 * MIN, runs: [], createdAt: '2026-01-01T00:00:00Z', ...over });
  // Spring forward (29 March 2026): the 02:30 slot advances to 03:00, 01:00Z.
  assert.equal(d('2026-03-29T01:01:00Z').reason, 'within the grace time');
  assert.deepEqual([d('2026-03-29T01:05:00Z').action, d('2026-03-29T01:05:00Z').slot], ['dispatch', '2026-03-29T01:00:00.000Z']);
  assert.equal(d('2026-03-29T01:05:00Z', { runs: [{ id: 1, event: 'schedule', status: 'queued', created_at: '2026-03-29T01:00:30Z' }] }).action, 'none', 'GitHub\'s own run at 03:00 serves it');
  // Fall back (25 October 2026): 02:30 exists twice, the first (00:30Z) is the slot; the second (01:30Z) is not one.
  assert.deepEqual([d('2026-10-25T00:35:00Z').action, d('2026-10-25T00:35:00Z').slot], ['dispatch', '2026-10-25T00:30:00.000Z']);
  const launched = { slot: '2026-10-25T00:30:00.000Z', at: '2026-10-25T00:33:00Z' };
  assert.equal(d('2026-10-25T01:35:00Z', { launched }).reason, 'already launched by the clock', 'the repeated 02:30 does not launch again');
  assert.deepEqual(duplicates({ crons: paris, launched, runs: [{ id: 9, event: 'schedule', status: 'queued', created_at: '2026-10-25T01:31:00Z' }] }), [9], 'a late native run of that slot is a duplicate');
  assert.equal(slotAt(paris, at('2026-10-26T01:35:00Z')).toISOString(), '2026-10-26T01:30:00.000Z');
});

test('checks of a workflow\'s runs: every round at first, then every five minutes until the next slot', () => {
  const slot = new Date('2026-12-11T05:23:00Z');
  const due = (now, lastCheck, checkedSlot = slot.toISOString()) => dueForCheck({ now: at(now), slot, grace, lastCheck: at(lastCheck ?? '2026-12-11T00:00:00Z'), checkedSlot });
  assert.equal(due('2026-12-11T05:26:00Z', null), false, 'grace');
  assert.equal(due('2026-12-11T05:29:00Z', null, null), true, 'never checked for this slot');
  assert.equal(due('2026-12-11T05:35:00Z', '2026-12-11T05:34:00Z'), true, 'first ten minutes after the grace: every round');
  assert.equal(due('2026-12-11T06:00:00Z', '2026-12-11T05:58:00Z'), false, 'then every five minutes');
  assert.equal(due('2026-12-11T06:04:00Z', '2026-12-11T05:58:00Z'), true);
  assert.equal(due('2026-12-11T08:00:00Z', '2026-12-11T07:58:00Z'), false, 'three hours after: still throttled, not stopped');
  assert.equal(due('2026-12-11T08:04:00Z', '2026-12-11T07:58:00Z'), true, 'a late schedule run of a served slot is seen within five minutes');
  assert.equal(due('2026-12-12T03:00:00Z', '2026-12-12T02:54:00Z'), true, 'until the next slot (22 hours)');
});

test('config: defaults, required values, errors name the variable', () => {
  const c = readConfig({ CLOCK_ORG: 'acme' });
  assert.deepEqual([c.org, c.accounts, c.port, c.appName, c.grace, c.hcSlug, c.dataDir, c.hcKey], ['acme', ['acme'], 8787, 'acme-clock', 120_000, 'clock', '/data', undefined]);
  assert.deepEqual(readConfig({ CLOCK_ORG: 'acme', CLOCK_ACCOUNTS: 'a,b', CLOCK_PUBLIC_URL: 'http://192.0.2.10:8787/' }).accounts, ['a', 'b']);
  assert.equal(readConfig({ CLOCK_ORG: 'acme', CLOCK_PUBLIC_URL: 'http://192.0.2.10:8787/' }).publicUrl, 'http://192.0.2.10:8787');
  assert.equal(readConfig({ CLOCK_ORG: 'acme' }).publicUrl, undefined, 'CLOCK_PUBLIC_URL is optional');
  assert.equal(readConfig({ CLOCK_ORG: 'acme', CLOCK_PUBLIC_URL: '' }).publicUrl, undefined);
  for (const [env, name] of [[{}, 'CLOCK_ORG'], [{ CLOCK_ORG: 'a b' }, 'CLOCK_ORG'], [{ CLOCK_ORG: 'a', CLOCK_ACCOUNTS: 'x,y z' }, 'CLOCK_ACCOUNTS'],
    [{ CLOCK_ORG: 'a', CLOCK_PORT: '99999' }, 'CLOCK_PORT'], [{ CLOCK_ORG: 'a', CLOCK_GRACE: '5' }, 'CLOCK_GRACE'], [{ CLOCK_ORG: 'a', CLOCK_PUBLIC_URL: 'ftp://x' }, 'CLOCK_PUBLIC_URL'],
    [{ CLOCK_ORG: 'a', CLOCK_APP_ID: 'x' }, 'CLOCK_APP_ID'], [{ CLOCK_ORG: 'a', CLOCK_HC_SLUG: 'Bad Slug' }, 'CLOCK_HC_SLUG'], [{ CLOCK_ORG: 'a', CLOCK_APP_NAME: 'x'.repeat(40) }, 'CLOCK_APP_NAME']])
    assert.throws(() => readConfig(env), new RegExp(`^Error: ${name}:`), name);
  assert.equal(readConfig({ CLOCK_ORG: 'acme', CLOCK_ACCOUNTS: '', CLOCK_PORT: ' ' }).port, 8787, 'empty counts as absent');
});
