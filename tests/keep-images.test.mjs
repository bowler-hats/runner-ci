// Images a version keeps from the deployed one (tools/keep-images.mjs): the files each image is made from, the references
// read on the deploy branch, the conditions, and the release files that pin a kept image at its own version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inputs, deployed, choose, MAX_AGE_DAYS } from '../tools/keep-images.mjs';
import { IMAGES, PINNED_FILES, render } from '../tools/render-version.mjs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const digest = (c) => `sha256:${c.repeat(64)}`;
const names = Object.keys(IMAGES);
const of = (name) => inputs(name, read(`images/${name}/Dockerfile`));

test('inputs: the folder of the image and what its Dockerfile takes from another one, all of it existing', () => {
  assert.deepEqual(of('runner'), ['images/runner', 'images/runner/.dockerignore']);
  assert.deepEqual(of('egress'), ['images/egress', 'images/egress/.dockerignore']);
  assert.deepEqual(of('clock'), ['images/clock', 'images/clock/.dockerignore']);
  assert.deepEqual(of('backup'), ['images/backup', 'images/.dockerignore', ...['github', 'redact', 'healthchecks', 'app', 'server'].map((m) => `images/clock/${m}.mjs`)]);
  assert.deepEqual(of('builder'), ['images/builder', 'images/.dockerignore', 'images/runner/job-started.sh', 'images/runner/entrypoint.sh']);
  for (const n of names) for (const p of of(n)) if (!p.endsWith('.dockerignore')) assert.ok(fs.existsSync(new URL(`../${p}`, import.meta.url)), p);
});

test('inputs: the build contexts are those of the CI', () => {
  const ci = read('.github/workflows/ci.yml');
  for (const n of ['runner', 'egress', 'clock']) assert.equal(ci.split(`context: images/${n}\n`).length, 3, `${n}: built and exported from its folder`);
  for (const n of ['backup', 'builder']) assert.equal([...ci.matchAll(new RegExp(`context: images\\n {10}file: images/${n}/Dockerfile\\n`, 'g'))].length, 2, `${n}: from images/`);
  // Anything else that would change an image without changing a file is unknown to the script: only the day of the build may.
  assert.deepEqual([...new Set([...ci.matchAll(/^ +build-args: (.*)$/gm)].map((m) => m[1]))], ['REFRESH=${{ steps.day.outputs.refresh }}']);
  assert.doesNotMatch(ci, /^ +(target|build-contexts|platforms): /m);
});

test('inputs: a bind mount, a line continued, and forms that are not followed', () => {
  assert.deepEqual(inputs('builder', 'COPY --chmod=0755 \\\n  runner/a.sh builder/b.sh /x/\nRUN --mount=type=bind,source=clock/c,target=/c --mount=type=cache,target=/d true\n'),
    ['images/builder', 'images/.dockerignore', 'images/runner/a.sh', 'images/clock/c']);
  assert.deepEqual(inputs('builder', 'RUN --mount=type=bind,target=/all true\n').slice(-1), ['images'], 'the whole context');
  assert.deepEqual(inputs('builder', 'COPY runner/a \\ \r\n  clock/b /x/\r\n').slice(-2), ['images/runner/a', 'images/clock/b'], 'space after the continuation, CRLF');
  for (const f of ['ADD x /x', 'ONBUILD COPY x /x', '# escape=`\nCOPY x /x']) assert.throws(() => inputs('clock', `${f}\n`), /not followed/, f);
  for (const f of ['COPY $D/x /x', 'COPY "a b" /x', 'RUN --mount=type=bind,source=$D,target=/x true']) assert.throws(() => inputs('clock', `${f}\n`), /not followed/, f);
  assert.throws(() => inputs('clock', 'COPY ["a", "/a"]\n'), /COPY/);
});

test('deployed: one reference for each image, none when two stacks disagree', () => {
  const composes = PINNED_FILES.filter((f) => f.source.endsWith('.yml')).map((f) => read(f.source));
  const digests = Object.fromEntries(names.map((n, i) => [n, digest(String(i))]));
  const rendered = composes.map((t) => render(t, '1.2.3', digests).text);
  assert.deepEqual(deployed(rendered), Object.fromEntries(names.map((n) => [n, { version: '1.2.3', digest: digests[n] }])));
  const other = rendered.map((t, i) => (i ? t : t.replace(digests.egress, digest('f'))));
  assert.deepEqual(Object.keys(deployed(other)), names.filter((n) => n !== 'egress'));
  assert.deepEqual(deployed(composes), {}, 'the sources pin nothing');
});

test('choose: kept only when unchanged, recent and clean; a doubt gives the new image', () => {
  const pins = Object.fromEntries(names.map((n) => [n, { version: '1.2.3', digest: digest('a') }]));
  const yes = { released: () => digest('a'), same: () => true, age: () => 1, scan: () => {} };
  const keep = (over, p = pins) => Object.keys(choose(p, { ...yes, ...over }).kept);
  assert.deepEqual(choose(pins, yes).kept, Object.fromEntries(names.map((n) => [n, `1.2.3@${digest('a')}`])));
  assert.deepEqual(keep({ same: (n) => n !== 'clock' }), names.filter((n) => n !== 'clock'), 'the clock alone changed');
  assert.deepEqual(keep({ age: () => MAX_AGE_DAYS }), []);
  assert.deepEqual(keep({ age: () => NaN }), []);
  assert.deepEqual(keep({ scan: (n) => { if (n === 'runner') throw new Error('critical'); } }), names.filter((n) => n !== 'runner'));
  assert.deepEqual(keep({ same: () => { throw new Error('no tag'); } }), []);
  assert.deepEqual(keep({ released: (n) => (n === 'egress' ? digest('b') : digest('a')) }), names.filter((n) => n !== 'egress'), 'a branch altered since the release');
  assert.deepEqual(keep({ released: () => undefined }), []);
  assert.deepEqual(keep({}, {}), []);
  const scanned = [];
  keep({ same: (n) => n === 'egress', scan: (n, ref) => scanned.push(ref) });
  assert.deepEqual(scanned, [`${IMAGES.egress}:1.2.3@${digest('a')}`], 'only what may be kept is pulled');
});

test('render-version: a kept image is pinned at its own version, the others at the new one', () => {
  const { text, n } = render(read('docker-compose.yml'), '9.8.7', { runner: `9.8.1@${digest('a')}`, egress: digest('b') });
  assert.equal(n, 2);
  assert.ok(text.includes(`${IMAGES.runner}:9.8.1@${digest('a')}}`) && text.includes(`${IMAGES.egress}:9.8.7@${digest('b')}}`));
  for (const bad of [`9.8@${digest('a')}`, `x@${digest('a')}`, `9.8.1@${digest('a')} `, '']) assert.throws(() => render(read('docker-compose.yml'), '9.8.7', { runner: bad, egress: digest('b') }), /runner digest/);
});

test('ci: the kept images reach the release files, and only them', () => {
  const ci = read('.github/workflows/ci.yml');
  for (const n of names) {
    assert.equal(ci.split(`\${{ steps.keep.outputs.${n} || steps.${n}.outputs.digest }}`).length, 2, `${n}: once, in the release files`);
    assert.ok(ci.includes(`digest-${n}: \${{ steps.${n}.outputs.digest }}`), `${n}: what is pushed stays the image just built`);
  }
  assert.ok(ci.indexOf('id: keep') < ci.indexOf('- name: Release files') && ci.indexOf('id: keep') > ci.indexOf('- name: Exported images are the tested ones'));
});
