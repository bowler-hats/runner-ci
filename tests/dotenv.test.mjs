// tools/dotenv.mjs: the `.env` of the deploy branch keeps every variable of .env.example, with its recommended value
// active, leaves the image overrides commented and holds no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dotenv, KEEP_COMMENTED } from '../tools/dotenv.mjs';

const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const vars = (text, re) => new Map([...text.matchAll(re)].map((m) => [m[1], m[2]]));
const ACTIVE = /^([A-Z][A-Z0-9_]*)=(.*)$/gm;
const COMMENTED = /^# ([A-Z][A-Z0-9_]*)=(.*)$/gm;

test('dotenv: every recommended value becomes active, unchanged; the image overrides stay commented', () => {
  const out = dotenv(example);
  const active = vars(out, ACTIVE);
  const before = new Map([...vars(example, ACTIVE), ...vars(example, COMMENTED)]);
  for (const [name, value] of before) {
    if (KEEP_COMMENTED.has(name)) {
      assert.ok(!active.has(name), `${name} must stay commented`);
      assert.match(out, new RegExp(`^# ${name}=`, 'm'));
    } else assert.equal(active.get(name), value, `${name}: active line with the same value expected`);
  }
  assert.equal(active.size, before.size - KEEP_COMMENTED.size);
});

test('dotenv: no secret, and a header that says what to set', () => {
  const out = dotenv(example);
  for (const name of ['PAT_1', 'PAT_2']) assert.equal(vars(out, ACTIVE).get(name), '', `${name} must be empty`);
  assert.match(out.split('\n')[0], /read by Dockhand/);
  assert.equal(out.split('\n').length, example.split('\n').length + 1, 'one more header line, nothing dropped');
});

test('dotenv: refuses a file that is not the env.example of this stack', () => {
  assert.throws(() => dotenv('FOO=1\n'), /header expected/);
});
