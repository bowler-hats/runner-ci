// Choice of the DNS servers in the builder's machine (images/builder/guest/vm-dns.sh): a server that refuses every name is
// left out, as Quad9 does from France. GitHub's runners are not there, so tests/builder-test.sh cannot see such a refusal:
// it is played here, with a stand-in curl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = new URL('../images/builder/guest/vm-dns.sh', import.meta.url).pathname;
const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const service = fs.readFileSync(new URL('../images/builder/guest/etc/systemd/system/vm-dns.service', import.meta.url), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-names-'));
// The answer's header: id, flags (their last four bits are the code), counts. "silent": curl fails without a byte.
fs.writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env bash
for a in "$@"; do case "$a" in
  https://good*) printf '\\0\\0\\201\\200\\0\\1\\0\\1\\0\\0\\0\\0'; exit 0 ;;
  https://refuses*) printf '\\0\\0\\201\\205\\0\\1\\0\\0\\0\\0\\0\\0'; exit 0 ;;
  https://fails*) printf '\\0\\0\\201\\202\\0\\1\\0\\0\\0\\0\\0\\0'; exit 0 ;;
  https://silent*) exit 28 ;;
esac; done
exit 2
`, { mode: 0o755 });
const choose = (...servers) => {
  const out = path.join(dir, 'env'), consoleFile = path.join(dir, 'console'), given = path.join(dir, 'given');
  fs.writeFileSync(given, servers.join(','));
  fs.writeFileSync(consoleFile, '');
  const r = spawnSync('bash', [script], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, GIVEN: given, OUT: out, CONSOLE: consoleFile } });
  assert.equal(r.status, 0, r.stderr);
  return { kept: fs.readFileSync(out, 'utf8').trim(), said: fs.readFileSync(consoleFile, 'utf8').trim() };
};

test('servers that answer are all kept, and nothing is said', () => {
  assert.deepEqual(choose('https://good1/q', 'https://good2/q'), { kept: 'SERVERS=--upstream=https://good1/q --upstream=https://good2/q', said: '' });
});

test('a server that refuses, fails or stays silent is left out and named', () => {
  for (const bad of ['https://refuses/q', 'https://fails/q', 'https://silent/q']) {
    assert.deepEqual(choose(bad, 'https://good/q'), { kept: 'SERVERS=--upstream=https://good/q', said: `builder: name servers that do not answer: ${bad}` });
  }
});

test('none answers (no network yet): all are kept, and the setting to check is named', () => {
  const { kept, said } = choose('https://silent/q', 'https://refuses/q');
  assert.equal(kept, 'SERVERS=--upstream=https://silent/q --upstream=https://refuses/q');
  assert.match(said, /do not answer: https:\/\/silent\/q https:\/\/refuses\/q\n/);
  assert.match(said, /check BUILDER_NAME_SERVERS$/);
});

test('the service starts dnsproxy with the servers chosen', () => {
  assert.match(service, /^ExecStartPre=\+\/usr\/local\/bin\/vm-dns\.sh$/m);
  assert.match(service, /^EnvironmentFile=-\/run\/vm-dns\.env$/m);
  assert.match(service, /^ExecStart=.*--upstream-mode=parallel \$SERVERS$/m);
});

const check = read('images/runner/entrypoint.sh').match(/^check_name_servers\(\) \{[\s\S]*?^\}$/m)[0];
const checked = (list) => {
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${check}\ncheck_name_servers "$1"`, '_', list], { encoding: 'utf8' });
  return r.status === 0 ? 'accepted' : r.stderr.trim();
};

test('BUILDER_NAME_SERVERS: the recommended value is accepted, two servers without Quad9, which refuses France', () => {
  const [, value] = read('builder/docker-compose.yml').match(/\$\{BUILDER_NAME_SERVERS:-([^}]*)\}/);
  assert.equal(checked(value), 'accepted');
  assert.equal(value.split(',').length, 2);
  assert.doesNotMatch(value, /9\.9\.9\.9|quad9/);
});

test('BUILDER_NAME_SERVERS: a private address is refused and explained, a malformed one too', () => {
  for (const ip of ['10.0.0.1', '192.168.1.53', '172.16.0.1', '172.31.255.1', '127.0.0.1', '169.254.1.1', '100.64.0.1', '198.18.77.2', '0.0.0.0', '224.0.0.1', '192.0.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1'])
    assert.match(checked(`https://1.1.1.1/dns-query,https://${ip}/dns-query`), /private address refused: the virtual machine never reaches the local network/, ip);
  for (const bad of ['1.1.1.1', 'https://010.0.0.1/dns-query', 'https://012.0.0.1/dns-query', 'https://172.037.0.1/dns-query', 'https://dns.example/dns-query', 'http://1.1.1.1/dns-query', 'https://1.1.1.1/a b', 'https://1.1.1.1/dns-query, https://8.8.8.8/dns-query', 'https://1.1.1.1:53/dns-query'])
    assert.match(checked(bad), /expected, as https:\/\/1\.1\.1\.1\/dns-query/, bad);
  assert.match(checked('https://300.1.1.1/dns-query'), /not an IPv4 address/);
  assert.match(checked(''), /1 to 4 DNS servers expected, 0 given/);
  assert.match(checked(Array(5).fill('https://1.1.1.1/q').join(',')), /5 given/);
  assert.match(checked('https://1.1.1.1/q\nhttps://10.0.0.1/q'), /one line expected/);
  for (const ip of ['172.15.0.1', '172.32.0.1', '100.128.0.1', '198.20.0.1', '192.169.0.1']) assert.equal(checked(`https://${ip}/q`), 'accepted', ip);
});
