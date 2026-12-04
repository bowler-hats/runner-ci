#!/usr/bin/env node
// Generated blocks of GUIDE.md: what the guide says about the files of the stack is written from those files, so that it
// cannot drift. Each block sits between "<!-- BEGIN GENERATED: name -->" and "<!-- END GENERATED: name -->" and is
// rewritten whole, except the Description column of the variables, which is kept by variable name (a new variable gets
// "TODO", which the check refuses). The prose around the blocks is written by hand, in the pull request that changes
// the stack.
// Usage: node tools/guide.mjs          rewrite the blocks of GUIDE.md
//        node tools/guide.mjs --check  exit 1 when a block is stale or a description is missing (CI, job checks)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TODO = 'TODO: describe this variable';

const BLOCK = /<!-- BEGIN GENERATED: ([a-z-]+) -->\n([\s\S]*?)<!-- END GENERATED: \1 -->/g;
const code = (s) => '`' + s + '`';
const cell = (s) => String(s).replaceAll('|', '\\|');

// Dockerfile instructions, continuation lines joined, each with the comment block written just above it.
export function instructions(dockerfile) {
  const out = [];
  let comment = [];
  let current = null;
  for (const line of dockerfile.split('\n')) {
    if (current) {
      current.text += ' ' + line.trim().replace(/\\$/, '').trim();
      if (!line.trimEnd().endsWith('\\')) current = null;
      continue;
    }
    if (/^\s*#/.test(line)) {
      comment.push(line.replace(/^\s*#\s?/, ''));
      continue;
    }
    if (!line.trim()) {
      comment = [];
      continue;
    }
    const m = line.match(/^(\w+)\s+(.*)$/);
    if (!m) continue;
    const ins = { op: m[1].toUpperCase(), text: m[2].replace(/\\$/, '').trim(), comment: comment.join(' ') };
    out.push(ins);
    // A comment above ARG or ENV lines describes the instruction that uses them: it is carried to the next one.
    if (ins.op !== 'ARG' && ins.op !== 'ENV') comment = [];
    if (line.trimEnd().endsWith('\\')) current = ins;
  }
  return out;
}

const args = (ins) =>
  Object.fromEntries(
    ins.filter((i) => i.op === 'ARG').map((i) => {
      const [name, ...value] = i.text.split('=');
      return [name, value.join('=').replace(/^"|"$/g, '')];
    }),
  );
const expand = (s, vars) => s.replace(/\$\{?([A-Z_][A-Z0-9_]*)(?:%%[^}]*)?\}?/g, (all, n) => (n in vars ? vars[n] : all));
// Label of an instruction: the first sentence of its comment, up to the first colon or period.
const label = (comment) => (comment.match(/^[^:.]+/)?.[0] ?? '').trim();
const base = (from) => from.split(/\s+/)[0].replace(/@sha256:[0-9a-f]{64}$/, '');

// What each image is made of, read from its Dockerfile: base image, then every RUN that installs something.
export function imageRows(dockerfile) {
  const ins = instructions(dockerfile);
  const vars = args(ins);
  const rows = [];
  const from = ins.find((i) => i.op === 'FROM');
  rows.push(['Base image', code(base(from.text))]);
  for (const i of ins.filter((x) => x.op === 'RUN')) {
    const text = expand(i.text, vars);
    const parts = [];
    for (const m of text.matchAll(/apt-get install -y --no-install-recommends ((?:[a-z0-9][a-z0-9.+-]*\s*)+)/g)) {
      parts.push(m[1].trim().split(/\s+/).map(code).join(', '));
    }
    for (const m of text.matchAll(/npx -y "?([a-z@/-]+)@([0-9][^"\s]*)"? install-deps ((?:[a-z]+\s*)+)/g)) {
      parts.push(`${code(`${m[1]}@${m[2]}`)} system dependencies of ${m[3].trim().split(/\s+/).join(', ')}`);
    }
    if (/rustup/.test(text) && vars.RUST_TOOLCHAINS) {
      parts.push(`toolchains ${vars.RUST_TOOLCHAINS.split(/\s+/).map(code).join(', ')}` +
        (vars.RUST_TARGETS ? `, targets ${vars.RUST_TARGETS.split(/\s+/).map(code).join(', ')}` : ''));
    }
    if (parts.length) rows.push([label(i.comment) || 'Installed', parts.join('; ')]);
  }
  for (const i of ins.filter((x) => x.op === 'COPY')) {
    const files = i.text.split(/\s+/).filter((w) => !w.startsWith('--'));
    rows.push(['Copied file', `${code(files.slice(0, -1).join(' '))} to ${code(files.at(-1))}`]);
  }
  return rows;
}

function imagesBlock(files) {
  const lines = ['| Image | Part | Content |', '|---|---|---|'];
  for (const [name, path] of [['runner-ci', 'images/runner/Dockerfile'], ['runner-ci-egress', 'images/egress/Dockerfile']]) {
    for (const [part, content] of imageRows(files[path])) lines.push(`| ${code(name)} | ${cell(part)} | ${cell(content)} |`);
  }
  return lines.join('\n');
}

// Variables of the stack: every ${NAME...} of the compose, in the order of .env.example, then COMPOSE_PROFILES.
export function variables(compose, env) {
  const vars = new Map();
  for (const [, name, form, value] of compose.matchAll(/(?<!\$)\$\{([A-Z_][A-Z0-9_]*)(:-|:\?)?([^}]*)\}/g)) {
    if (!vars.has(name)) vars.set(name, form === ':?' ? { required: true } : { value });
  }
  const order = [...env.matchAll(/^#? ?([A-Z_][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  for (const name of order) if (!vars.has(name)) vars.set(name, { value: '' });
  const rank = (n) => (order.includes(n) ? order.indexOf(n) : order.length);
  return [...vars.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

function descriptions(block) {
  const kept = new Map();
  for (const m of (block ?? '').matchAll(/^\| `([A-Z_][A-Z0-9_]*)` \| [^\n]*? \| ([^\n]*) \|$/gm)) kept.set(m[1], m[2]);
  return kept;
}

function variablesBlock(files, previous) {
  const kept = descriptions(previous);
  const lines = ['| Variable | Default | Description |', '|---|---|---|'];
  for (const [name, v] of variables(files['docker-compose.yml'], files['.env.example'])) {
    const def = v.required ? '**required**' : v.value ? code(v.value) : 'empty';
    lines.push(`| ${code(name)} | ${def} | ${kept.get(name) ?? TODO} |`);
  }
  return lines.join('\n');
}

// Egress rules, read from squid.conf: ports allowed, destinations refused.
export function egress(squid) {
  const acl = (name) =>
    [...squid.matchAll(new RegExp(`^acl ${name} \\w+ (.+)$`, 'gm'))].flatMap((m) => m[1].trim().split(/\s+/));
  return { ports: acl('web_ports'), refused: acl('private_addresses') };
}

function egressBlock(files) {
  const { ports, refused } = egress(files['images/egress/squid.conf']);
  return [
    `- Ports allowed: ${ports.map(code).join(', ')}; any other port is refused, with or without \`CONNECT\`.`,
    `- Destinations refused, checked on the address the proxy resolves itself: ${refused.map(code).join(', ')}, and the proxy's own addresses.`,
    '- Everything else, that is the public Internet, is allowed.',
  ].join('\n');
}

function versionBlock(files) {
  const v = files.VERSION.trim();
  const images = [...files['docker-compose.yml'].matchAll(/:-(ghcr\.io\/[^}:]+):([0-9.]+)\}/g)].map((m) => code(`${m[1]}:${m[2]}`));
  return `This guide describes version **${v}** of the stack: images ${images.join(' and ')}. ` +
    `The compose attached to the [release v${v}](https://github.com/bowler-hats/runner-ci/releases/tag/v${v}) pins them by digest.`;
}

const GENERATORS = { version: versionBlock, images: imagesBlock, variables: variablesBlock, egress: egressBlock };
export const SOURCES = ['VERSION', 'docker-compose.yml', '.env.example', 'images/runner/Dockerfile', 'images/egress/Dockerfile', 'images/egress/squid.conf'];

export function renderGuide(guide, files) {
  const seen = new Set();
  const out = guide.replace(BLOCK, (all, name, body) => {
    const gen = GENERATORS[name];
    if (!gen) throw new Error(`GUIDE.md: unknown generated block "${name}"`);
    seen.add(name);
    return `<!-- BEGIN GENERATED: ${name} -->\n${gen(files, body)}\n<!-- END GENERATED: ${name} -->`;
  });
  const missing = Object.keys(GENERATORS).filter((n) => !seen.has(n));
  if (missing.length) throw new Error(`GUIDE.md: generated block(s) missing: ${missing.join(', ')}`);
  return out;
}

export function problems(guide, files) {
  const rendered = renderGuide(guide, files);
  const found = [];
  if (rendered !== guide) {
    const stale = [...guide.matchAll(BLOCK)].filter((m) => !rendered.includes(m[0])).map((m) => m[1]);
    found.push(`stale generated block(s): ${stale.join(', ')} (run node tools/guide.mjs)`);
  }
  for (const m of rendered.matchAll(/^\| `([A-Z_][A-Z0-9_]*)` \|.*TODO: describe/gm)) found.push(`variable ${m[1]}: description missing in GUIDE.md`);
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const files = Object.fromEntries(SOURCES.map((f) => [f, read(f)]));
  const guide = read('GUIDE.md');
  if (process.argv.includes('--check')) {
    const found = problems(guide, files);
    for (const p of found) console.log(`MISMATCH GUIDE.md: ${p}`);
    if (found.length) process.exit(1);
    console.log('GUIDE.md: generated blocks up to date');
  } else {
    writeFileSync(join(ROOT, 'GUIDE.md'), renderGuide(guide, files));
    const left = problems(read('GUIDE.md'), files);
    for (const p of left) console.log(`To do: ${p}`);
  }
}
