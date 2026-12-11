// The backup image test's search for a leaked key or token (tests/backup-image-test.sh, `leak`) must stay quiet on the backup's own
// sources and still find a real key or token. Same pattern as the clock's (tests/clock-image-script.test.mjs). The Docker part runs in CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const leak = /^leak='(.+)'$/m.exec(fs.readFileSync(new URL('./backup-image-test.sh', import.meta.url), 'utf8'))?.[1];
const clockLeak = /^leak='(.+)'$/m.exec(fs.readFileSync(new URL('./clock-image-test.sh', import.meta.url), 'utf8'))?.[1];
const grep = (pattern, dir) => spawnSync('grep', ['-rlE', '-e', pattern, dir], { encoding: 'utf8' });

test('backup image test: the leak search finds nothing in the sources of the image (its own and the clock modules it carries)', () => {
  assert.ok(leak);
  assert.equal(leak, clockLeak, 'same patterns as the clock\'s test');
  for (const dir of ['../images/backup', '../images/clock']) {
    const found = grep(leak, fileURLToPath(new URL(dir, import.meta.url)));
    assert.equal(found.status, 1, `${dir}: grep found ${found.stdout}`);
  }
});

test('backup image test: the leak search still finds a real private key, token and fine-grained token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-leak-'));
  const cases = {
    key: '-----BEGIN RSA PRIVATE ' + 'KEY-----\nMIIEowIBAAKCAQEA\n',
    ghs: 'const t = "ghs_' + 'a1B2'.repeat(9) + '";\n',
    pat: 'github_pat_' + '11AAAA0'.repeat(6) + '_x\n',
  };
  for (const [name, text] of Object.entries(cases)) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'f.mjs'), text);
    assert.match(grep(leak, path.join(dir, name)).stdout, /f\.mjs/, name);
  }
});
