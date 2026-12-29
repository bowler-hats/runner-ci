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
  const out = path.join(dir, 'env'), consoleFile = path.join(dir, 'console');
  fs.writeFileSync(consoleFile, '');
  const r = spawnSync('bash', [script, ...servers], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, OUT: out, CONSOLE: consoleFile } });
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

test('none answers (no network yet): all are kept', () => {
  assert.equal(choose('https://silent/q', 'https://refuses/q').kept, 'SERVERS=--upstream=https://silent/q --upstream=https://refuses/q');
});

test('the service starts dnsproxy with the servers chosen, two of them offered', () => {
  const [, offered] = service.match(/^ExecStartPre=\+\/usr\/local\/bin\/vm-dns\.sh (.*)$/m);
  assert.equal(offered.split(' ').length, 2);
  assert.doesNotMatch(offered, /9\.9\.9\.9|quad9/, 'refuses France');
  assert.match(service, /^EnvironmentFile=-\/run\/vm-dns\.env$/m);
  assert.match(service, /^ExecStart=.*--upstream-mode=parallel \$SERVERS$/m);
});
