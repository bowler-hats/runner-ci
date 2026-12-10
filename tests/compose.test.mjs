// Checks of the runner-ci repository: `node --test 'tests/*.test.mjs'` from the root. The compose follows the compose security
// rules (variables and .env): ${VAR:?...} to set (empty active line of .env.example), ${VAR:-value} recommended (same value
// in a comment of .env.example and as the entry's default), ${VAR:-} optional (empty commented line), never a bare ${VAR}.
// On top of that come the guards specific to a public repository that publishes a runner image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { IMAGES, SOURCE_TAG, render, version } from '../tools/render-version.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
// a > b for two X.Y.Z.
const newer = (a, b) => { const [x, y] = [a, b].map((s) => s.split('.').map(Number)); const i = x.findIndex((n, k) => n !== y[k]); return i >= 0 && x[i] > y[i]; };
const compose = read('docker-compose.yml');
const env = read('.env.example');
const entrypoint = read('images/runner/entrypoint.sh');
const workflows = fs.readdirSync(new URL('.github/workflows/', root)).map((f) => [f, read(`.github/workflows/${f}`)]);

const interpolations = (text) =>
  [...text.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|:\?|-|\?)([^}]*))?\}/g)].map(([raw, name, form, value]) => ({
    raw,
    name,
    form: form ?? '',
    value: value ?? '',
  }));
const envLines = (pattern) => new Map([...env.matchAll(pattern)].map(([, name, value]) => [name, value]));
const active = envLines(/^([A-Z_][A-Z0-9_]*)=(.*)$/gm);
const commented = envLines(/^# ([A-Z_][A-Z0-9_]*)=(.*)$/gm);

test('compose: each setting has its form and its .env.example line', () => {
  const seen = new Map();
  for (const v of interpolations(compose)) {
    assert.ok(v.form === ':-' || v.form === ':?', `${v.raw}: neither recommended value (:-) nor requirement (:?)`);
    if (v.form === ':?') {
      assert.ok(v.value.trim(), `${v.raw}: empty message`);
      assert.equal(active.get(v.name), '', `${v.name} to set: empty active line expected in .env.example`);
      continue;
    }
    assert.ok(commented.has(v.name), `${v.name}: line "# ${v.name}=${v.value}" expected in .env.example`);
    assert.equal(commented.get(v.name), v.value, `${v.name}: .env.example value differs from the compose`);
    if (seen.has(v.name)) assert.equal(seen.get(v.name), v.value, `${v.name}: two recommended values in the compose`);
    seen.set(v.name, v.value);
  }
  for (const name of [...active.keys(), ...commented.keys()]) {
    if (name === 'COMPOSE_PROFILES') continue; // read by compose itself
    assert.ok(interpolations(compose).some((v) => v.name === name), `${name}: .env.example line that the compose does not read`);
  }
});

test('compose: ${VAR:?} only in an always-active service (not in repo-2, which has a profile)', () => {
  const repo2 = compose.slice(compose.indexOf('\n  repo-2:'), compose.indexOf('\nnetworks:'));
  assert.doesNotMatch(repo2, /:\?/, 'compose evaluates :? even with the profile off: the whole stack would refuse to start');
});

test('compose: the entrypoint defaults equal those of the compose', () => {
  const fromCompose = new Map(interpolations(compose).filter((v) => v.form === ':-').map((v) => [v.name, v.value]));
  let compared = 0;
  for (const [, name, value] of entrypoint.matchAll(/\$\{([A-Z_][A-Z0-9_]*):-([^}]*)\}/g)) {
    if (!fromCompose.has(name)) continue;
    assert.equal(value, fromCompose.get(name), `${name}: entrypoint default differs from the compose`);
    compared++;
  }
  assert.ok(compared >= 1, 'RUNNER_PREFIX expected in the entrypoint');
});

test('compose: no build on the host, repository images tagged unreleased (the release pins version and digest)', () => {
  assert.doesNotMatch(compose, /^\s+build:/m, 'images published by this repository: nothing to build on the host');
  for (const image of Object.values(IMAGES)) {
    assert.match(compose, new RegExp(`\\$\\{IMAGE_[A-Z]+:-${image.replaceAll('.', '\\.')}:${SOURCE_TAG}\\}`), `${image}:${SOURCE_TAG} expected in the compose`);
    assert.ok(env.includes(`=${image}:${SOURCE_TAG}\n`), `${image}:${SOURCE_TAG} expected in .env.example`);
  }
  assert.ok(!fs.existsSync(new URL('VERSION', root)), 'no VERSION file: the version is the one CHANGELOG.md opens on');
});

test('compose: one internal network per repository, the proxy on each', () => {
  const networks = [...compose.matchAll(/^    networks: \[([^\]]+)\]/gm)].map(([, l]) => l.split(',').map((x) => x.trim()));
  const runners = networks.filter((r) => r.length === 1).map((r) => r[0]);
  const proxy = networks.find((r) => r.includes('egress'));
  assert.ok(runners.length >= 2 && new Set(runners).size === runners.length, `runner networks: ${runners}`);
  for (const r of runners) assert.ok(proxy.includes(r), `${r}: the proxy is not on it`);
});

test('compose: hard rules (no version:, no published port, no privileged, hardening)', () => {
  assert.doesNotMatch(compose, /^version:/m);
  assert.doesNotMatch(compose, /^\s+ports:/m, 'the stack publishes no port');
  assert.doesNotMatch(compose, /privileged|network_mode|docker\.sock|env_file/);
  for (const directive of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'pids_limit:', 'mem_limit:', 'memswap_limit:', 'logging: *logging']) {
    assert.equal(compose.split(directive).length - 1, 2, `${directive}: expected on the runners (anchor) and on the proxy`);
  }
  assert.match(compose, /mem_limit: \$\{MEMORY_MAX:-7g\}[^\n]*\n  memswap_limit: \$\{MEMORY_MAX:-7g\}/, 'runners: swap limit equal to the memory limit (no swap)');
  assert.match(compose, /mem_limit: 256m\n    memswap_limit: 256m\n/, 'proxy: swap limit equal to the memory limit (no swap)');
  assert.match(compose, /^x-logging: &logging[^\n]*\n  driver: local$/m, 'logs rotated by the local driver');
  assert.match(compose, /internal: true/);
  assert.equal(compose.split('enable_ipv6: false').length - 1, 2, 'runner networks (anchor) and proxy network IPv4 only');
  assert.match(compose, /com\.docker\.network\.bridge\.gateway_mode_ipv4: isolated/);
});

test('public repository: no served repository name or token in the stack files', () => {
  for (const [f, t] of [['docker-compose.yml', compose], ['.env.example', env]]) {
    assert.doesNotMatch(t, /bowler-hats\/(?!runner-ci)/, `${f}: served repository name (it goes in the installation's .env)`);
    assert.doesNotMatch(t, /github_pat_|ghp_/, `${f}: token`);
  }
});

test('entrypoint: refuses a public repository or an open runner group before any runner configuration', () => {
  const guard = entrypoint.indexOf('api GET "$base" ".private | tostring"');
  const group = entrypoint.indexOf('[ "$public" = false ]');
  const configuration = entrypoint.indexOf('/actions/runners/generate-jitconfig');
  assert.ok(guard > 0 && group > guard && configuration > group, 'repository visibility and runner group read before the configuration request');
  assert.match(entrypoint, /\[ "\$private" = true \] \|\|/, 'repository: only "true" lets it through');
  assert.match(entrypoint, /\[ "\$public" = false \] \|\|/, 'organization: only a group closed to public repositories lets it through');
  assert.doesNotMatch(entrypoint, /registration-token|config\.sh/, 'just-in-time configuration only (one runner, one job)');
  assert.match(entrypoint, /\.\/run\.sh --jitconfig/);
  assert.match(entrypoint, /setpriv --reuid=runner --regid=runner --init-groups --reset-env/);
  assert.match(entrypoint, /ACTIONS_RUNNER_HOOK_JOB_STARTED=\/usr\/local\/bin\/job-started\.sh/, 'job-started hook set in the runner environment');
  assert.match(entrypoint, /watch_job "\$pid" \$\(\( timeout_minutes \* 60 \)\)/, 'job duration cap armed');
  assert.match(entrypoint, /RUNNER_CI_HOOK=1/, 'marker the hook requires (its settings reached it)');
  const eol = entrypoint.indexOf('/actions/runners/deprecations/');
  assert.ok(eol > group && eol < configuration, 'runner end-of-life date read before the configuration request (no self-update)');
});

test('images: bases pinned by version and digest', () => {
  for (const f of ['images/runner/Dockerfile', 'images/egress/Dockerfile']) {
    const lines = [...read(f).matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim)];
    assert.ok(lines.length >= 1, `${f}: FROM`);
    const stages = new Set();
    for (const [, i, as] of lines) {
      // A FROM that names an earlier stage of the same Dockerfile pulls nothing.
      if (!stages.has(i)) assert.match(i, /^[^:@\s]+:[^@\s]+@sha256:[0-9a-f]{64}$/, `${f}: ${i} without version or without digest`);
      if (as) stages.add(as);
    }
  }
});

test('workflows: never on a self-hosted runner, actions pinned by digest, permissions closed at the top', () => {
  for (const [f, t] of workflows) {
    assert.doesNotMatch(t, /self-hosted|runs-on:\s*\[?\s*docker|fromJSON/, `${f}: this public repository only runs on GitHub`);
    for (const [, u] of t.matchAll(/uses:\s*(\S+)/g)) {
      if (u.startsWith('./')) continue;
      assert.match(u, /@[0-9a-f]{40}$/, `${f}: ${u} not pinned by digest`);
    }
    assert.match(t, /^permissions: \{\}$/m, `${f}: permissions: {} at the top`);
    assert.doesNotMatch(t, /pull_request_target|workflow_run/, `${f}: trigger that gives permissions to pull request code`);
  }
});

// Privileged jobs run no code of the repository: a job that holds a capability (a write permission, id-token, a secret or
// an environment) neither checks out nor clones the repository, nor runs one of its files, a local action, a build of a
// local context or a package manager or interpreter. Its code is the YAML itself (pinned actions, inline commands).
// Exempt: jobs whose only write is security-events, without any secret (the worst is a false alert in the Security tab).
const jobsOf = (t) => {
  const body = t.slice(t.indexOf('\njobs:\n'));
  return body.split(/\n(?=  [a-z][\w-]*:\n)/).slice(1).map((job) => [job.match(/^  ([\w-]+):/)[1], job]);
};
export function capabilities(job) {
  const caps = [...job.matchAll(/^ {6}([a-z-]+): write\b/gm)].map(([, p]) => p);
  const inline = job.match(/^ {4}permissions:\s*(\{[^}\n]*\}|\S+)\s*$/m)?.[1] ?? '';
  if (/write/.test(inline)) caps.push(`permissions ${inline}`);
  if (/secrets\.|^ {4}secrets:/m.test(job)) caps.push('secret');
  if (/^ {4}environment:/m.test(job)) caps.push('environment');
  return caps;
}
export const REPOSITORY_CODE = [
  [/actions\/checkout@|\bgit clone\b|\bgh repo clone\b|\bgit (fetch|archive)\b/, 'checkout of the repository'],
  [/uses:\s*['"]?\.\//, 'local action'],
  [/docker\/build-push-action@|docker\/bake-action@|docker (buildx )?(build|bake)\b/, 'build of a local context'],
  [/(^|[\s;&|(='"])(\.\.?\/|\$\{?GITHUB_WORKSPACE\}?\/|tools\/|tests\/|images\/|scripts\/)[\w./-]+/m, 'file of the repository'],
  [/\b(bash|sh|zsh|source)\s+(-\w+\s+)*['"]?[\w.$/{}-]*\/[\w.-]+/, 'shell on a file'],
  [/\b(npm|npx|pnpm|yarn|node|deno|bun|make|pip3?|pipx|python3?|uv|ruby|perl|go|cargo)\s/, 'package manager or interpreter'],
];
test('workflows: jobs with rights run no file of the repository', () => {
  for (const [f, t] of workflows) {
    const jobs = jobsOf(t);
    assert.ok(jobs.length > 0, `${f}: no job found`);
    for (const [name, job] of jobs) {
      const caps = capabilities(job);
      if (!caps.length || caps.every((c) => c === 'security-events')) continue;
      for (const [re, what] of REPOSITORY_CODE)
        assert.doesNotMatch(job, re, `${f}: job ${name} holds ${caps.join(', ')} and runs a ${what}`);
    }
  }
});

test('workflows: the required checks exist (organization ruleset: check)', () => {
  const ci = Object.fromEntries(jobsOf(read('.github/workflows/ci.yml')));
  for (const name of ['checks', 'images', 'common', 'version', 'check']) assert.ok(ci[name], `job ${name} in ci.yml`);
  assert.match(ci.check, /^ {4}if: \$\{\{ always\(\) && /m, 'check runs whatever happened upstream');
  assert.match(ci.check, /^ {4}needs: \[checks, fonts-reference, images, common, version\]$/m, 'check needs every job of the pull request CI');
  assert.match(ci.check, /length == 5 and all/, 'check counts every job it needs');
  assert.match(ci.common, /^ {4}uses: bowler-hats\/\.github\/\.github\/workflows\/common-check\.yml@[0-9a-f]{40} # v\d+\.\d+\.\d+$/m,
    'common calls the organization\'s common check at a pinned commit with its version tag');
  assert.match(ci.common, /^ {4}permissions:\n {6}contents: read\n/m, 'common is read-only');
  assert.match(ci.version, /^ {4}uses: bowler-hats\/\.github\/\.github\/workflows\/version-check\.yml@[0-9a-f]{40} # v\d+\.\d+\.\d+$/m,
    'version calls the organization\'s version check at a pinned commit with its version tag');
  assert.match(ci.version, /^ {4}permissions:\n {6}contents: read\n/m, 'version is read-only');
  // The only job with a right that runs code from outside this repository: the shared version workflow, pinned, with
  // exactly the right it asks for and no secret.
  assert.match(ci.release, /^ {4}uses: bowler-hats\/\.github\/\.github\/workflows\/version\.yml@[0-9a-f]{40} # v\d+\.\d+\.\d+$/m,
    'release calls the organization\'s version workflow at a pinned commit with its version tag');
  assert.match(ci.release, /^ {4}permissions:\n {6}contents: write # [^\n]*\n(?! {6})/m, 'release holds contents: write only');
  assert.doesNotMatch(ci.release, /^ {4}secrets:/m, 'no secret passed to the shared workflow');
  assert.doesNotMatch(read('.github/workflows/ci.yml').split('\njobs:\n')[0], /paths(-ignore)?:/, 'no path filter on the workflow');
});

test('renovate: never merges an update by itself, over the shared preset', () => {
  const r = JSON.parse(read('renovate.json'));
  assert.ok(r.extends.includes('github>bowler-hats/.github:renovate-config'), 'extends the shared preset');
  assert.equal(r.vulnerabilityAlerts?.automerge, false, 'security updates never merge by themselves');
  const last = r.packageRules.at(-1);
  assert.equal(last.automerge, false, 'the last rule (applied after the preset) turns automerge off');
  assert.deepEqual(Object.keys(last).filter((k) => k.startsWith('match')), ['matchUpdateTypes'], 'that rule matches on update types only');
  for (const t of ['major', 'minor', 'patch', 'pin', 'pinDigest', 'digest', 'lockFileMaintenance', 'rollback', 'bump', 'replacement'])
    assert.ok(last.matchUpdateTypes.includes(t), `update type ${t} covered`);
  assert.ok(!r.packageRules.some((x) => x.automerge === true) && r.automerge !== true, 'nothing here turns automerge on');
});

test('workflows: the capability detector and the repository-code patterns catch known forms', () => {
  assert.deepEqual(capabilities('  j:\n    permissions: write-all\n'), ['permissions write-all']);
  assert.deepEqual(capabilities('  j:\n    permissions: { contents: write }\n'), ['permissions { contents: write }']);
  assert.deepEqual(capabilities('  j:\n    env:\n      X: ${{ secrets.X }}\n'), ['secret']);
  assert.deepEqual(capabilities('  j:\n    uses: o/r/.github/workflows/x.yml@0\n    secrets: inherit\n'), ['secret']);
  assert.deepEqual(capabilities('  j:\n    environment: prod\n'), ['environment']);
  const caught = (cmd) => REPOSITORY_CODE.some(([re]) => re.test(cmd));
  for (const cmd of ['bash "tools/x.sh"', 'sh r/x.sh', '"$GITHUB_WORKSPACE/x.sh"', 'git clone https://x/r', 'gh repo clone o/r',
    './x.sh', 'source ./env.sh', 'npm ci', 'python3 x.py', 'docker build .', 'uses: ./.github/actions/x'])
    assert.ok(caught(` ${cmd}`), `${cmd} not caught`);
  for (const cmd of ['skopeo copy --all oci-archive:release/runner-ci.tar docker://x', 'gh release create v1 release/notes.md', 'jq -n .'])
    assert.ok(!caught(` ${cmd}`), `${cmd} caught wrongly`);
});

test('version: CHANGELOG.md opens on a version whose notes are in .changes/', () => {
  const v = version();
  assert.match(read(`.changes/v${v}.md`), new RegExp(`^## v${v.replaceAll('.', '\\.')} `), `.changes/v${v}.md holds the notes of v${v}`);
});

test('version: CHANGELOG.md is what changie merge writes from .changes/ (edit .changes/vX.Y.Z.md, never CHANGELOG.md)', () => {
  const files = fs.readdirSync(new URL('.changes/', root)).filter((f) => /^v\d+\.\d+\.\d+\.md$/.test(f))
    .sort((a, b) => (newer(a.slice(1, -3), b.slice(1, -3)) ? -1 : 1));
  const expected = `${read('.changes/header.tpl.md').replace(/\n+$/, '')}\n\n${files.map((f) => read(`.changes/${f}`)).join('\n')}`;
  assert.equal(read('CHANGELOG.md'), expected);
});

test('render-version: each repository image gets its version and its digest', () => {
  const a = `sha256:${'a'.repeat(64)}`;
  const b = `sha256:${'b'.repeat(64)}`;
  const v = '9.8.7';
  const { text, n } = render(compose, v, { runner: a, egress: b });
  assert.equal(n, 2);
  assert.ok(text.includes(`${IMAGES.runner}:${v}@${a}`) && text.includes(`${IMAGES.egress}:${v}@${b}`));
  assert.equal(render(text, v, { runner: a, egress: b }).text, text, 'idempotent rendering');
  assert.equal(render(env, v, { runner: a, egress: b }).n, 2);
  assert.throws(() => render(compose, v, { runner: 'sha256:short', egress: b }));
  assert.equal(render(compose.replace(`runner-ci:${SOURCE_TAG}`, 'runner-ci:0.0.1'), v, { runner: a, egress: b }).n, 1);
  assert.equal(version('# Changelog\n\n## v2.0.1 (2026-12-11)\nA. B.\n\n## v2.0.0 (2026-12-10)\nA. B.\n'), '2.0.1');
  assert.throws(() => version('# Changelog\n'));
});

test('CHANGELOG: each entry fits in 550 characters', () => {
  const entries = read('CHANGELOG.md').split(/^## /m).slice(1);
  assert.ok(entries.length >= 1);
  for (const e of entries) {
    const [title, ...body] = e.trim().split('\n');
    const text = body.join(' ').replace(/\s+/g, ' ').trim();
    assert.ok(text.length > 0 && text.length <= 550, `${title}: ${text.length} characters`);
  }
});
