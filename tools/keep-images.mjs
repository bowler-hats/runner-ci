#!/usr/bin/env node
// Which images a new version keeps from the one deployed. A container is recreated only when its image reference (or its
// settings) changes, so a version that pinned five new images replaced every container of every stack and cut the jobs in
// progress, even when it changed one line of the clock. An image is kept, at the version and digest the `deploy` branch
// pins, when all of this holds:
// - the immutable GitHub release of that version pins the very same digest (the branch could be altered, a release cannot);
// - its files (its folder, and what its Dockerfile copies from another one) are the same as at the tag of that version;
// - that version is less than MAX_AGE_DAYS old: an unchanged Dockerfile still gives newer packages and a newer Chrome;
// - Trivy finds no critical vulnerability with a fix in it (tools/trivy.sh, the same rule as for a new image).
// Any doubt (branch, release or tag unreadable, pull or scan failed or too long) means the new image: never a failure, a warning in the log. All
// five images are still built, tested and published in every version; only what the release files pin changes.
// Prints `<name>=<version>@<digest>` for each kept image (GITHUB_OUTPUT of the CI), the reasons on the error output.
// Usage: TRIVY_IMAGE=... node tools/keep-images.mjs   (a git clone whose `origin` has the tags and the deploy branch)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, posix } from 'node:path';
import { IMAGES, PINNED_FILES } from './render-version.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MAX_AGE_DAYS = 7;
// Images whose build context is images/ rather than their own folder (CI, job images).
const WIDE_CONTEXT = ['backup', 'builder'];

// Paths an image is made from: its folder, and the files its Dockerfile takes from the build context outside that folder.
export function inputs(name, dockerfile) {
  const context = WIDE_CONTEXT.includes(name) ? 'images' : `images/${name}`;
  const own = `images/${name}`;
  if (/^#\s*escape\s*=/im.test(dockerfile)) throw new Error(`${name}: escape directive in its Dockerfile, not followed here`);
  const text = dockerfile.replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '').replace(/\\[ \t]*\n/g, ' ');
  if (/^\s*(ADD|ONBUILD)\s/im.test(text)) throw new Error(`${name}: ADD or ONBUILD in its Dockerfile, not followed here`);
  const taken = [];
  for (const [, line] of text.matchAll(/^\s*COPY\s+(.*)$/gim)) {
    const words = line.trim().split(/\s+/);
    if (words.some((w) => w.startsWith('--from='))) continue; // another stage or image, itself pinned in the Dockerfile
    if (/[[<$"']/.test(line)) throw new Error(`${name}: COPY form not followed here: ${line}`);
    taken.push(...words.filter((w) => !w.startsWith('--')).slice(0, -1));
  }
  for (const [, options] of text.matchAll(/--mount=(\S+)/g)) {
    const o = Object.fromEntries(options.split(',').map((x) => x.split('=')));
    if (o.from || (o.type && o.type !== 'bind')) continue;
    if (/[$"']/.test(options)) throw new Error(`${name}: mount form not followed here: ${options}`);
    taken.push(o.source ?? o.src ?? '.');
  }
  const outside = taken.map((p) => posix.join(context, p)).filter((p) => p !== own && !p.startsWith(`${own}/`));
  return [own, `${context}/.dockerignore`, ...new Set(outside)].filter((p, i, all) => all.indexOf(p) === i);
}

// The one reference of each image that the deployed files pin: { runner: { version, digest }, ... }. An image missing, or
// pinned differently by two stacks, is left out.
export function deployed(texts) {
  const found = {};
  for (const [name, image] of Object.entries(IMAGES)) {
    const pattern = new RegExp(`${image.replaceAll('.', '\\.')}:(\\d+\\.\\d+\\.\\d+)@(sha256:[0-9a-f]{64})(?![0-9a-f])`, 'g');
    const refs = new Set(texts.flatMap((t) => [...t.matchAll(pattern)].map((m) => `${m[1]}@${m[2]}`)));
    if (refs.size !== 1) continue;
    const [version, digest] = [...refs][0].split('@');
    found[name] = { version, digest };
  }
  return found;
}

// Kept images and the reason of each choice. `released(name, version)`: the digest the release of that version pins; `same(name, version)`: files unchanged since that version; `age(version)`: its
// age in days; `scan(name, ref)`: throws when the image cannot be kept.
export function choose(pins, { released, same, age, scan }) {
  const kept = {};
  const reasons = {};
  for (const [name, image] of Object.entries(IMAGES)) {
    const pin = pins[name];
    try {
      if (!pin) reasons[name] = 'new image: no single reference deployed';
      else if (!same(name, pin.version)) reasons[name] = `new image: its files changed since ${pin.version}`;
      else if (!(age(pin.version) < MAX_AGE_DAYS)) reasons[name] = `new image: ${pin.version} is ${MAX_AGE_DAYS} days old or more`;
      else if (released(name, pin.version) !== pin.digest) throw new Error('the release of that version pins another digest');
      else {
        scan(name, `${image}:${pin.version}@${pin.digest}`);
        kept[name] = `${pin.version}@${pin.digest}`;
        reasons[name] = `kept at ${pin.version}: unchanged, less than ${MAX_AGE_DAYS} days old, no critical vulnerability with a fix`;
      }
    } catch (e) {
      reasons[name] = `new image, could not keep ${pin.version}: ${e.message.split('\n')[0]}`;
    }
  }
  return { kept, reasons };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Each command has a time limit, and all of them share 12 minutes: a registry that hangs costs the kept images, not the
  // job. Standard output holds the result only.
  const end = Date.now() + 720_000;
  const within = (limit) => { const left = end - Date.now(); if (left <= 0) throw new Error('out of time'); return Math.min(limit, left); };
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 2], timeout: within(60_000) });
  const loud = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, stdio: ['ignore', 2, 2], timeout: within(180_000) });
  const composes = PINNED_FILES.filter((f) => f.source.endsWith('.yml'));
  const texts = [];
  try {
    run('git', 'fetch', '--quiet', '--depth=1', 'origin', 'refs/heads/deploy');
    const commit = run('git', 'rev-parse', 'FETCH_HEAD').trim();
    for (const { source } of composes) try { texts.push(run('git', 'show', `${commit}:${source}`)); } catch { console.error(`${source}: not on the deploy branch`); }
  } catch (e) {
    console.error(`deploy branch unreadable: ${e.message.split('\n')[0]}`);
  }
  const fetched = new Map();
  const tagged = (v) => {
    if (!fetched.has(v)) {
      run('git', 'fetch', '--quiet', '--depth=1', 'origin', `refs/tags/v${v}`);
      fetched.set(v, run('git', 'rev-parse', 'FETCH_HEAD^{commit}').trim());
    }
    return fetched.get(v);
  };
  const { kept, reasons } = choose(deployed(texts), {
    released: (name, v) => {
      const { asset } = composes.find((f) => f.images.includes(name));
      return deployed([run('curl', '-fsSL', '--retry', '2', '--max-time', '50', `https://github.com/bowler-hats/runner-ci/releases/download/v${v}/${asset}`)])[name]?.digest;
    },
    same: (name, v) => {
      const paths = inputs(name, readFileSync(join(root, `images/${name}/Dockerfile`), 'utf8'));
      for (const p of paths) if (!p.endsWith('.dockerignore')) run('git', 'cat-file', '-e', `HEAD:${p}`); // a path misread would never differ
      return run('git', 'diff', '--name-only', tagged(v), 'HEAD', '--', ...paths) === '';
    },
    age: (v) => (Date.now() / 1000 - Number(run('git', 'show', '-s', '--format=%ct', tagged(v)))) / 86400,
    scan: (name, ref) => {
      const vm = 'runner-ci-builder-vm:kept';
      let present = true;
      try { run('docker', 'image', 'inspect', '--format', '{{.Id}}', ref); } catch { present = false; }
      try {
        if (!present) loud('docker', 'pull', '--quiet', ref);
        if (name === 'builder') loud('tools/vm-image.sh', ref, vm);
        loud('tools/trivy.sh', ref, ...(name === 'builder' ? [vm] : []));
      } finally {
        for (const i of [...(present ? [] : [ref]), ...(name === 'builder' ? [vm] : [])]) try { loud('docker', 'image', 'rm', '--force', i); } catch { /* disk space only */ }
      }
    },
  });
  for (const [name, reason] of Object.entries(reasons)) {
    console.error(`${process.env.GITHUB_ACTIONS && /could not keep|no single/.test(reason) ? '::warning::' : ''}${name}: ${reason}`);
    if (kept[name]) console.log(`${name}=${kept[name]}`);
  }
}
