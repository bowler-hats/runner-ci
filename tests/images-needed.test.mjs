// Pull requests that do not play the images: the decision of the `images` job (.github/workflows/ci.yml), run as written there,
// with git, in a repository that has this one's files and the partial checkout of that job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
const job = ci.slice(ci.indexOf('\n  images:\n'), ci.indexOf('\n  publish:\n'));
const patterns = job.match(/^ {10}sparse-checkout: \|\n((?: {12}\S.*\n)+)/m)[1].replace(/^ +/gm, '');
const IF = '          if [ "$EVENT" = pull_request ]; then\n';
const decision = job.slice(job.indexOf(IF) + IF.length, job.indexOf('            echo "build=$build" >> "$GITHUB_OUTPUT"'));
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'images-needed-'));
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
git('init', '-q');
for (const f of files) write(f, `${f}\n`);
git('add', '-A', '-f');
git('commit', '-q', '-m', 'base');
const base = git('rev-parse', 'HEAD');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// The answer for one change: made on the whole tree, asked in the partial one.
function needed(change, from = 'HEAD^1') {
  git('sparse-checkout', 'disable');
  git('checkout', '-q', '--detach', base);
  change();
  git('add', '-A', '-f');
  git('commit', '-q', '--allow-empty', '-m', 'change');
  execFileSync('git', ['sparse-checkout', 'set', '--no-cone', '--stdin'], { cwd: dir, input: patterns, stdio: 'pipe' });
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${decision.replace('HEAD^1', from)}`], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  if (r.stdout.endsWith('images played: yes\n')) assert.match(r.stdout, /^(can change the images|no changed file)/, 'the reason is in the log');
  return r.stdout.match(/^images played: (.*\n)$/m)[1];
}
const edit = (...names) => () => names.forEach((f) => { assert.ok(files.includes(f), f); write(f, 'changed\n'); });

test('not played: only files that the job does not have', () => {
  assert.equal(needed(edit('GUIDE.md')), 'no\n');
  assert.equal(needed(edit('GUIDE.md', 'README.md', 'site/page.css', 'tests/site.test.mjs', 'tools/pret.sh', 'renovate.json')), 'no\n');
  assert.equal(needed(edit('GUIDE.md', 'CHANGELOG.md')), 'no\n', 'the version number does not count');
  assert.equal(needed(() => { edit('GUIDE.md')(); write('.changes/unreleased/x.yaml', 'x\n'); }), 'no\n', 'new file of an absent folder');
});

test('played: a file of the images or of their tests, whatever comes with it', () => {
  for (const f of ['images/runner/entrypoint.sh', 'images/clock/panel/public/panel.js', 'docker-compose.yml', 'clock/.env.example', 'tests/stop-test.sh', 'tests/egress-fake.mjs', 'tools/trivy.sh', '.github/workflows/ci.yml'])
    assert.equal(needed(edit('GUIDE.md', f)), 'yes\n', f);
});

test('played: any doubt', () => {
  assert.equal(needed(() => write('new-file', 'x\n')), 'yes\n', 'new file');
  assert.equal(needed(() => write('tests/é [new].sh', 'x\n')), 'yes\n', 'name that git quotes');
  assert.equal(needed(() => fs.rmSync(path.join(dir, 'tests/token-test.sh'))), 'yes\n', 'deleted file');
  assert.equal(needed(() => fs.renameSync(path.join(dir, 'images/runner/job-started.sh'), path.join(dir, 'docs/x.sh'))), 'yes\n', 'moved out of the images');
  assert.equal(needed(edit('GUIDE.md'), 'f'.repeat(40)), 'yes\n', 'base unreadable');
  assert.equal(needed(() => {}), 'yes\n', 'nothing changed');
});

test('the job: always run, every step of the images on the same answer, everything played on main and by hand', () => {
  assert.match(job, /^ {4}if: \$\{\{ !cancelled\(\) && github\.event_name != 'schedule' \}\}$/m);
  assert.match(job, /fetch-depth: 2 /);
  assert.match(job, /^ {10}sparse-checkout-cone-mode: false$/m, 'the list is read as patterns');
  // The decision answers yes or no and nothing else; it is asked on pull requests only.
  assert.ok(job.includes(`          set -euo pipefail
          v=$(sed`));
  assert.ok(job.includes(`            echo "images played: $build"
            echo "build=$build" >> "$GITHUB_OUTPUT"; echo "publish=no" >> "$GITHUB_OUTPUT"
          elif [ "$EVENT" != push ]; then
            echo "build=yes" >> "$GITHUB_OUTPUT"; echo "publish=no" >> "$GITHUB_OUTPUT"
          elif gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/v$v" >/dev/null 2>&1; then
`), 'the decision');
  // After it, a step waits for "publish" only to upload the release's files; the compose files are always read.
  const steps = job.slice(job.indexOf('      - name: Docker >= 28')).split(/^(?= {6}- )/m);
  const others = steps.filter((s) => !/^ {6}(?:- |  )if: steps\.v\.outputs\.build == 'yes'$/m.test(s));
  assert.ok(steps.length - others.length >= 20, 'steps of the images');
  for (const s of others) assert.match(s, /^ {6}- (name: \w+ compose loads |if: steps\.v\.outputs\.publish == 'yes'\n {8}uses: actions\/upload-artifact@)/);
  for (const p of patterns.trim().split('\n').slice(1)) {
    const re = new RegExp(`^${p.replace(/^!\//, '').replace(/[\\.+?^$(){}|[\]]/g, '\\$&').replace(/\*/g, '[^/]*')}`);
    assert.ok(files.some((f) => re.test(f)), `${p}: matches no file`);
  }
});
