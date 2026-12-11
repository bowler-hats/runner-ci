// The image test's search for a leaked key or token (tests/clock-image-test.sh, `leak`) must stay quiet on the clock's own
// sources, which carry the patterns that mask such secrets, and still find a real key or token. The Docker part runs in CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fs.readFileSync(new URL('./clock-image-test.sh', import.meta.url), 'utf8');
const leak = /^leak='(.+)'$/m.exec(script)?.[1];
const grep = (pattern, dir) => spawnSync('grep', ['-rlE', '-e', pattern, dir], { encoding: 'utf8' });
const sources = fileURLToPath(new URL('../images/clock', import.meta.url));

test('image test: the search for a leaked key or token finds nothing in the sources of the image', () => {
  assert.ok(leak, 'the script defines `leak`');
  const found = grep(leak, sources);
  assert.equal(found.stdout, '', `leak pattern matched: ${found.stdout}`);
  assert.equal(found.status, 1, 'grep: no match');
  // The bare words, as the search used to look for them, matched the masking patterns of redact.mjs: that was the bug.
  assert.match(grep('github_pat_', sources).stdout, /redact\.mjs/);
  // The line of the script, as it runs in the container (sh -c), answers "none" on a copy of the sources.
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-copy-'));
  fs.cpSync(sources, copy, { recursive: true });
  const run = spawnSync('sh', ['-c', `! grep -rlE -e '${leak}' ${copy} && echo none`], { encoding: 'utf8' });
  assert.equal(run.stdout.trim(), 'none');
});

test('image test: the search still finds a real private key, GitHub token and fine-grained token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-leak-'));
  const cases = {
    key: '-----BEGIN RSA PRIVATE ' + 'KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n',
    pkcs8: '-----BEGIN PRIVATE ' + 'KEY-----\nMIIEvQIBADANBgkq\n',
    ghs: 'const t = "ghs_' + 'a1B2'.repeat(9) + '";\n',
    ghp: 'ghp_' + 'Z9'.repeat(15) + '\n',
    pat: 'github_pat_' + '11AAAA0'.repeat(6) + '_x\n',
  };
  for (const [name, text] of Object.entries(cases)) {
    const sub = path.join(dir, name);
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, 'f.mjs'), text);
    assert.match(grep(leak, sub).stdout, /f\.mjs/, name);
  }
});
