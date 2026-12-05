// tools/deploy-branch.sh against a stub of gh: which Git data API calls it makes for a new branch, a moved release and an
// unchanged one, and that a failed blob stops everything. The real calls run in the publish job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = new URL('../tools/deploy-branch.sh', import.meta.url).pathname;
const STUB = `#!/usr/bin/env bash
# Records each call (arguments, then the JSON body when --input -) and answers like gh api --jq would.
body=; [[ " $* " == *" --input - "* ]] && body=$(jq -c .)
printf '%s\\t%s\\n' "$*" "$body" >> "$STUB_LOG"
case "$*" in
  *git/blobs*) [ "$STUB_BLOB" = fail ] && exit 1; printf '%040x\n' "$RANDOM" ;;
  *git/trees*) echo tree-new ;;
  *git/ref/heads/deploy*) [ "$STUB_BRANCH" = missing ] && exit 1; echo c0 ;;
  *git/commits/c0*) echo "$STUB_BRANCH" ;;
  *git/commits*) echo c1 ;;
esac
`;

function run(branch, blob = 'ok') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'gh'), STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(dir, 'env.example'), '# runner-ci stack: test\nPAT_1=\n# ORG_1=\n');
  const log = path.join(dir, 'log');
  fs.writeFileSync(log, '');
  let out, status = 0;
  try {
    out = execFileSync(script, [dir, '1.2.3'], {
      env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', STUB_LOG: log, STUB_BRANCH: branch, STUB_BLOB: blob },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    ({ stdout: out, status } = e);
  }
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => l.split('\t'));
  return { out, status, calls };
}

test('deploy branch: created on the first release, with the three files', () => {
  const { out, calls } = run('missing');
  const tree = JSON.parse(calls.find(([a]) => a.includes('git/trees'))[1]);
  assert.deepEqual(tree.tree.map((t) => t.path), ['docker-compose.yml', '.env', 'README.md']);
  const blobs = calls.filter(([a]) => a.includes('git/blobs')).map(([, b]) => JSON.parse(b).content);
  const env = blobs.find((c) => c.includes('read by Dockhand'));
  assert.ok(env, '.env blob made by tools/dotenv.mjs');
  assert.match(env, /^PAT_1=$/m);
  assert.match(env, /^ORG_1=$/m);
  assert.doesNotMatch(env, /^# ORG_1=/m);
  const commit = JSON.parse(calls.find(([a]) => /git\/commits --input/.test(a))[1]);
  assert.deepEqual(commit, { message: 'runner-ci v1.2.3', tree: 'tree-new', parents: [] });
  assert.ok(calls.some(([a]) => a.includes('repos/o/r/git/refs -f ref=refs/heads/deploy -f sha=c1')));
  assert.match(out, /deploy -> c1 \(v1\.2\.3\)/);
});

test('deploy branch: a new release is a fast-forward commit on top of the previous one', () => {
  const { calls } = run('tree-old');
  const commit = JSON.parse(calls.find(([a]) => /git\/commits --input/.test(a))[1]);
  assert.deepEqual(commit.parents, ['c0']);
  assert.ok(calls.some(([a]) => a.includes('-X PATCH repos/o/r/git/refs/heads/deploy -f sha=c1 -F force=false')));
});

test('deploy branch: unchanged files write nothing', () => {
  const { out, calls } = run('tree-new');
  assert.ok(!calls.some(([a]) => /git\/commits --input|git\/refs/.test(a)));
  assert.match(out, /already holds v1\.2\.3/);
});

test('deploy branch: a blob that fails stops the script before any tree, commit or ref', () => {
  const { status, calls } = run('tree-old', 'fail');
  assert.notEqual(status, 0);
  assert.ok(!calls.some(([a]) => /git\/trees|git\/commits|git\/refs/.test(a)));
});
