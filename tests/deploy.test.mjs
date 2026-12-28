// Deploy branch: tools/deploy-files.sh (files written by a job without any right), then the inline step of the deploy job
// (.github/workflows/ci.yml), run against a stub of gh: which Git data API calls it makes for a new branch, a moved release
// and an unchanged one, and that a failed blob stops everything. The real calls run in the deploy job on main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const files = new URL('../tools/deploy-files.sh', import.meta.url).pathname;
const ci = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

// The `run: |` block of the step named `name` (indentation removed).
function stepScript(name) {
  const lines = ci.split('\n');
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(at >= 0, `step "${name}" in ci.yml`);
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|$/.test(l));
  const indent = lines[run].search(/\S/);
  const body = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() && l.search(/\S/) <= indent) break;
    body.push(l.slice(indent + 2));
  }
  return body.join('\n');
}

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

function prepare() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
  fs.mkdirSync(path.join(dir, 'release'));
  fs.writeFileSync(path.join(dir, 'release', 'docker-compose.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(dir, 'release', 'env.example'), '# runner-ci stack: test\nPAT_1=\n# ORG_1=\n');
  fs.writeFileSync(path.join(dir, 'release', 'clock-docker-compose.yml'), 'services: {clock: {}}\n');
  fs.writeFileSync(path.join(dir, 'release', 'clock-env.example'), '# runner-ci clock stack: test\nCLOCK_ORG=\n# CLOCK_GRACE=5m\n# IMAGE_CLOCK=ghcr.io/x/y:1\n# CLOCK_HC_PING_KEY=\n');
  fs.writeFileSync(path.join(dir, 'release', 'backup-docker-compose.yml'), 'services: {backup: {}}\n');
  fs.writeFileSync(path.join(dir, 'release', 'backup-env.example'), '# runner-ci backup stack: test\nBACKUP_ORG=\n# BACKUP_TIME=02:30\n# IMAGE_BACKUP=ghcr.io/x/y:1\n# RESTIC_PASSWORD=\n');
  fs.writeFileSync(path.join(dir, 'release', 'builder-docker-compose.yml'), 'services: {builder: {}}\n');
  fs.writeFileSync(path.join(dir, 'release', 'builder-env.example'), '# runner-ci builder stack: test\nBUILDER_PAT=\n# BUILDERS=1\n# IMAGE_BUILDER=ghcr.io/x/y:1\n');
  execFileSync(files, [path.join(dir, 'release'), '1.2.3', path.join(dir, 'out')], { stdio: 'ignore' });
  return dir;
}

function run(branch, blob = 'ok') {
  const dir = prepare();
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'gh'), STUB, { mode: 0o755 });
  const log = path.join(dir, 'log');
  fs.writeFileSync(log, '');
  let out, status = 0;
  try {
    out = execFileSync('bash', ['-c', stepScript('Deploy branch followed by Dockhand')], {
      env: {
        ...process.env,
        PATH: `${dir}/bin:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'o/r',
        V: '1.2.3',
        DIR: path.join(dir, 'out'),
        BRANCH: 'deploy',
        STUB_LOG: log,
        STUB_BRANCH: branch,
        STUB_BLOB: blob,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    ({ stdout: out, status } = e);
  }
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
  return { out, status, calls };
}

test('deploy files: release composes (runners at the root, clock in clock/), .env.example made by tools/dotenv.mjs, README of the version', () => {
  const out = path.join(prepare(), 'out');
  assert.deepEqual(fs.readdirSync(out).sort(), ['README.md', 'backup', 'builder', 'clock', 'docker-compose.yml', 'env']);
  assert.deepEqual(fs.readdirSync(path.join(out, 'clock')).sort(), ['docker-compose.yml', 'env']);
  assert.equal(fs.readFileSync(path.join(out, 'clock', 'docker-compose.yml'), 'utf8'), 'services: {clock: {}}\n');
  const clockEnv = fs.readFileSync(path.join(out, 'clock', 'env'), 'utf8');
  assert.match(clockEnv, /^# runner-ci clock stack, read by Dockhand/);
  assert.match(clockEnv, /^CLOCK_ORG=$/m);
  assert.match(clockEnv, /^CLOCK_GRACE=5m$/m, 'recommended value made active');
  assert.match(clockEnv, /^CLOCK_HC_PING_KEY=$/m, 'secret left empty');
  assert.match(clockEnv, /^# IMAGE_CLOCK=/m, 'image override stays commented (rollback only)');
  assert.doesNotMatch(clockEnv, /PAT_1/);
  assert.deepEqual(fs.readdirSync(path.join(out, 'backup')).sort(), ['docker-compose.yml', 'env']);
  assert.equal(fs.readFileSync(path.join(out, 'backup', 'docker-compose.yml'), 'utf8'), 'services: {backup: {}}\n');
  const backupEnv = fs.readFileSync(path.join(out, 'backup', 'env'), 'utf8');
  assert.match(backupEnv, /^# runner-ci backup stack, read by Dockhand/);
  assert.match(backupEnv, /^BACKUP_ORG=$/m);
  assert.match(backupEnv, /^BACKUP_TIME=02:30$/m, 'recommended value made active');
  assert.match(backupEnv, /^RESTIC_PASSWORD=$/m, 'secret left empty');
  assert.match(backupEnv, /^# IMAGE_BACKUP=/m, 'image override stays commented (rollback only)');
  assert.deepEqual(fs.readdirSync(path.join(out, 'builder')).sort(), ['docker-compose.yml', 'env']);
  assert.equal(fs.readFileSync(path.join(out, 'builder', 'docker-compose.yml'), 'utf8'), 'services: {builder: {}}\n');
  const builderEnv = fs.readFileSync(path.join(out, 'builder', 'env'), 'utf8');
  assert.match(builderEnv, /^# runner-ci builder stack, read by Dockhand/);
  assert.match(builderEnv, /^BUILDER_PAT=$/m, 'secret left empty');
  assert.match(builderEnv, /^BUILDERS=1$/m, 'recommended value made active');
  assert.match(builderEnv, /^# IMAGE_BUILDER=/m, 'image override stays commented (rollback only)');
  assert.equal(fs.readFileSync(path.join(out, 'docker-compose.yml'), 'utf8'), 'services: {}\n');
  const env = fs.readFileSync(path.join(out, 'env'), 'utf8');
  assert.match(env, /read by Dockhand/);
  assert.match(env, /^PAT_1=$/m);
  assert.match(env, /^ORG_1=$/m);
  assert.doesNotMatch(env, /^# ORG_1=/m);
  const readme = fs.readFileSync(path.join(out, 'README.md'), 'utf8');
  assert.match(readme, /^# runner-ci 1\.2\.3, as deployed$/m);
  assert.match(readme, /clock\//);
  assert.match(readme, /backup\//);
  assert.match(readme, /builder\//);
});

test('deploy job: runs no file of the repository (no checkout), names the step the tests run', () => {
  const job = ci.slice(ci.indexOf('\n  deploy:\n'), ci.indexOf('\n  site-build:\n'));
  assert.doesNotMatch(job, /actions\/checkout|tools\/|tests\//);
  assert.match(job, /DIR: deploy-files\n/);
  assert.match(job, /BRANCH: deploy\n/);
});

test('deploy branch: created on the first release, with the nine files', () => {
  const { out, calls } = run('missing');
  const tree = JSON.parse(calls.find(([a]) => a.includes('git/trees'))[1]);
  assert.deepEqual(tree.tree.map((t) => t.path), ['docker-compose.yml', '.env.example', 'README.md', 'clock/docker-compose.yml', 'clock/.env.example', 'backup/docker-compose.yml', 'backup/.env.example', 'builder/docker-compose.yml', 'builder/.env.example'], 'the runners\' stack stays at the root, the others are in their folders');
  const blobs = calls.filter(([a]) => a.includes('git/blobs')).map(([, b]) => JSON.parse(b).content);
  assert.ok(blobs.find((c) => c.includes('read by Dockhand') && c.includes('PAT_1')), '.env.example blob made by tools/dotenv.mjs');
  assert.ok(blobs.find((c) => c.includes('clock stack, read by Dockhand') && c.includes('CLOCK_ORG=')), 'clock/.env.example blob');
  assert.ok(blobs.find((c) => c.includes('backup stack, read by Dockhand') && c.includes('BACKUP_ORG=')), 'backup/.env.example blob');
  assert.ok(blobs.find((c) => c.includes('builder stack, read by Dockhand') && c.includes('BUILDER_PAT=')), 'builder/.env.example blob');
  assert.equal(blobs.length, 9);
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

test('deploy branch: a blob that fails stops the step before any tree, commit or ref', () => {
  const { status, calls } = run('tree-old', 'fail');
  assert.notEqual(status, 0);
  assert.ok(!calls.some(([a]) => /git\/trees|git\/commits|git\/refs/.test(a)));
});
