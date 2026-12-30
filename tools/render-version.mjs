#!/usr/bin/env node
// Compose and .env.example of a published version, for the four stacks (the runner's, at the root, the clock's, in clock/, the backup's, in backup/, and the builder's, in builder/): each
// image of the repository (runner-ci, runner-ci-egress, runner-ci-clock, runner-ci-backup, runner-ci-builder), tagged
// `unreleased` in the sources (the number is not written there), is pinned by its version and digest
// (ghcr.io/bowler-hats/runner-ci:1.2.0@sha256:...), so that a republished tag is never pulled silently. The version is the
// one CHANGELOG.md opens on, written by changie (tools/pret.sh) in the pull request. Run by the CI once the images are
// exported (digests known), before they are pushed; the rendered files are attached to the GitHub release (immutable).
// The files of the other three are written with their folder as a prefix, such as clock-docker-compose.yml and clock-env.example
// (a release has flat files).
// An image kept from an earlier version (tools/keep-images.mjs) is given as <version>@<digest> and pinned as such.
// Usage: node tools/render-version.mjs <output folder> <runner digest> <egress digest> <clock digest> <backup digest> <builder digest>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const IMAGES = {
  runner: 'ghcr.io/bowler-hats/runner-ci',
  egress: 'ghcr.io/bowler-hats/runner-ci-egress',
  clock: 'ghcr.io/bowler-hats/runner-ci-clock',
  backup: 'ghcr.io/bowler-hats/runner-ci-backup',
  builder: 'ghcr.io/bowler-hats/runner-ci-builder',
};
// Files that name images, the name they have in a release, and how many images each pins.
export const PINNED_FILES = [
  { source: 'docker-compose.yml', asset: 'docker-compose.yml', images: ['runner', 'egress'] },
  { source: '.env.example', asset: 'env.example', images: ['runner', 'egress'] },
  { source: 'clock/docker-compose.yml', asset: 'clock-docker-compose.yml', images: ['clock'] },
  { source: 'clock/.env.example', asset: 'clock-env.example', images: ['clock'] },
  { source: 'backup/docker-compose.yml', asset: 'backup-docker-compose.yml', images: ['backup'] },
  { source: 'backup/.env.example', asset: 'backup-env.example', images: ['backup'] },
  { source: 'builder/docker-compose.yml', asset: 'builder-docker-compose.yml', images: ['egress', 'builder'] },
  { source: 'builder/.env.example', asset: 'builder-env.example', images: ['builder', 'egress'] },
];
const DIGEST = /^(?:\d+\.\d+\.\d+@)?sha256:[0-9a-f]{64}$/;

export const SOURCE_TAG = 'unreleased';

// The version CHANGELOG.md opens on ("## vX.Y.Z (YYYY-MM-DD)"), without its "v".
export function version(changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')) {
  const v = changelog.match(/^## v(\d+\.\d+\.\d+) \(\d{4}-\d{2}-\d{2}\)[ \t]*$/m)?.[1];
  if (!v) throw new Error('CHANGELOG.md: no "## vX.Y.Z (YYYY-MM-DD)" section');
  return v;
}

// Replaces each "<image>:unreleased" of the sources with "<image>:<version>@<digest>"; a digest given as
// "<version>@<digest>" (an image kept from an earlier version) brings its own version. A digest is required for every image
// the text names, and refused when given and malformed; an image the text does not name needs none.
export function render(text, v, digests) {
  let n = 0;
  for (const [key, image] of Object.entries(IMAGES)) {
    const e = digests[key];
    const pattern = new RegExp(`${image.replaceAll('.', '\\.')}:${SOURCE_TAG}(?![\\w.@-])`, 'g');
    if ((e !== undefined || pattern.test(text)) && !DIGEST.test(e ?? '')) throw new Error(`${key} digest "${e}": sha256:<64 hex> expected`);
    pattern.lastIndex = 0;
    text = text.replace(pattern, () => {
      n++;
      return `${image}:${e.includes('@') ? e : `${v}@${e}`}`;
    });
  }
  return { text, n };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, runner, egress, clock, backup, builder] = process.argv.slice(2);
  if (!out) {
    console.error('usage: node tools/render-version.mjs <folder> <runner digest> <egress digest> <clock digest> <backup digest> <builder digest>');
    process.exit(2);
  }
  const v = version();
  mkdirSync(out, { recursive: true });
  for (const { source, asset, images } of PINNED_FILES) {
    const { text, n } = render(readFileSync(join(root, source), 'utf8'), v, { runner, egress, clock, backup, builder });
    if (n !== images.length) throw new Error(`${source}: ${n} image(s) tagged ${SOURCE_TAG} instead of ${images.length}`);
    writeFileSync(join(out, asset), text);
    console.log(`${source}: ${n} image(s) pinned by version (${v}, or the one it is kept from) and digest, written as ${asset}`);
  }
}
