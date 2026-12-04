// Checks of the runner-ci repository: `node --test 'tests/*.test.mjs'` from the root. The compose follows the compose security
// rules (variables and .env): ${VAR:?...} to set (empty active line of .env.example), ${VAR:-value} recommended (same value
// in a comment of .env.example and as the entry's default), ${VAR:-} optional (empty commented line), never a bare ${VAR}.
// On top of that come the guards specific to a public repository that publishes a runner image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { IMAGES, render, version } from '../tools/render-version.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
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

test('compose: no build on the host, repository images at the version of VERSION', () => {
  assert.doesNotMatch(compose, /^\s+build:/m, 'images published by this repository: nothing to build on the host');
  const v = version();
  for (const image of Object.values(IMAGES)) {
    assert.match(compose, new RegExp(`\\$\\{IMAGE_[A-Z]+:-${image}:${v.replaceAll('.', '\\.')}\\}`), `${image}:${v} expected in the compose`);
  }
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

test('version: VERSION has its section in CHANGELOG.md', () => {
  const v = version();
  assert.match(read('CHANGELOG.md'), new RegExp(`^## v${v.replaceAll('.', '\\.')} `, 'm'), `section "## v${v} (date)" expected`);
});

test('render-version: each repository image gets its version and its digest', () => {
  const a = `sha256:${'a'.repeat(64)}`;
  const b = `sha256:${'b'.repeat(64)}`;
  const v = version();
  const { text, n } = render(compose, v, { runner: a, egress: b });
  assert.equal(n, 2);
  assert.ok(text.includes(`${IMAGES.runner}:${v}@${a}`) && text.includes(`${IMAGES.egress}:${v}@${b}`));
  assert.equal(render(text, v, { runner: a, egress: b }).text, text, 'idempotent rendering');
  assert.equal(render(env, v, { runner: a, egress: b }).n, 2);
  assert.throws(() => render(compose, v, { runner: 'sha256:short', egress: b }));
  assert.equal(render(compose.replace(`runner-ci:${v}`, 'runner-ci:0.0.1'), v, { runner: a, egress: b }).n, 1);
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
