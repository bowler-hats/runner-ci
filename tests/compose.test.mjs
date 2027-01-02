// Checks of the runner-ci repository: `node --test 'tests/*.test.mjs'` from the root. The compose follows the compose security
// rules (variables and .env): ${VAR:?...} to set (empty active line of .env.example), ${VAR:-value} recommended (same value
// in a comment of .env.example and as the entry's default), ${VAR:-} optional (empty commented line), never a bare ${VAR}.
// On top of that come the guards specific to a public repository that publishes a runner image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { IMAGES, PINNED_FILES, SOURCE_TAG, render, version } from '../tools/render-version.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
// a > b for two X.Y.Z.
const newer = (a, b) => { const [x, y] = [a, b].map((s) => s.split('.').map(Number)); const i = x.findIndex((n, k) => n !== y[k]); return i >= 0 && x[i] > y[i]; };
const compose = read('docker-compose.yml');
const env = read('.env.example');
const clockCompose = read('clock/docker-compose.yml');
const clockEnv = read('clock/.env.example');
const backupCompose = read('backup/docker-compose.yml');
const backupEnv = read('backup/.env.example');
const builderCompose = read('builder/docker-compose.yml');
const builderEnv = read('builder/.env.example');
const entrypoint = read('images/runner/entrypoint.sh');
const workflows = fs.readdirSync(new URL('.github/workflows/', root)).map((f) => [f, read(`.github/workflows/${f}`)]);

const interpolations = (text) =>
  [...text.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|:\?|-|\?)([^}]*))?\}/g)].map(([raw, name, form, value]) => ({
    raw,
    name,
    form: form ?? '',
    value: value ?? '',
  }));
const envLines = (text, pattern) => new Map([...text.matchAll(pattern)].map(([, name, value]) => [name, value]));
const active = envLines(env, /^([A-Z_][A-Z0-9_]*)=(.*)$/gm);
const commented = envLines(env, /^# ([A-Z_][A-Z0-9_]*)=(.*)$/gm);

// The four stacks follow the same rules: the runners' (root), the clock's (clock/), the backup's (backup/) and the builder's (builder/).
for (const [stack, composeText, envText] of [['runners', compose, env], ['clock', clockCompose, clockEnv], ['backup', backupCompose, backupEnv], ['builder', builderCompose, builderEnv]]) {
  test(`compose (${stack}): each setting has its form and its .env.example line`, () => {
    const act = envLines(envText, /^([A-Z_][A-Z0-9_]*)=(.*)$/gm);
    const com = envLines(envText, /^# ([A-Z_][A-Z0-9_]*)=(.*)$/gm);
    const seen = new Map();
    for (const v of interpolations(composeText)) {
      assert.ok(v.form === ':-' || v.form === ':?', `${v.raw}: neither recommended value (:-) nor requirement (:?)`);
      if (v.form === ':?') {
        assert.ok(v.value.trim(), `${v.raw}: empty message`);
        assert.equal(act.get(v.name), '', `${v.name} to set: empty active line expected in .env.example`);
        continue;
      }
      assert.ok(com.has(v.name), `${v.name}: line "# ${v.name}=${v.value}" expected in .env.example`);
      assert.equal(com.get(v.name), v.value, `${v.name}: .env.example value differs from the compose`);
      if (seen.has(v.name)) assert.equal(seen.get(v.name), v.value, `${v.name}: two recommended values in the compose`);
      seen.set(v.name, v.value);
    }
    for (const name of [...act.keys(), ...com.keys()]) {
      if (name === 'COMPOSE_PROFILES') continue; // read by compose itself
      assert.ok(interpolations(composeText).some((v) => v.name === name), `${name}: .env.example line that the compose does not read`);
    }
  });
}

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
  for (const [file, text, keys] of [['docker-compose.yml', compose, ['runner', 'egress']], ['clock/docker-compose.yml', clockCompose, ['clock']], ['backup/docker-compose.yml', backupCompose, ['backup']], ['builder/docker-compose.yml', builderCompose, ['builder', 'egress']]]) {
    assert.doesNotMatch(text, /^\s+build:/m, `${file}: nothing to build on the host`);
    for (const image of keys.map((k) => IMAGES[k]))
      assert.match(text, new RegExp(`\\$\\{IMAGE_[A-Z]+:-${image.replaceAll('.', '\\.')}:${SOURCE_TAG}\\}`), `${image}:${SOURCE_TAG} expected in ${file}`);
  }
  for (const [file, text, keys] of [['.env.example', env, ['runner', 'egress']], ['clock/.env.example', clockEnv, ['clock']], ['backup/.env.example', backupEnv, ['backup']], ['builder/.env.example', builderEnv, ['builder', 'egress']]]) {
    for (const image of keys.map((k) => IMAGES[k])) assert.ok(text.includes(`=${image}:${SOURCE_TAG}\n`), `${image}:${SOURCE_TAG} expected in ${file}`);
  }
  assert.deepEqual(PINNED_FILES.map((f) => f.source), ['docker-compose.yml', '.env.example', 'clock/docker-compose.yml', 'clock/.env.example', 'backup/docker-compose.yml', 'backup/.env.example', 'builder/docker-compose.yml', 'builder/.env.example'], 'every file that names an image is pinned by the release');
  assert.ok(!fs.existsSync(new URL('VERSION', root)), 'no VERSION file: the version is the one CHANGELOG.md opens on');
});

test('compose: one internal network per repository, the proxy on each', () => {
  const networks = [...compose.matchAll(/^    networks: \[([^\]]+)\]/gm)].map(([, l]) => l.split(',').map((x) => x.trim()));
  const runners = networks.filter((r) => r.length === 1).map((r) => r[0]);
  const proxy = networks.find((r) => r.includes('egress'));
  assert.ok(runners.length >= 2 && new Set(runners).size === runners.length, `runner networks: ${runners}`);
  for (const r of runners) assert.ok(proxy.includes(r), `${r}: the proxy is not on it`);
});

test('compose: a version that replaces the runners or their proxy lets the job in progress end', () => {
  const drain = Number(entrypoint.match(/^DRAIN_SECONDS=\$\{DRAIN_SECONDS:-(\d+)\}$/m)[1]);
  const kill = Number(entrypoint.match(/^STOP_SECONDS=(\d+)$/m)[1]);
  for (const [file, text, services] of [['docker-compose.yml', compose, ['repo-1', 'repo-2']], ['builder/docker-compose.yml', builderCompose, ['builder']]]) {
    const grace = [...text.matchAll(/^\s+stop_grace_period: (\S+)/gm)].map((m) => m[1]);
    assert.deepEqual(grace, ['9m'], `${file}: under the 15 minutes Dockhand leaves a deployment, image download included`);
    assert.ok(drain + kill + 30 <= 9 * 60, `${file}: the wait, the forced end and GitHub's answers fit in the grace period`);
    assert.match(text, /^x-egress-image: &egress-image \$\{IMAGE_EGRESS:-/m);
    assert.match(text, /^    image: \*egress-image$/m, `${file}: the proxy's image`);
    assert.match(text, /^\s+labels:\n\s+runner-ci\.egress: \*egress-image /m, `${file}: a new proxy image replaces the runners too, or the job in progress would lose its network`);
    const proxy = text.match(/^  egress:.*\n(?: {4,}.*\n)+/m)[0];
    for (const s of services) assert.match(proxy.slice(proxy.indexOf('depends_on')), new RegExp(`[\\[ ]${s}[\\]:]`), `${file}: the proxy goes after ${s}`);
    assert.equal(text.split('depends_on:').length - 1, 1, `${file}: nothing waits for the proxy in the compose, or it would be replaced first`);
  }
});

// The organization's checks find the signals to expect in these files: without its label, a stack whose key was never set
// is never missed.
test('compose: a service that signals Healthchecks says which signal and how often', () => {
  const services = PINNED_FILES.filter((f) => f.source.endsWith('.yml')).flatMap(({ source }) => {
    const text = fs.readFileSync(new URL(source, root), 'utf8');
    return text.slice(text.search(/^services:/m)).split(/^(?= {2}[a-z][\w-]*:)/m).slice(1).map((s) => ({ name: `${source}, ${s.match(/^ {2}([\w-]+)/)[1]}`, s }));
  });
  const signals = services.filter(({ s }) => /_HC_PING_KEY:/.test(s));   // a new key keeps this ending
  assert.deepEqual(signals.map(({ name, s }) => {
    const [, slug, period] = s.match(/^ {4}labels:[^\n]*\n {6}io\.github\.bowler-hats\.battement: (\S+)\n {6}io\.github\.bowler-hats\.battement\.periode: (\S+)\n/m) ?? [];
    assert.equal(slug, s.match(/_HC_SLUG: \$\{\w+_HC_SLUG:-([a-z0-9_-]+)\}/)[1], `${name}: its default signal`);
    return `${slug} ${period}`;
  }), ['clock 5m', 'backup 1d'], 'the periods GUIDE.md asks to set in Healthchecks');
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

// A plain (unquoted) block value may not contain ": ": docker compose then refuses the whole file ("mapping values are not
// allowed"), which is how v1.4.0 published a clock compose that no host could load. Messages of ${VAR:?...} go in quotes.
// A quick guard on the usual form only; the CI loads each compose file with docker compose itself (job images).
const unquotedColons = (text) =>
  text.split('\n').flatMap((line, i) => {
    const m = line.match(/^\s*(?:- )?[\w.-]+: (.*)$/);
    if (!m) return [];
    const value = m[1].replace(/\s+#.*$/, '');
    return /^["'[{|>&*]/.test(value) || !value.includes(': ') ? [] : [`line ${i + 1}: ${line.trim()}`];
  });

test('compose files: no plain value with ": " (not YAML)', () => {
  const overlays = fs.readdirSync(new URL('tests/', root)).filter((f) => f.endsWith('.yml')).map((f) => [`tests/${f}`, read(`tests/${f}`)]);
  for (const [f, t] of [['docker-compose.yml', compose], ['clock/docker-compose.yml', clockCompose], ['builder/docker-compose.yml', builderCompose], ...overlays]) {
    assert.deepEqual(unquotedColons(t), [], `${f}: quote these values`);
  }
  assert.deepEqual(unquotedColons('    environment:\n      A: ${A:?A to set: the thing}\n'), ['line 2: A: ${A:?A to set: the thing}'], 'the guard sees the v1.4.0 form');
});

test('public repository: no served repository name or token in the stack files', () => {
  const clockCode = ['clock', 'clock/panel', 'backup'].flatMap((d) => fs.readdirSync(new URL(`images/${d}/`, root)).filter((f) => f.endsWith('.mjs')).map((f) => [`images/${d}/${f}`, read(`images/${d}/${f}`)]));
  for (const f of fs.readdirSync(new URL('images/clock/panel/public/', root))) clockCode.push([`images/clock/panel/public/${f}`, read(`images/clock/panel/public/${f}`)]);
  for (const [f, t] of clockCode) assert.doesNotMatch(t, /bowler-hats\/(?!runner-ci)/, `${f}: another repository's name`);
  for (const [f, t] of [['docker-compose.yml', compose], ['.env.example', env], ['clock/docker-compose.yml', clockCompose], ['clock/.env.example', clockEnv], ['backup/docker-compose.yml', backupCompose], ['backup/.env.example', backupEnv], ['builder/docker-compose.yml', builderCompose], ['builder/.env.example', builderEnv]]) {
    assert.doesNotMatch(t, /bowler-hats\/(?!runner-ci)/, `${f}: served repository name (it goes in the stack's variables in Dockhand)`);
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
  for (const f of ['images/runner/Dockerfile', 'images/egress/Dockerfile', 'images/clock/Dockerfile', 'images/backup/Dockerfile', 'images/builder/Dockerfile']) {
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

test('clock compose (clock and panel): hardened, non-root, read-only, bounded, a volume each, ports on every interface by default (home network)', () => {
  assert.doesNotMatch(clockCompose, /^version:/m);
  assert.doesNotMatch(clockCompose, /privileged|network_mode|docker\.sock|env_file|pid:|ipc:/);
  for (const directive of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'pids_limit:', 'mem_limit:', 'memswap_limit:', 'logging: *logging', 'healthcheck:'])
    assert.equal(clockCompose.split(directive).length - 1, 2, `${directive}: expected on the clock and on the panel`);
  assert.doesNotMatch(clockCompose, /cap_add/, 'no capability added back');
  assert.equal([...clockCompose.matchAll(/^ {4}user: "1000:1000"/gm)].length, 2, 'not root');
  for (const m of ['128m', '256m']) assert.match(clockCompose, new RegExp(`mem_limit: ${m}[^\\n]*\\n {4}memswap_limit: ${m}[^\\n]*\\n`), 'swap limit equal to the memory limit (no swap)');
  assert.match(clockCompose, /^x-logging: &logging[^\n]*\n {2}driver: local$/m, 'logs rotated by the local driver');
  assert.match(clockCompose, /- "\$\{CLOCK_LISTEN:-0\.0\.0\.0\}:\$\{CLOCK_PORT:-8787\}:\$\{CLOCK_PORT:-8787\}"/, 'published on every interface unless CLOCK_LISTEN says otherwise: the server is on the home network, the page shows counts only');
  assert.match(clockCompose, /CLOCK_PUBLIC_URL: \$\{CLOCK_PUBLIC_URL:-\}/, 'optional: empty by default');
  assert.equal([...clockCompose.matchAll(/^ {6}- "/gm)].length, 2, 'one published port each');
  assert.match(clockCompose, /- "\$\{PANEL_LISTEN:-0\.0\.0\.0\}:\$\{PANEL_PORT:-8789\}:\$\{PANEL_PORT:-8789\}"/, 'for a reverse proxy of the home network: the panel refuses plain HTTP and anything without its password');
  assert.match(clockCompose, /PANEL_PASSWORD: \$\{PANEL_PASSWORD:-\}/, 'optional: without it the stack still starts');
  assert.match(clockCompose, /^ {4}image: \*image\n {4}entrypoint: \[node, \/app\/panel\/main\.mjs\]\n {4}depends_on: \[clock\]/m, "the panel runs from the clock's image, and starts after it: a panel that cannot start never keeps the clock stopped");
  assert.match(clockCompose, /volumes:\n {6}- data:\/data\s[^\n]*\n/, 'named volume for /data, not a host folder');
  assert.match(clockCompose, /^volumes:\n {2}data:\n {2}panel:\n/m);
  assert.deepEqual([...clockCompose.matchAll(/^ {4}volumes:\n((?: {6}- .*\n)+)/gm)].map((m) => m[1].trim().split(/\s+/).slice(0, 2).join(' ') + ` ${m[1].trim().split('\n').length}`), ['- data:/data 1', '- panel:/data 1'], 'a named volume each, neither reads the other: no host path');
  assert.match(clockCompose, /CLOCK_ORG: "\$\{CLOCK_ORG:\?/, 'the organization is required');
  assert.match(clockCompose, /test: \[CMD, node, \/app\/healthcheck\.mjs\]/);
  assert.equal(compose.includes('clock'), false, 'the runners\' compose does not mention the clock: the existing installation stays as it is');
});

test('builder compose: hardened, /dev/kvm as the only device, no host path, no way out but the proxy, no swap', () => {
  assert.doesNotMatch(builderCompose, /^version:/m);
  assert.doesNotMatch(builderCompose.replace(/#.*$/gm, ''), /privileged|network_mode|docker\.sock|env_file|pid:|ipc:|ports:|seccomp|apparmor|unconfined/);
  for (const directive of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'pids_limit:', 'mem_limit:', 'memswap_limit:', 'logging: *logging', 'restart: unless-stopped'])
    assert.equal(builderCompose.split(directive).length - 1, 2, `${directive}: expected on the builder and on the proxy`);
  assert.deepEqual([...builderCompose.matchAll(/^ {6}- ([A-Z_]+)\s/gm)].map((m) => m[1]), ['SETUID', 'SETGID', 'KILL'], 'the three capabilities of the entrypoint, nothing else');
  assert.match(builderCompose, /^ {4}devices:\n {6}- \/dev\/kvm\s[^\n]*\n {4}\w/m, 'one device');
  assert.match(builderCompose, /^ {4}volumes:\n {6}- overlay:\/overlay\s[^\n]*\n {4}\w/m, 'one named volume, no host path');
  assert.match(builderCompose, /mem_limit: \$\{BUILDER_MEMORY_MAX:-9g\}[^\n]*\n {4}memswap_limit: \$\{BUILDER_MEMORY_MAX:-9g\}/, 'swap limit equal to the memory limit: the memory of the machine never reaches the disk');
  assert.match(builderCompose, /^ {4}networks: \[builder\]$/m, 'the builder is on the internal network only');
  assert.match(builderCompose, /^ {2}builder:\n {4}internal: true[^\n]*\n {4}enable_ipv6: false[^\n]*\n {4}driver_opts:[^\n]*\n {6}com\.docker\.network\.bridge\.gateway_mode_ipv4: isolated$/m);
  assert.match(builderCompose, /PAT: "\$\{BUILDER_PAT:\?/, 'the token is required');
  for (const f of [compose, clockCompose, backupCompose]) assert.doesNotMatch(f, /BUILDER_|\/dev\/kvm/, 'the other stacks stay as they are');
});

test('builder: same runner version and job-started hook as the runner image, its own label alone, the machine closed', () => {
  const dockerfile = read('images/builder/Dockerfile');
  const upstream = (f) => read(f).match(/^FROM (ghcr\.io\/actions\/actions-runner:\S+)/m)[1];
  assert.equal(upstream('images/builder/Dockerfile'), upstream('images/runner/Dockerfile'), 'Renovate bumps both');
  assert.match(dockerfile, /^COPY --chmod=0755 runner\/entrypoint\.sh builder\/vm\.sh \/usr\/local\/bin\/$/m, "the runner's entrypoint, not a copy");
  assert.match(dockerfile, /runner\/job-started\.sh \/usr\/local\/bin\/$/m, "the runner's hook, not a copy");
  assert.match(entrypoint, /labels='\["docker-vm"\]'/, 'never self-hosted nor docker: a job lands here only by asking for it');
  const vm = read('images/builder/vm.sh');
  const job = read('images/builder/guest/vm-job.sh');
  assert.match(job, / ACTIONS_RUNNER_HOOK_JOB_STARTED=\/usr\/local\/bin\/job-started\.sh RUNNER_CI_HOOK=1 ALLOWED_ACTORS="\$\{actors#actors=\}" /, 'the hook and the allowed logins reach the runner');
  assert.match(job, /\[ "\$\{actors%%=\*\}" = actors \] \|\| \{ .*exit 1; \}/, 'allowed logins unread: no job');
  assert.doesNotMatch(job, /PRINT_LOG_TO_STDOUT/, "the runner's diagnostic log quotes the job");
  assert.match(entrypoint.match(/^as_vm\(\)[\s\S]*?; \}$/m)[0], / ALLOWED_ACTORS=/, 'the allowed logins reach vm.sh');
  assert.match(entrypoint, /^if \[ "\$\{RUNNER_LAUNCH:-\}" = vm \]; then watch_vm "\$pid" /m, 'every machine is watched');
  assert.match(vm, /while \[ ! -e "\$dir\/started" \] && [^\n]*sleep 0\.1; done\nrm -f "\$disk" /, 'the files go only once QEMU has opened them');
  assert.match(vm, /<\/dev\/null >"\$dir\/console" & machine=\$!/, "the console goes through the filter, never straight to Docker's log");
  assert.match(vm, /-cpu host,vmx=off,svm=off /, 'no nested virtualization');
  assert.match(vm, /-sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny /);
  assert.match(vm, /encrypt\.format=luks/, "a job's writes are encrypted");
  assert.match(vm, /rm -f "\$disk" "\$dir\/key" "\$dir\/jit"/, 'no name and no key left once the machine runs');
  assert.doesNotMatch(vm, /hostfwd|guestfwd|-virtfs|-fsdev|smb=/, 'no door from or to the machine');
});

test('clock image: Node only, no npm dependency, pinned base, non-root user, files copied by pattern', () => {
  const dockerfile = read('images/clock/Dockerfile');
  assert.match(dockerfile, /^FROM node:26[\w.-]*@sha256:[0-9a-f]{64}$/m, 'Node 26, pinned');
  assert.match(dockerfile, /^USER node$/m);
  assert.doesNotMatch(dockerfile.replace(/^#.*$/gm, ''), /\bnpm\b|\bapk\b|\bcurl\b|package(-lock)?\.json/, 'nothing installed');
  const dir = fs.readdirSync(new URL('images/clock/', root));
  assert.ok(!dir.includes('package.json') && !dir.includes('node_modules'));
  const modules = dir.filter((f) => f.endsWith('.mjs'));
  assert.ok(modules.includes('main.mjs') && modules.includes('healthcheck.mjs'));
  assert.match(dockerfile, /^COPY panel\/ \/app\/panel\/$/m, 'the panel beside it');
  const panel = fs.readdirSync(new URL('images/clock/panel/', root));
  for (const f of panel.filter((x) => x.endsWith('.mjs')))
    for (const [, spec] of read(`images/clock/panel/${f}`).matchAll(/^import .*? from '([^']+)'/gm))
      assert.ok(spec.startsWith('node:') || (spec.startsWith('./') ? panel.includes(spec.slice(2)) : spec.startsWith('../') && modules.includes(spec.slice(3))), `panel/${f}: imports ${spec}`);
  for (const f of modules) {
    for (const [, spec] of read(`images/clock/${f}`).matchAll(/^import .*? from '([^']+)'/gm))
      assert.ok(spec.startsWith('node:') || spec.startsWith('./'), `${f}: imports ${spec}, which is not a Node built-in or a module of the image`);
  }
});

test('backup compose: hardened, any user id, read-only, bounded, data volume and dump mount, secrets only from the environment', () => {
  assert.doesNotMatch(backupCompose, /^version:/m);
  assert.doesNotMatch(backupCompose, /privileged|network_mode|docker\.sock|env_file|pid:|ipc:/);
  for (const directive of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'pids_limit:', 'mem_limit:', 'memswap_limit:', 'logging: *logging', 'restart: unless-stopped'])
    assert.equal(backupCompose.split(directive).length - 1, 1, `${directive}: expected once, on the backup`);
  assert.doesNotMatch(backupCompose, /cap_add/, 'no capability added back');
  assert.match(backupCompose, /^ {4}user: "\$\{BACKUP_UID:-1000\}:\$\{BACKUP_GID:-1000\}"/m, 'not root; any id for a host folder');
  assert.match(backupCompose, /mem_limit: 1g[^\n]*\n {4}memswap_limit: 1g[^\n]*\n/, 'swap limit equal to the memory limit (no swap)');
  assert.match(backupCompose, /^ {4}tmpfs:\n {6}- \/tmp\b/m);
  assert.match(backupCompose, /^x-logging: &logging[^\n]*\n {2}driver: local$/m, 'logs rotated by the local driver');
  assert.match(backupCompose, /- "\$\{BACKUP_LISTEN:-0\.0\.0\.0\}:\$\{BACKUP_PORT:-8788\}:\$\{BACKUP_PORT:-8788\}"/, 'published on every interface unless BACKUP_LISTEN says otherwise (home network, counts and short hashes only)');
  assert.equal([...backupCompose.matchAll(/^ {6}- "/gm)].length, 1, 'one published port');
  assert.match(backupCompose, /volumes:\n {6}- data:\/data\s[^\n]*\n {6}- \$\{BACKUP_DUMP_DIR:-dump\}:\/dump\s/, 'the key and state in a private named volume, the dump apart');
  assert.match(backupCompose, /^volumes:\n {2}data:\n {2}dump:\n/m);
  assert.match(backupCompose, /BACKUP_ORG: "\$\{BACKUP_ORG:\?/, 'the organization is required');
  assert.doesNotMatch(backupCompose, /^ +\w+: \$\{[^}"]*: [^}]*\}/m, 'an unquoted value with ": " in its message is not YAML (docker compose config refuses it)');
  assert.match(backupCompose, /test: \[CMD, node, \/app\/backup\/probe\.mjs\]/);
  assert.match(backupCompose, /RESTIC_PASSWORD: \$\{RESTIC_PASSWORD:-\}/, 'secret: empty default, set in Dockhand');
  assert.match(backupCompose, /secrets: set them as Dockhand secrets|set them as Dockhand secrets/, 'the comments say where the secrets go');
  assert.doesNotMatch(backupEnv + backupCompose, /RESTIC_PASSWORD=\S|BACKUP_HC_PING_KEY=\S|AWS_SECRET_ACCESS_KEY=\S/, 'no secret value in a file of the repository');
  assert.equal(backupCompose.includes('mem_limit: 1g'), true);
  assert.doesNotMatch(backupCompose, /^(?!\s*#).*\b(cpus|cpu_quota|cpu_period)\s*:/im, 'no CPU cap: on a kernel without CFS bandwidth control (Synology NAS), Docker 24 refuses a container with cpus (NanoCPUs) and drops cpu_quota or cpu_period');
  assert.match(backupCompose, /^ {4}cpu_shares: 512\b/m, 'a relative CPU weight instead, accepted (or dropped with a warning) by every kernel');
  for (const f of [compose, clockCompose]) assert.equal(f.includes('backup'), false, 'the other composes do not mention the backup: existing installations stay as they are');
});

test('backup image: pinned base (the clock\'s), no npm dependency, restic checked against SHA256SUMS, github-backup by hash, non-root user, clock modules reused', () => {
  const dockerfile = read('images/backup/Dockerfile');
  const clockBase = read('images/clock/Dockerfile').match(/^FROM (\S+)$/m)[1];
  assert.equal(dockerfile.match(/^FROM (\S+)$/m)[1], clockBase, 'same base image and digest as the clock: Renovate bumps both');
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /# renovate: datasource=github-releases depName=restic\/restic\nARG RESTIC_VERSION=\d+\.\d+\.\d+\n/, 'restic version in an ARG Renovate bumps (the pattern of the other Dockerfiles)');
  assert.match(dockerfile, /sha256sum -c restic\.sha256/, 'the release binary is verified against the release SHA256SUMS');
  assert.match(dockerfile, /--require-hashes --only-binary :all: -r \/tmp\/requirements\.txt/);
  const requirements = read('images/backup/requirements.txt');
  // Printable characters only in comments: pip also ends a line at \r or \f, which would hide a second requirement.
  assert.match(requirements, /^(?:#[ -~]*\n)*github-backup==\d+\.\d+\.\d+(?: \\\n {4}--hash=sha256:[0-9a-f]{64})+(?:\n {4}#[ -~]*)*\n?$/, 'comments, then one pinned package with its hashes, and nothing else but comments');
  assert.equal([...requirements.matchAll(/^[A-Za-z]/gm)].length, 1, 'github-backup has no runtime dependency to pin');
  assert.equal(read('images/backup/requirements.in').match(/^github-backup==(\S+)$/m)?.[1], requirements.match(/^github-backup==(\S+)/m)[1], 'the source file and the compiled file name the same version');
  assert.doesNotMatch(dockerfile.replace(/^#.*$/gm, ''), /\bnpm\b|package(-lock)?\.json|\bcurl\b/);
  assert.match(dockerfile, /^COPY clock\/github\.mjs clock\/redact\.mjs clock\/healthchecks\.mjs clock\/app\.mjs clock\/server\.mjs \/app\/clock\/$/m, 'the clock\'s modules, not copies');
  assert.match(dockerfile, /^COPY backup\/\*\.mjs \/app\/backup\/$/m);
  const dir = fs.readdirSync(new URL('images/backup/', root));
  assert.ok(!dir.includes('package.json') && !dir.includes('node_modules'));
  const have = new Set(fs.readdirSync(new URL('images/clock/', root)));
  for (const f of dir.filter((x) => x.endsWith('.mjs'))) {
    for (const [, spec] of read(`images/backup/${f}`).matchAll(/^import .*? from '([^']+)'/gm)) {
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('./') ? dir.includes(spec.slice(2)) : spec.startsWith('../clock/') && have.has(spec.slice(9)), `${f}: imports ${spec}, which is neither a Node built-in nor a module of the image`);
      if (spec.startsWith('../clock/')) assert.ok(dockerfile.includes(`clock/${spec.slice(9)}`), `${f}: ${spec} is not copied by the Dockerfile`);
    }
  }
  for (const m of dockerfile.match(/^COPY clock\/(.+) \/app\/clock\/$/m)[1].split(' ')) {
    for (const [, spec] of read(`images/clock/${m.replace('clock/', '')}`).matchAll(/^import .*? from '([^']+)'/gm))
      assert.ok(spec.startsWith('node:') || dockerfile.includes(`clock/${spec.slice(2)}`), `${m} imports ${spec}, which the image does not carry`);
  }
});

test('ci: the clock, backup and builder images are built, tested, scanned, exported, pushed and attested like the others, with no new capability', () => {
  const ci = read('.github/workflows/ci.yml');
  const jobs = Object.fromEntries(jobsOf(ci));
  assert.match(jobs.images, /context: images\/clock\n {10}load: true\n {10}tags: runner-ci-clock:test/, 'built');
  assert.match(jobs.images, /tests\/clock-image-test\.sh runner-ci-clock:test/, 'started and tested');
  assert.match(jobs.images, /tools\/trivy\.sh runner-ci-runner:test runner-ci-egress:test runner-ci-clock:test/, 'scanned');
  assert.match(jobs.images, /type=oci,dest=\$\{\{ runner\.temp \}\}\/release\/runner-ci-clock\.tar/, 'exported');
  assert.match(jobs.images, /same "\$DIR\/runner-ci-clock\.tar" runner-ci-clock:test "\$DIGEST_CLOCK"/, 'the export is the tested image');
  assert.match(jobs.images, /render-version\.mjs "\$OUT" "\$DIGEST_RUNNER" "\$DIGEST_EGRESS" "\$DIGEST_CLOCK"/, 'pinned in the release files');
  assert.match(jobs.publish, /push release\/runner-ci-clock\.tar ghcr\.io\/bowler-hats\/runner-ci-clock "\$DIGEST_CLOCK"/, 'pushed');
  assert.match(jobs.publish, /subject-name: ghcr\.io\/bowler-hats\/runner-ci-clock\n {10}subject-digest: \$\{\{ needs\.images\.outputs\.digest-clock \}\}/, 'attested');
  assert.match(jobs['deploy-files'], /--pattern clock-docker-compose\.yml --pattern clock-env\.example/, 'clock files of the release read');
  assert.match(jobs.deploy, /path: "clock\/docker-compose\.yml"[^\n]*\n[^\n]*path: "clock\/\.env\.example"/, 'clock files written to the deploy branch');
  assert.doesNotMatch(jobs.deploy, /path: "(?:[^"]*\/)?\.env"/, 'no file named .env on the deploy branch (refused by the private-push rules, reads as a leaked secret)');
  assert.match(jobs.images, /context: images\n {10}file: images\/backup\/Dockerfile\n {10}load: true\n {10}tags: runner-ci-backup:test/, 'built (context images/, the clock\'s modules are reused)');
  assert.match(jobs.images, /tests\/backup-image-test\.sh runner-ci-backup:test/, 'started and tested');
  assert.match(jobs.images, /tools\/trivy\.sh runner-ci-runner:test runner-ci-egress:test runner-ci-clock:test runner-ci-backup:test/, 'scanned');
  assert.match(jobs.images, /file: images\/backup\/Dockerfile\n {10}outputs: type=oci,dest=\$\{\{ runner\.temp \}\}\/release\/runner-ci-backup\.tar/, 'exported');
  assert.match(jobs.images, /same "\$DIR\/runner-ci-backup\.tar" runner-ci-backup:test "\$DIGEST_BACKUP"/, 'the export is the tested image');
  assert.match(jobs.images, /render-version\.mjs "\$OUT" "\$DIGEST_RUNNER" "\$DIGEST_EGRESS" "\$DIGEST_CLOCK" "\$DIGEST_BACKUP"/, 'pinned in the release files');
  assert.match(jobs.publish, /push release\/runner-ci-backup\.tar ghcr\.io\/bowler-hats\/runner-ci-backup "\$DIGEST_BACKUP"/, 'pushed');
  assert.match(jobs.publish, /subject-name: ghcr\.io\/bowler-hats\/runner-ci-backup\n {10}subject-digest: \$\{\{ needs\.images\.outputs\.digest-backup \}\}/, 'attested');
  assert.match(jobs['deploy-files'], /--pattern backup-docker-compose\.yml --pattern backup-env\.example/, 'backup files of the release read');
  assert.match(jobs.deploy, /path: "backup\/docker-compose\.yml"[^\n]*\n[^\n]*path: "backup\/\.env\.example"/, 'backup files written to the deploy branch');
  assert.match(jobs.images, /file: images\/builder\/Dockerfile\n(?: {10}.*\n)*? {10}load: true\n {10}tags: runner-ci-builder:test/, 'built');
  assert.match(jobs.images, /tests\/builder-test\.sh/, 'tested');
  assert.match(jobs.images, /tools\/vm-image\.sh runner-ci-builder:test runner-ci-builder-vm:test/, 'the disk of the machine is read');
  assert.match(jobs.images, /tools\/trivy\.sh [^\n]*runner-ci-builder:test runner-ci-builder-vm:test/, 'and scanned with the image');
  assert.match(jobs.images, /same "\$DIR\/runner-ci-builder\.tar" runner-ci-builder:test "\$DIGEST_BUILDER"/, 'the export is the tested image');
  assert.match(jobs.images, /render-version\.mjs "\$OUT" [^\n]*"\$DIGEST_BACKUP" "\$DIGEST_BUILDER"/, 'pinned in the release files');
  assert.match(jobs.publish, /push release\/runner-ci-builder\.tar ghcr\.io\/bowler-hats\/runner-ci-builder "\$DIGEST_BUILDER"/, 'pushed');
  assert.match(jobs.publish, /subject-name: ghcr\.io\/bowler-hats\/runner-ci-builder\n {10}subject-digest: \$\{\{ needs\.images\.outputs\.digest-builder \}\}/, 'attested');
  assert.match(jobs['deploy-files'], /--pattern builder-docker-compose\.yml --pattern builder-env\.example/, 'builder files of the release read');
  assert.match(jobs.deploy, /path: "builder\/docker-compose\.yml"[^\n]*\n[^\n]*path: "builder\/\.env\.example"/, 'builder files written to the deploy branch');
  // Nothing that makes the workflow riskier: same triggers, same rights as before the clock.
  assert.deepEqual([...ci.split('\npermissions:')[0].matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]), ['pull_request', 'push', 'schedule', 'workflow_dispatch']);
  assert.deepEqual(Object.fromEntries(Object.entries(jobs).map(([n, j]) => [n, capabilities(j)])),
    { checks: [], 'fonts-reference': [], images: [], publish: ['packages', 'id-token', 'attestations'], release: ['contents'], 'deploy-files': [], deploy: ['contents', 'checks'],
      'site-build': [], site: ['pages', 'id-token', 'environment'], common: [], version: [], 'before-after': [], check: [], 'weekly-images': [], 'weekly-scan': ['security-events'] });
  assert.doesNotMatch(jobs['weekly-scan'], /^\s+run:|actions\/checkout/m, 'the job that writes to the Security tab runs no file of the repository');
});

test('workflows: images to publish built without the shared build cache, deploy branch files downloaded by artifact id', () => {
  const jobs = Object.fromEntries(jobsOf(read('.github/workflows/ci.yml')));
  const from = [...jobs.images.matchAll(/cache-from: (.*)/g)].map((m) => m[1]);
  assert.equal(from.length, 8, 'four images, built then exported');
  for (const c of from) assert.match(c, /^\$\{\{ steps\.v\.outputs\.publish != 'yes' && 'type=gha,scope=\w+' \|\| '' \}\}$/, c);
  for (const [n, j] of Object.entries(jobs)) if (n !== 'images') assert.doesNotMatch(j, /cache-from|actions\/cache/, `${n}: no build cache`);
  assert.match(jobs['deploy-files'], /artifact: \$\{\{ steps\.files\.outputs\.artifact-id \}\}/);
  assert.match(jobs['deploy-files'], /- id: files\n {8}uses: actions\/upload-artifact@/);
  assert.match(jobs.deploy, /artifact-ids: \$\{\{ needs\.deploy-files\.outputs\.artifact \|\| 'none' \}\}/);
  assert.match(jobs.publish, /^ {4}needs: \[checks, images, common\]/m, 'published once every check is done');
  assert.doesNotMatch(jobs.deploy, /^ {10}name: /m, 'never by name');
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
  assert.match(ci.check, /^ {4}needs: \[checks, fonts-reference, images, common, version\]$/m, 'check needs every job of the pull request CI that can hold a merge (before-after only informs)');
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
  assert.match(ci['before-after'], /^ {4}uses: bowler-hats\/\.github\/\.github\/workflows\/before-after\.yml@[0-9a-f]{40} # v\d+\.\d+\.\d+$/m,
    'before-after calls the organization\'s workflow at a pinned commit with its version tag');
  assert.match(ci['before-after'], /^ {4}permissions:\n {6}contents: read\n(?! {6})/m, 'before-after is read-only');
  assert.doesNotMatch(ci['before-after'], /^ {4}secrets:/m, 'no secret beside the code of the pull request');
  assert.doesNotMatch(read('.github/workflows/ci.yml').split('\njobs:\n')[0], /paths(-ignore)?:/, 'no path filter on the workflow');
});

test('renovate: never merges an update by itself, over the shared preset', () => {
  const r = JSON.parse(read('renovate.json'));
  assert.deepEqual(r.extends, ['github>bowler-hats/.github:renovate-config'], 'extends the shared preset, and no other that could loosen it');
  // The preset holds the setting of security updates (never merged by themselves): one value, one place.
  assert.ok(!('vulnerabilityAlerts' in r), 'security updates follow the shared preset');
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
  const c = `sha256:${'c'.repeat(64)}`;
  const { text, n } = render(compose, v, { runner: a, egress: b });
  assert.equal(n, 2, 'the runners\' compose needs no clock digest');
  const clock = render(clockCompose, v, { runner: a, egress: b, clock: c });
  assert.equal(clock.n, 1);
  assert.ok(clock.text.includes(`${IMAGES.clock}:${v}@${c}`));
  assert.equal(render(clockEnv, v, { clock: c }).n, 1);
  const backup = render(backupCompose, v, { backup: c });
  assert.equal(backup.n, 1);
  assert.ok(backup.text.includes(`${IMAGES.backup}:${v}@${c}`));
  assert.equal(render(backupEnv, v, { backup: c }).n, 1);
  assert.throws(() => render(backupCompose, v, { clock: c }), /backup digest/, 'the backup needs its own digest');
  assert.throws(() => render(clockCompose, v, { runner: a, egress: b }), /clock digest/, 'a digest is needed for each image the file names');
  assert.throws(() => render(clockCompose, v, { clock: 'sha256:short' }), /clock digest/);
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
