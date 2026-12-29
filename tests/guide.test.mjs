// Generated blocks of GUIDE.md (tools/guide.mjs): up to date with the stack files, and the check catches a stale block or
// an undescribed variable. The web page (tools/site.mjs) is checked where its dependency is installed (CI, job checks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SOURCES, problems, renderGuide, imageRows, egress } from '../tools/guide.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
const files = Object.fromEntries(SOURCES.map((f) => [f, read(f)]));
const guide = read('GUIDE.md');

test('guide: generated blocks up to date, every variable described', () => {
  assert.deepEqual(problems(guide, files), []);
});

// First variable of the compose with a default, whatever the current values.
const [withDefault, name, value] = files['docker-compose.yml'].match(/\$\{([A-Z_][A-Z0-9_]*):-([^}]+)\}/);

test('guide: a changed default makes the check fail until the guide is regenerated', () => {
  const changed = { ...files, 'docker-compose.yml': files['docker-compose.yml'].replace(withDefault, `\${${name}:-${value}x}`) };
  assert.match(problems(guide, changed).join('\n'), /stale generated block\(s\): .*variables/);
  assert.deepEqual(problems(renderGuide(guide, changed), changed), []);
});

test('guide: a new variable needs its description', () => {
  const changed = { ...files, 'docker-compose.yml': files['docker-compose.yml'] + '\nx-guide-test: ${GUIDE_TEST_VAR:-1}\n' };
  assert.match(problems(renderGuide(guide, changed), changed).join('\n'), /variable GUIDE_TEST_VAR: description missing/);
});

test('guide: image contents follow the Dockerfiles (packages, Playwright, Rust)', () => {
  const rows = imageRows(files['images/runner/Dockerfile']).map((r) => r.join(' '));
  assert.ok(rows.every((r) => !/renovate/.test(r)), 'no Renovate marker as a label');
  assert.ok(rows.some((r) => r.includes('`chromium`')), 'Chromium listed');
  assert.ok(rows.every((r) => !r.includes('google-chrome')), 'no Google Chrome');
  assert.ok(rows.some((r) => /playwright@\d/.test(r)), 'Playwright version listed');
  assert.ok(rows.some((r) => /toolchains `\d+\.\d+\.\d+`/.test(r)), 'Rust toolchain listed');
  const egress = imageRows(files['images/egress/Dockerfile']).map((r) => r.join(' '));
  assert.ok(egress.some((r) => r.includes('`ubuntu/squid:')), 'squid base listed');
});

test('guide: apt packages are listed whatever the order of the options', () => {
  const rows = imageRows('FROM a:1\n# Tools: x\nRUN apt-get update && apt-get -q install --no-install-recommends -y git jq && rm -rf y\n');
  assert.deepEqual(rows.map((r) => r.join(' ')), ['Base image `a:1`', 'Tools `git`, `jq`']);
});

test('guide: an install the guide cannot list fails the check', () => {
  for (const cmd of ['pipx install ruff', 'curl -fsSL https://x/y.tgz | tar -xz -C /opt', 'npm install -g z', 'wget -q https://x/z',
    'DEBIAN_FRONTEND=noninteractive apt-get satisfy z', 'curl -fsSLo /tmp/z.tgz https://x/z.tgz && tar -xzf /tmp/z.tgz',
    'uv tool install z', 'curl -fsSL https://x/i.sh | sudo bash', 'sudo dpkg -i /tmp/z.deb', 'rustup component add clippy',
    'rustup toolchain install nightly --profile minimal --target wasm32v1-none', 'echo $(curl -fsSL https://x/i.sh)', 'ls `curl x`',
    'true & curl -fsSL https://x/i.sh', 'curl -fsSL https://x/z -o /etc/apt/keyrings/z.asc']) {
    assert.throws(() => imageRows(`FROM a:1\nRUN ${cmd}\n`), /cannot list/, cmd);
    const changed = { ...files, 'images/runner/Dockerfile': files['images/runner/Dockerfile'] + `\nRUN ${cmd}\n` };
    assert.match(problems(guide, changed).join('\n'), /cannot list/, cmd);
  }
});

test('guide: assignments, sudo and apt spelled differently do not hide an install', () => {
  for (const run of ['DEBIAN_FRONTEND=noninteractive apt-get install -y git', 'sudo apt install -y git', 'apt-get -y install git']) {
    assert.deepEqual(imageRows(`FROM a:1\nRUN ${run}\n`).map((r) => r.join(' ')), ['Base image `a:1`', 'Installed `git`'], run);
  }
  assert.throws(() => imageRows('FROM a:1\nADD https://x/z.tgz /opt/\n'), /cannot list/, 'ADD');
  assert.throws(() => imageRows('FROM a:1\nRUN --mount=type=bind,from=evil/img:1,target=/m cp -a /m/bin /usr/local/bin\n'), /cannot list/, 'mount from an image');
  assert.doesNotThrow(() => imageRows('FROM a:1 AS up\nFROM b:1\nRUN --mount=type=bind,from=up,target=/m ls /m 2>&1\n'), 'mount from a stage');
});

test('guide: a multi-stage Dockerfile shows its final stage, and what it copies from the others', () => {
  const staged = imageRows('FROM a/b:1@sha256:' + '0'.repeat(64) + ' AS up\nFROM up AS pruned\nRUN apt-get install -y nope\n' +
    'FROM c/d:2\nCOPY --from=pruned /home/r /opt/r\nCOPY --from=0 /k /k\nCOPY e.sh /e.sh\n').map((r) => r.join(' '));
  assert.deepEqual(staged, ['Base image `c/d:2`', 'Copied from `a/b:1` `/home/r` to `/opt/r`', 'Copied from `a/b:1` `/k` to `/k`',
    'Copied file `e.sh` to `/e.sh`']);
});

test('guide: the egress block follows the http_access rules, not only the acl lines', () => {
  const squid = files['images/egress/squid.conf'];
  assert.ok(egress(squid).refused.length > 0);
  for (const rule of ['http_access deny private_addresses', 'http_access deny home_addresses', 'http_access deny !web_ports', 'http_access deny to_localhost']) {
    const changed = { ...files, 'images/egress/squid.conf': squid.replace(rule, '# ' + rule) };
    assert.notEqual(changed['images/egress/squid.conf'], squid, rule);
    assert.match(problems(guide, changed).join('\n'), /squid\.conf: .* missing/, rule);
  }
  const late = squid.replace('http_access deny private_addresses\n', '') + 'http_access deny private_addresses\n';
  assert.throws(() => egress(late), /last allow/, 'a deny after "allow all" protects nothing');
  assert.throws(() => egress(squid.replace('http_access allow all', 'http_access deny dstdomain_x\nhttp_access allow all')),
    /cannot describe/, 'a rule the block does not state');
  for (const extra of ['include /etc/squid/conf.d/*.conf', 'cache_peer 10.0.0.1 parent 3128 0', 'never_direct allow all', 'acl x dst -n 10.0.0.0/8']) {
    assert.throws(() => egress(`${extra}\n${squid}`), /cannot describe/, extra);
  }
  assert.throws(() => egress(squid.replace('http_access allow all', 'http_access allow localnet\nhttp_access allow all')),
    /last allow/, 'a second allow');
});

test('guide: blocks only rewrite their own content', () => {
  const out = renderGuide(guide, files);
  const strip = (s) => s.replace(/<!-- BEGIN GENERATED: ([a-z-]+) -->[\s\S]*?<!-- END GENERATED: \1 -->/g, '');
  assert.equal(strip(out), strip(guide));
});
