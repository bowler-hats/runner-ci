// Expiration date of the PAT (images/runner/entrypoint.sh, pat_expiry): replayed here with a stand-in for curl. The date goes to
// the log and to a runner label; whatever GitHub answers, the registration goes on and the token stays out of both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const entrypoint = fs.readFileSync(new URL('../images/runner/entrypoint.sh', import.meta.url), 'utf8');
const cut = (from, to) => {
  const start = entrypoint.indexOf(from);
  const end = entrypoint.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} not found`);
  return entrypoint.slice(start, end);
};
const dateBlock = cut('pat_expiry() {', '# Just-in-time configuration');
const bodyBlock = cut('jq -n --arg name', 'read -r runner_id jit');
const labelsLine = entrypoint.match(/^labels='.*'$/m)[0];   // the runner image's labels, as the entrypoint sets them
const TOKEN = 'dummy-token-4242';

// Runs the real blocks under the entrypoint's shell options; headers null: curl fails.
const run = (headers) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pat-expiry-'));
  fs.writeFileSync(path.join(dir, 'headers'), headers ?? '');
  fs.writeFileSync(path.join(dir, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/calls"\n${headers === null ? 'exit 22' : `cat "${dir}/headers"`}\n`, { mode: 0o755 });
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${labelsLine}\n${dateBlock}\nname=n group_id=1 body="${dir}/body"\n${bodyBlock}\necho registered`], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, PAT: TOKEN } });
  const body = fs.existsSync(path.join(dir, 'body')) ? JSON.parse(fs.readFileSync(path.join(dir, 'body'), 'utf8')) : null;
  const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8');
  fs.rmSync(dir, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /registered/);
  for (const text of [r.stdout, r.stderr, JSON.stringify(body), calls]) assert.ok(!text.includes(TOKEN), 'the token appears nowhere');
  assert.deepEqual(body.labels.slice(0, 4), ['self-hosted', 'Linux', 'X64', 'docker'], 'the labels jobs ask for do not change');
  return { out: r.stdout + r.stderr, extra: body.labels.slice(4) };
};
const answer = (value) => `HTTP/2 200 \r\nserver: github.com\r\n${value ? `GitHub-Authentication-Token-Expiration: ${value}\r\n` : ''}\r\n`;

test('a date: printed and added as a label, in UTC', () => {
  assert.deepEqual(run(answer('2099-12-06 22:59:59 UTC')).extra, ['pat-expires-2099-12-06']);
  assert.deepEqual(run(answer('2099-12-06 22:59:59 -0700')).extra, ['pat-expires-2099-12-07']);
  assert.match(run(answer('2099-12-06 22:59:59 UTC')).out, /^PAT expires on 2099-12-06$/m);
});

test('less than 30 days left: warning', () => {
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const r = run(answer(`${soon} 12:00:00 UTC`));
  assert.deepEqual(r.extra, [`pat-expires-${soon}`]);
  assert.match(r.out, new RegExp(`WARNING the PAT expires on ${soon}`));
});

test('token without an expiration date: said, label pat-expires-never', () => {
  const r = run(answer(''));
  assert.deepEqual(r.extra, ['pat-expires-never']);
  assert.match(r.out, /PAT without an expiration date/);
});

test('date unreadable or GitHub silent: no label, the registration goes on', () => {
  for (const headers of [null, answer('soon'), answer('$(touch /tmp/x)')]) {
    const r = run(headers);
    assert.deepEqual(r.extra, []);
    assert.match(r.out, /expiration date of the PAT not read/);
  }
});
