// Every shell script of the repository parses (bash -n): a quote slipped into a message breaks the runner only at
// start, in the image, which the Docker tests see late; this catches it in the fast tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const scripts = execFileSync('git', ['ls-files', '*.sh'], { encoding: 'utf8' }).split('\n').filter(Boolean);

test('shell scripts parse', () => {
  assert.ok(scripts.includes('images/runner/entrypoint.sh'), 'entrypoint.sh listed');
  for (const f of scripts) {
    try { execFileSync('bash', ['-n', f], { stdio: 'pipe' }); }
    catch (e) { assert.fail(`${f}: ${e.stderr}`); }
  }
});
