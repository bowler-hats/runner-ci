// Generated blocks of GUIDE.md (tools/guide.mjs): up to date with the stack files, and the check catches a stale block or
// an undescribed variable. The web page (tools/site.mjs) is checked where its dependency is installed (CI, job checks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SOURCES, problems, renderGuide, imageRows } from '../tools/guide.mjs';

const root = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
const files = Object.fromEntries(SOURCES.map((f) => [f, read(f)]));
const guide = read('GUIDE.md');

test('guide: generated blocks up to date, every variable described', () => {
  assert.deepEqual(problems(guide, files), []);
});

test('guide: a changed default makes the check fail until the guide is regenerated', () => {
  const changed = { ...files, 'docker-compose.yml': files['docker-compose.yml'].replace('${MEMORY_MAX:-6g}', '${MEMORY_MAX:-8g}') };
  assert.notEqual(changed['docker-compose.yml'], files['docker-compose.yml']);
  assert.match(problems(guide, changed).join('\n'), /stale generated block\(s\): variables/);
  assert.deepEqual(problems(renderGuide(guide, changed), changed), []);
});

test('guide: a new variable needs its description', () => {
  const changed = { ...files, 'docker-compose.yml': files['docker-compose.yml'].replace('shm_size: 1g', 'shm_size: ${SHM_SIZE:-1g}') };
  assert.match(problems(renderGuide(guide, changed), changed).join('\n'), /variable SHM_SIZE: description missing/);
});

test('guide: image contents follow the Dockerfiles (packages, Playwright, Rust)', () => {
  const rows = imageRows(files['images/runner/Dockerfile']).map((r) => r.join(' '));
  assert.ok(rows.some((r) => r.includes('`google-chrome-stable`')), 'Chrome listed');
  assert.ok(rows.some((r) => /playwright@\d/.test(r)), 'Playwright version listed');
  assert.ok(rows.some((r) => /toolchains `\d+\.\d+\.\d+`/.test(r)), 'Rust toolchain listed');
  const egress = imageRows(files['images/egress/Dockerfile']).map((r) => r.join(' '));
  assert.ok(egress.some((r) => r.includes('`ubuntu/squid:')), 'squid base listed');
});

test('guide: blocks only rewrite their own content', () => {
  const out = renderGuide(guide, files);
  const strip = (s) => s.replace(/<!-- BEGIN GENERATED: ([a-z-]+) -->[\s\S]*?<!-- END GENERATED: \1 -->/g, '');
  assert.equal(strip(out), strip(guide));
});
