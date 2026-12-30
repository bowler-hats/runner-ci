// Clock: cron slots (POSIX semantics, UTC) and the reading of workflow files. Pure functions, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, lastSlot, zoneOffset } from '../images/clock/cron.mjs';
import { readTriggers, stripComment } from '../images/clock/workflow-yaml.mjs';

const slot = (expr, at, zone) => lastSlot(parseCron(expr, zone), new Date(at))?.toISOString() ?? null;

test('cron: last slot at or before now, same day and previous days', () => {
  assert.equal(slot('23 5 * * *', '2026-12-11T10:00:00Z'), '2026-12-11T05:23:00.000Z');
  assert.equal(slot('23 5 * * *', '2026-12-11T05:23:00Z'), '2026-12-11T05:23:00.000Z', 'the slot itself');
  assert.equal(slot('23 5 * * *', '2026-12-11T05:22:59Z'), '2026-12-10T05:23:00.000Z', 'one second before');
  assert.equal(slot('*/15 * * * *', '2026-12-11T10:44:30Z'), '2026-12-11T10:30:00.000Z');
  assert.equal(slot('0 0 1 1 *', '2026-12-11T10:00:00Z'), '2026-01-01T00:00:00.000Z', 'yearly');
  assert.equal(slot('0 0 29 2 *', '2026-12-11T10:00:00Z'), '2024-02-29T00:00:00.000Z', 'leap day: four years back');
});

test('cron: lists, ranges, steps, names, case', () => {
  assert.equal(slot('0,30 9-17/4 * * *', '2026-12-11T16:00:00Z'), '2026-12-11T13:30:00.000Z');
  assert.equal(slot('0 6 * JAN-MAR *', '2026-12-11T10:00:00Z'), '2026-03-31T06:00:00.000Z');
  assert.equal(slot('0 6 * dec mon-fri', '2026-12-13T10:00:00Z'), '2026-12-11T06:00:00.000Z', 'Sunday 13th: Friday 11th');
  assert.equal(slot('0 6 * * 7', '2026-12-11T10:00:00Z'), slot('0 6 * * 0', '2026-12-11T10:00:00Z'), '7 is Sunday');
  assert.equal(slot('5-10/2 * * * *', '2026-12-11T10:30:00Z'), '2026-12-11T10:09:00.000Z');
});

test('cron: day of month and day of week are ORed when both are restricted, ANDed when one is "*"', () => {
  // 2026-12-11 is a Friday. "0 0 13 * 5": the 13th OR a Friday.
  assert.equal(slot('0 0 13 * 5', '2026-12-12T00:00:00Z'), '2026-12-11T00:00:00.000Z', 'Friday matches without the 13th');
  assert.equal(slot('0 0 13 * 5', '2026-12-14T00:00:00Z'), '2026-12-13T00:00:00.000Z', 'the 13th (a Sunday) matches without Friday');
  // "*/2" in a day field counts as "*": both fields must match (POSIX, as cron implementations do).
  assert.equal(slot('0 0 */2 * 5', '2026-12-12T00:00:00Z'), '2026-12-11T00:00:00.000Z');
  assert.equal(slot('0 0 */2 * 5', '2026-12-26T00:00:00Z'), '2026-12-25T00:00:00.000Z', 'odd day and Friday');
  assert.equal(slot('0 0 * * 5', '2026-12-12T00:00:00Z'), '2026-12-11T00:00:00.000Z');
});

test('cron: invalid expressions are refused', () => {
  for (const bad of ['', '* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '5/15 * * * *',
    '10-5 * * * *', '@daily', 'x * * * *', '* * * FOO *', '1,,2 * * * *'])
    assert.throws(() => parseCron(bad), /cron/, JSON.stringify(bad));
});

test('timezone: slots are read in the zone of the schedule item, daylight saving time included (Europe/Paris)', () => {
  const paris = 'Europe/Paris';
  // Winter (UTC+1) and summer (UTC+2): 09:00 in Paris is 08:00Z, then 07:00Z.
  assert.equal(slot('0 9 * * *', '2026-12-11T10:00:00Z', paris), '2026-12-11T08:00:00.000Z');
  assert.equal(slot('0 9 * * *', '2026-12-11T07:59:00Z', paris), '2026-12-10T08:00:00.000Z', 'one minute before the slot');
  assert.equal(slot('0 9 * * *', '2026-07-15T10:00:00Z', paris), '2026-07-15T07:00:00.000Z');
  // The days of the week and of the month are those of the zone: Monday 00:00 in Paris is Sunday 23:00Z.
  assert.equal(slot('0 0 * * 1', '2026-12-13T23:30:00Z', paris), '2026-12-13T23:00:00.000Z');
  assert.equal(slot('0 0 * * 1', '2026-12-13T22:30:00Z', paris), '2026-12-06T23:00:00.000Z');
  // UTC, a lower-case "utc" and no zone are the same thing.
  for (const z of [undefined, null, 'UTC', 'utc']) assert.equal(slot('0 9 * * *', '2026-12-11T10:00:00Z', z), '2026-12-11T09:00:00.000Z');
  // Spring forward, Sunday 29 March 2026: 02:00 became 03:00 (01:00Z). A 02:30 slot does not exist: it advances to the first
  // valid time, 03:00 (GitHub documents that), that is 01:00Z.
  assert.equal(slot('30 2 * * *', '2026-03-29T12:00:00Z', paris), '2026-03-29T01:00:00.000Z');
  assert.equal(slot('30 2 * * *', '2026-03-29T00:59:00Z', paris), '2026-03-28T01:30:00.000Z', 'the day before, 02:30 exists (01:30Z)');
  assert.equal(slot('30 2 * * *', '2026-03-30T01:00:00Z', paris), '2026-03-30T00:30:00.000Z', 'the day after, summer time (00:30Z)');
  assert.equal(slot('30 1 * * *', '2026-03-29T12:00:00Z', paris), '2026-03-29T00:30:00.000Z', 'a time before the jump is unaffected');
  assert.equal(slot('0 3 * * *', '2026-03-29T12:00:00Z', paris), '2026-03-29T01:00:00.000Z', 'the schedule that names 03:00 gives the same instant');
  // Fall back, Sunday 25 October 2026: 03:00 became 02:00 (01:00Z), so 02:30 exists twice (00:30Z, then 01:30Z). Choice of this
  // clock (GitHub documents nothing for it): the first one only, so the slot is 00:30Z and no second slot comes an hour later.
  assert.equal(slot('30 2 * * *', '2026-10-25T12:00:00Z', paris), '2026-10-25T00:30:00.000Z');
  assert.equal(slot('30 2 * * *', '2026-10-25T01:45:00Z', paris), '2026-10-25T00:30:00.000Z', 'during the second 02:xx, still the first 02:30');
  assert.equal(slot('30 2 * * *', '2026-10-26T12:00:00Z', paris), '2026-10-26T01:30:00.000Z', 'the next day, winter time');
  assert.equal(slot('15 * * * *', '2026-10-25T01:20:00Z', paris), '2026-10-25T00:15:00.000Z', 'every hour: the repeated 02:15 (01:15Z) is not a second slot');
  assert.equal(slot('15 * * * *', '2026-10-25T02:20:00Z', paris), '2026-10-25T02:15:00.000Z', 'and the 03:15 that follows is');
  // Other zones, with a half-hour offset and a southern summer.
  assert.equal(slot('0 9 * * *', '2026-12-11T10:00:00Z', 'Asia/Kolkata'), '2026-12-11T03:30:00.000Z');
  assert.equal(slot('0 9 * * *', '2026-12-11T10:00:00Z', 'Australia/Sydney'), '2026-12-10T22:00:00.000Z');
  assert.equal(zoneOffset('Europe/Paris', Date.parse('2026-07-01T00:00:00Z')), 2 * 3_600_000);
});

test('timezone: a name that is not an IANA zone is refused', () => {
  for (const bad of ['Mars/Olympus', 'Paris', '+01:00', '', 'Europe/Paris; rm', 'x'.repeat(200)]) {
    if (bad === '') { assert.doesNotThrow(() => parseCron('0 0 * * *', bad), 'empty means none'); continue; }
    assert.throws(() => parseCron('0 0 * * *', bad), /timezone: ".*" is not an IANA time zone name/, bad);
  }
});

test('timezone: the full time zone data is there (Intl), as the Node image must have it', () => {
  const name = (zone, at, style) => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: style }).formatToParts(at).find((p) => p.type === 'timeZoneName').value;
  assert.equal(name('America/New_York', Date.parse('2026-07-01T12:00:00Z'), 'short'), 'EDT');
  assert.equal(name('Pacific/Chatham', Date.parse('2026-12-01T12:00:00Z'), 'longOffset'), 'GMT+13:45', 'a 45-minute zone, summer');
});

test('workflow file: schedule and workflow_dispatch in every form a workflow uses', () => {
  const block = `name: x
on:
  push:
    branches: [main]
  schedule:
    - cron: "23 5 * * 1"   # every Monday
    - cron: '15 3 * * *'
  workflow_dispatch:
    inputs:
      a:
        required: false
jobs:
  j:
    steps:
      - run: echo "on: nothing"
`;
  assert.deepEqual(readTriggers(block), { crons: ['23 5 * * 1', '15 3 * * *'], schedules: [{ cron: '23 5 * * 1', timezone: null }, { cron: '15 3 * * *', timezone: null }], dispatch: true, schedule: true, problems: [] });
  assert.deepEqual(readTriggers('on: push\n'), { crons: [], schedules: [], dispatch: false, schedule: false, problems: [] });
  assert.equal(readTriggers('on: [push, workflow_dispatch]\n').dispatch, true);
  assert.equal(readTriggers('on: workflow_dispatch\n').dispatch, true);
  assert.deepEqual(readTriggers('on: {schedule: [{cron: "5 4 * * *"}], workflow_dispatch: {}}\n').crons, ['5 4 * * *']);
  assert.equal(readTriggers('"on":\n  - push\n  - workflow_dispatch\n').dispatch, true);
  assert.deepEqual(readTriggers('on:\n  schedule:\n  - cron: 0 1 * * *\n').crons, ['0 1 * * *'], 'list at the indentation of its key, plain scalar');
  assert.equal(readTriggers('on:\n  pull_request:\n  workflow_dispatch:\n').schedule, false);
  assert.equal(readTriggers('on:\n  workflow_call:\njobs:\n  schedule:\n    runs-on: x\n').schedule, false, 'a job named schedule is not a trigger');
  assert.equal(readTriggers('# on:\n#  schedule:\n#    - cron: "0 0 * * *"\non: push\n').schedule, false, 'comments');
});

test('workflow file: the timezone of a schedule item, in the block and the inline forms', () => {
  const tz = (text) => readTriggers(text).schedules;
  const Z = { cron: '30 5 * * 1-5', timezone: 'America/New_York' };
  assert.deepEqual(tz(`on:\n  schedule:\n    - cron: '30 5 * * 1-5'\n      timezone: "America/New_York"\n`), [Z]);
  assert.deepEqual(tz(`on:\n  schedule:\n    - timezone: America/New_York\n      cron: '30 5 * * 1-5'\n`), [Z], 'timezone first');
  assert.deepEqual(tz(`on:\n  schedule:\n  - cron: '30 5 * * 1-5'\n    timezone: 'America/New_York' # comment\n  - cron: '0 0 * * *'\n`), [Z, { cron: '0 0 * * *', timezone: null }], 'the next item has none');
  assert.deepEqual(tz(`on: {schedule: [{cron: '30 5 * * 1-5', timezone: 'America/New_York'}], workflow_dispatch: {}}\n`), [Z]);
  assert.deepEqual(tz(`on:\n  schedule: [{cron: "30 5 * * 1-5", timezone: America/New_York}]\n`), [Z], 'inline, plain value');
  assert.deepEqual(tz(`on:\n  schedule:\n    - cron: '0 9 * * *'\n      timezone: Europe/Paris\n    - cron: '0 9 * * *'\n`).map((x) => x.timezone), ['Europe/Paris', null], 'the same cron in two zones are two items');
  assert.match(readTriggers(`on:\n  schedule:\n    - cron: '0 9 * * *'\n      timezone: *tz\n`).problems.join(), /cannot read timezone/);
});

test('workflow file: what cannot be read is reported, not guessed', () => {
  assert.match(readTriggers('name: x\njobs: {}\n').problems[0], /no top-level/);
  assert.match(readTriggers('on:\n  schedule:\n    - cron: *anchor\n').problems.join(), /cannot read cron/);
  assert.match(readTriggers('on:\n  schedule: []\n').problems.join(), /without a readable cron/);
  assert.match(readTriggers('on:\n  schedule:\n    - cron: >\n        0 0 * * *\n').problems.join(), /cannot read cron/);
});

test('workflow file (RC-79): an inline "on:" over several lines is read; a cron that no form ties to "schedule" is reported', () => {
  const Z = [{ cron: '5 4 * * *', timezone: 'Europe/Paris' }];
  const flow = readTriggers('on: {\n  push: {branches: [main]}, # comment }\n  schedule: [\n    {cron: "5 4 * * *", timezone: Europe/Paris},\n  ],\n  workflow_dispatch: {}\n}\njobs: {}\n');
  assert.deepEqual([flow.schedules, flow.dispatch, flow.schedule, flow.problems], [Z, true, true, []]);
  const list = readTriggers('on: [push,\n  workflow_dispatch]\njobs: {}\n');
  assert.deepEqual([list.dispatch, list.schedule, list.problems], [true, false, []]);
  assert.match(readTriggers('on: {\n  schedule: [{cron: "5 4 * * *"}],\njobs: x\n').problems.join(), /never closed/);
  const net = (text) => readTriggers(text).problems.join();
  assert.match(net('on: &t\n  schedule:\n    - cron: "5 4 * * *"\njobs: {}\n'), /a schedule under "on:"/, 'an anchor');
  assert.match(net('on: &t {schedule: [{cron: "5 4 * * *"}]}\njobs: {}\n'), /a schedule under "on:"/);
  assert.match(net('on: !!map\n  schedule:\n    - cron: &c >-\n        5 4 * * *\njobs: {}\n'), /a schedule under "on:"/, 'a tag, an anchored block scalar');
  assert.match(net('on:\n  schedule: [\n    {cron: "5 4 * * *"},\n  ]\n'), /cannot read/, 'a list over several lines under its key');
  assert.equal(net('on:\n  workflow_dispatch:\n    inputs:\n      cron:\n        description: "0 0 * * *"\njobs:\n  a:\n    env: {cron: "1"}\n'), '', 'an input or a job value named cron is not a schedule');
});

test('workflow file (RC-79): every item of an inline schedule is read or reported, whatever its quotes', () => {
  const read = (items) => { const t = readTriggers(`on: {schedule: ${items}, workflow_dispatch: {}}\n`); return [t.schedules, t.dispatch, t.problems]; };
  const A = { cron: '5 4 * * *', timezone: null };
  const B = { cron: '6 5 * * *', timezone: 'Europe/Paris' };
  assert.deepEqual(read('[{cron: "5 4 * * *"}, {cron: 6 5 * * *, timezone: Europe/Paris}]'), [[A, B], true, []], 'a plain cron');
  assert.deepEqual(read(`[{"cron":"5 4 * * *"}, {'cron': '6 5 * * *', "timezone": "Europe/Paris"}]`), [[A, B], true, []], 'quoted keys: the zone is not lost');
  assert.deepEqual(read('[cron: "5 4 * * *"]'), [[A], true, []], 'a pair without its braces');
  for (const bad of ['*x', '{cron: *x}', '{cron: &c "6 5 * * *"}', '{cron: "6 5 * * *", timezone: *tz}', '{cron: }']) {
    assert.match(read(`[{cron: "5 4 * * *"}, ${bad}]`)[2].join(), /cannot read/, bad);
  }
  assert.match(read('*x')[2].join(), /cannot read "\*x"/);
  assert.match(readTriggers('on:\n  schedule: [{cron: "5 4 * * *"}, *x]\n').problems.join(), /cannot read/);
  const quotes = readTriggers('on: {workflow_dispatch: {inputs: {a: {description: Don\'t run}, b: {description: "say \\"}\\""}, c: {description: \'it\'\'s ]\'}}}, schedule: [{cron: "5 4 * * *"}]}\n');
  assert.deepEqual([quotes.schedules, quotes.problems], [[A], []], 'quotes and brackets inside the texts');
});

test('workflow file: comments are stripped outside quotes only', () => {
  assert.equal(stripComment('a: "x # y" # c'), 'a: "x # y"');
  assert.equal(stripComment("a: 'it''s # in' # c"), "a: 'it''s # in'");
  assert.equal(stripComment('a: b#c'), 'a: b#c');
  assert.equal(stripComment('# all'), '');
});
