// Job-started hook of the runner image (images/runner/job-started.sh): replayed here on event payloads, with jq (the image
// has it). A refusal must exit non-zero before the job's first step; an accepted job exits 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const hook = new URL('../images/runner/job-started.sh', import.meta.url).pathname;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-hook-'));
const run = (event, env = {}) => {
  const file = path.join(dir, `${Math.random()}.json`);
  fs.writeFileSync(file, JSON.stringify(event));
  const r = spawnSync('bash', ['-e', hook], { encoding: 'utf8', env: { PATH: process.env.PATH, RUNNER_CI_HOOK: '1', GITHUB_EVENT_PATH: file, GITHUB_ACTOR: 'alice', ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
};
const repo = { full_name: 'acme/app', private: true };
const pr = (head) => ({ repository: repo, pull_request: { head: { repo: head }, base: { repo: { full_name: 'acme/app' } } } });

test('accepted: push and pull request of a private repository', () => {
  assert.equal(run({ repository: repo }).code, 0);
  assert.equal(run(pr({ full_name: 'acme/app' })).code, 0);
  assert.equal(run({ schedule: '0 5 * * 1' }).code, 0, 'event without repository field (schedule): repository visibility already checked at registration');
});

test('refused: public repository', () => {
  const r = run({ repository: { full_name: 'acme/app', private: false } });
  assert.equal(r.code, 1);
  assert.match(r.out, /public repository acme\/app/);
});

test('refused: pull request or run from another repository, or from a deleted fork', () => {
  assert.equal(run(pr({ full_name: 'mallory/app' })).code, 1);
  assert.equal(run(pr(null)).code, 1);
  assert.equal(run({ repository: repo, workflow_run: { head_repository: { full_name: 'mallory/app' } } }).code, 1);
  assert.equal(run({ repository: repo, workflow_run: { head_repository: { full_name: 'acme/app' } } }).code, 0);
});

test('actors: any actor when ALLOWED_ACTORS is empty, only the listed ones otherwise', () => {
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'alice, renovate[bot]' }).code, 0);
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'alice,renovate[bot]', GITHUB_TRIGGERING_ACTOR: 'renovate[bot]' }).code, 0);
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'bob' }).code, 1);
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'alice', GITHUB_TRIGGERING_ACTOR: 'mallory' }).code, 1);
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'alicex' }).code, 1, 'no prefix match');
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'alice', GITHUB_ACTOR: '' }).code, 1, 'unknown actor refused');
});

test('refused: unreadable event payload', () => {
  const r = spawnSync('bash', ['-e', hook], { encoding: 'utf8', env: { PATH: process.env.PATH, RUNNER_CI_HOOK: '1', GITHUB_EVENT_PATH: '/nonexistent' } });
  assert.equal(r.status, 1);
});

test('refused: runner settings missing from the environment (filter would be off)', () => {
  const r = run({ repository: repo }, { RUNNER_CI_HOOK: '' });
  assert.equal(r.code, 1);
  assert.match(r.out, /runner settings missing/);
});

test('actors: a trailing comma admits no empty actor; a comment on a fork pull request is filtered by actor', () => {
  assert.equal(run({ repository: repo }, { ALLOWED_ACTORS: 'alice,', GITHUB_ACTOR: '' }).code, 1);
  const comment = { repository: repo, issue: { pull_request: { url: 'https://api.github.com/repos/acme/app/pulls/1' } }, comment: { body: '/run' } };
  assert.equal(run(comment, { ALLOWED_ACTORS: 'alice', GITHUB_ACTOR: 'mallory' }).code, 1);
  assert.equal(run(comment, { ALLOWED_ACTORS: 'alice' }).code, 0);
});

// End-of-life date of the runner version (entrypoint's eol_state), with a stand-in for the GitHub API.
const entry = new URL('../images/runner/entrypoint.sh', import.meta.url).pathname;
// The image has GNU date; on a Mac it goes by the name gdate (Homebrew coreutils).
const eol = (answer, version = '2.338.2') => spawnSync('bash', ['-c', `if command -v gdate >/dev/null; then date() { gdate "$@"; }; fi
  eval "$(sed -n '/^eol_state()/,/^}/p' "$1")"
  api() { [ "$ANSWER" = fail ] && return 22; echo "$ANSWER"; }; base=/repos/a/b version="$2"; eol_state`, '_', entry, version],
  { encoding: 'utf8', env: { PATH: process.env.PATH, ANSWER: answer } }).stdout.trim();

test('runner end-of-life date: passed, scheduled, none, unreadable', () => {
  assert.match(eol('2020-01-01T00:00:00Z'), /^passed 2020-01-01/);
  assert.match(eol('2999-01-01T00:00:00Z'), /^until 2999-01-01/);
  assert.equal(eol('none'), 'none');
  assert.match(eol('not-a-date'), /^unknown date unreadable/);
  assert.match(eol('fail'), /^unknown deprecations endpoint unreadable/);
  assert.match(eol('2020-01-01T00:00:00Z', ''), /^unknown version unreadable/);
});
