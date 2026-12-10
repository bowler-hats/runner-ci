#!/usr/bin/env node
// Compose and .env.example of a published version: each image of the repository (runner-ci, runner-ci-egress) is pinned
// there by its version and digest (ghcr.io/bowler-hats/runner-ci:1.2.0@sha256:...), so that a republished tag is never
// pulled silently. Run by the CI once the images are exported (digests known), before they are pushed; the rendered
// files are attached to the GitHub release (immutable).
// Usage: node tools/render-version.mjs <output folder> <runner digest> <egress digest>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const IMAGES = { runner: 'ghcr.io/bowler-hats/runner-ci', egress: 'ghcr.io/bowler-hats/runner-ci-egress' };
const DIGEST = /^sha256:[0-9a-f]{64}$/;

export function version() {
  const v = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`VERSION "${v}": X.Y.Z expected`);
  return v;
}

// Replaces each "<image>:<version>" (followed or not by a digest) with "<image>:<version>@<digest>".
export function render(text, v, digests) {
  let n = 0;
  for (const [key, image] of Object.entries(IMAGES)) {
    const e = digests[key];
    if (!DIGEST.test(e ?? '')) throw new Error(`${key} digest "${e}": sha256:<64 hex> expected`);
    const pattern = new RegExp(`${image.replaceAll('.', '\\.')}:${v.replaceAll('.', '\\.')}(?:@sha256:[0-9a-f]{64})?(?![\\w.-])`, 'g');
    text = text.replace(pattern, () => {
      n++;
      return `${image}:${v}@${e}`;
    });
  }
  return { text, n };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, runner, egress] = process.argv.slice(2);
  if (!out) {
    console.error('usage: node tools/render-version.mjs <folder> <runner digest> <egress digest>');
    process.exit(2);
  }
  const v = version();
  mkdirSync(out, { recursive: true });
  for (const [f, expected] of [['docker-compose.yml', 2], ['.env.example', 2]]) {
    const { text, n } = render(readFileSync(join(root, f), 'utf8'), v, { runner, egress });
    if (n !== expected) throw new Error(`${f}: ${n} image(s) at ${v} instead of ${expected} (VERSION and compose out of sync?)`);
    writeFileSync(join(out, f === '.env.example' ? 'env.example' : f), text);
    console.log(`${f}: ${n} image(s) pinned by ${v} and digest`);
  }
}
