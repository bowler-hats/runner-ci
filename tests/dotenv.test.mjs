// tools/dotenv.mjs: the `.env.example` of the deploy branch keeps every variable of .env.example, with its recommended value
// active, leaves the image overrides commented and holds no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dotenv, KEEP_COMMENTED } from '../tools/dotenv.mjs';

const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const clockExample = readFileSync(new URL('../clock/.env.example', import.meta.url), 'utf8');
const builderExample = readFileSync(new URL('../builder/.env.example', import.meta.url), 'utf8');
const vars = (text, re) => new Map([...text.matchAll(re)].map((m) => [m[1], m[2]]));
const ACTIVE = /^([A-Z][A-Z0-9_]*)=(.*)$/gm;
const COMMENTED = /^# ([A-Z][A-Z0-9_]*)=(.*)$/gm;

for (const [stack, text] of [['runners', example], ['clock', clockExample], ['builder', builderExample]]) test(`dotenv (${stack}): every recommended value becomes active, unchanged; the image overrides stay commented`, () => {
  const out = dotenv(text);
  const active = vars(out, ACTIVE);
  const before = new Map([...vars(text, ACTIVE), ...vars(text, COMMENTED)]);
  for (const [name, value] of before) {
    if (KEEP_COMMENTED.has(name)) {
      assert.ok(!active.has(name), `${name} must stay commented`);
      assert.match(out, new RegExp(`^# ${name}=`, 'm'));
    } else assert.equal(active.get(name), value, `${name}: active line with the same value expected`);
  }
  assert.equal(active.size, before.size - [...before.keys()].filter((n) => KEEP_COMMENTED.has(n)).length);
});

test('dotenv: no secret, and a header that says what to set', () => {
  const out = dotenv(example);
  for (const name of ['PAT_1', 'PAT_2']) assert.equal(vars(out, ACTIVE).get(name), '', `${name} must be empty`);
  assert.match(out.split('\n')[0], /read by Dockhand/);
  assert.equal(out.split('\n').length, example.split('\n').length + 1, 'one more header line, nothing dropped');
});

test('dotenv (clock): no secret, its own header', () => {
  const out = dotenv(clockExample);
  assert.equal(vars(out, ACTIVE).get('CLOCK_HC_PING_KEY'), '', 'the ping key is left empty (a secret of Dockhand)');
  assert.equal(vars(out, ACTIVE).get('CLOCK_ORG'), '');
  assert.match(out.split('\n')[0], /^# runner-ci clock stack, read by Dockhand/);
  assert.doesNotMatch(out, /PAT_1/);
});

test('dotenv (clock): the header and the guide ask for the same two settings at the creation of the stack', () => {
  const header = dotenv(clockExample).split('\n').slice(0, 2).join(' ');
  assert.match(header, /CLOCK_ORG/);
  assert.match(header, /CLOCK_HC_PING_KEY \(a secret in Dockhand; optional/);
  const guide = readFileSync(new URL('../GUIDE.md', import.meta.url), 'utf8');
  const step1 = guide.split('\n').find((l) => l.startsWith('1. **Dockhand stack.** Stacks -> From Git (Depuis Git): the repository `runner-ci` of step 3, Stack name `runner-clock`'));
  assert.ok(step1, 'step 1 of the clock set-up');
  assert.match(step1, /set two values: `CLOCK_ORG=`.*`CLOCK_HC_PING_KEY=`.*\*\*secret\*\*/);
  assert.doesNotMatch(step1, /and nothing else/, 'no longer says the organization alone');
  assert.match(guide, /Once, in Healthchecks, set the period and grace time of the `clock` check\.\*\* Auto provisioning creates it with a period of 1 day and a grace time of 1 hour/);
});

test('dotenv: refuses a file that is not the env.example of this stack', () => {
  assert.throws(() => dotenv('FOO=1\n'), /header expected/);
});
