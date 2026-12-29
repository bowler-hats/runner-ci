#!/usr/bin/env node
// Generated blocks of GUIDE.md: what the guide says about the files of the stack is written from those files, so that it
// cannot drift. Each block sits between "<!-- BEGIN GENERATED: name -->" and "<!-- END GENERATED: name -->" and is
// rewritten whole, except the Description column of the variables, which is kept by variable name (a new variable gets
// "TODO", which the check refuses; one table for the runners' stack, one for the clock's, one for the backup's, one for the builder's). The prose around the blocks is written by hand, in the pull request that changes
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
      const text = line.replace(/^\s*#\s?/, '');
      if (!/^renovate:/.test(text)) comment.push(text); // Renovate markers describe nothing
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

// Commands a RUN of the final stage may hold besides the installs the guide lists (apt, Playwright, rustup): they install
// nothing. Any other command (curl, pipx, npm, uv, a script piped to a shell...) fails the check, so that the guide never
// leaves out part of an image; to add one, list what it installs here first.
const QUIET = new Set(['rm', 'echo', 'test', '[', 'groupadd', 'useradd', 'usermod', 'chmod', 'chown', 'mkdir', 'ln', 'cp',
  'mv', 'install', 'cd', 'ls', 'true', 'for', 'done', 'continue', 'set', 'grep', 'sha256sum', 'bunzip2', 'systemctl']);
// The backup image's downloads, each listed by what it installs: restic's release binary (the version is an ARG; the file is checked
// against the release's SHA256SUMS in the same RUN), and github-backup's virtual environment from a hashed requirements file.
const RESTIC_DOWNLOAD = /^wget -q "https:\/\/github\.com\/restic\/restic\/releases\/download\/v([0-9.]+)\/restic_\1_linux_amd64\.bz2" "https:\/\/github\.com\/restic\/restic\/releases\/download\/v\1\/SHA256SUMS"$/;
const PIP_INSTALL = /^(\/opt\/gb\/bin\/)?pip install (?:--[a-z-]+(?: :all:)? )*--require-hashes (?:--[a-z-]+(?: :all:)? )*-r (\/tmp\/requirements\.txt)$/;
const VENV = /^python3 -m venv \/opt\/gb$/;
// An apt signing key fetched into a keyring folder: it installs nothing by itself (the packages of its source are listed).
const READ_ONLY = new Set(['ls', 'grep', 'sort', 'head', 'tail', 'basename', 'dirname']);
const APT_KEY = /^curl\s[^|]*https:\/\/\S+(?:\s*\|\s*gpg --dearmor)?\s+-o\s+\/(?:usr\/share|etc\/apt)\/keyrings\/\S+$/;
const QUIET_APT = new Set(['update', 'upgrade', 'clean', 'autoremove', 'autoclean']);
// A program writing its own third-party notices into /usr/share/doc (installs nothing).
const NOTICES = /^\/usr\/lib\/chromium\/chromium\s+--credits\s*>\s*\/usr\/share\/doc\/chromium\/\S+$/;

// The check that Linux Mint's archive brought chromium and nothing else (lists installed packages, installs nothing).
const MINT_ONLY = "apt list --installed 2>/dev/null | awk -F/ '$2 ~ /(^|,)zena[, ]/ {print $1}' | tr '\\n' ' ' | grep -qx 'chromium '";

// One shell command of a RUN, without its leading variable assignments, sudo, "do" or "then".
function command(segment) {
  let c = segment.trim();
  for (let prev; prev !== c;) {
    prev = c;
    c = c.replace(/^(?:do|then|else|sudo)\s+/, '').replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|\S*)\s*/, '');
  }
  return c;
}

// What each image is made of, read from its Dockerfile: base image of the final stage, what every RUN of that stage
// installs (apt packages, Playwright system dependencies, Rust toolchains), and what it copies, from the build context or
// from an earlier stage (named by its base image). Throws on a command it cannot account for.
export function imageRows(dockerfile, requirements = '') {
  const all = instructions(dockerfile);
  const vars = args(all);
  const stages = new Map();
  const external = (from) => {
    const ref = from.split(/\s+/)[0];
    return stages.get(ref) ?? base(ref);
  };
  let start = 0;
  let index = 0;
  all.forEach((i, n) => {
    if (i.op !== 'FROM') return;
    const image = external(i.text);
    stages.set(String(index++), image);
    const m = i.text.match(/\s+AS\s+(\S+)$/i);
    if (m) stages.set(m[1], image);
    start = n;
  });
  const ins = all.slice(start);
  const rows = [['Base image', code(external(ins[0].text))]];
  const refuse = (what) => {
    throw new Error(`Dockerfile: "${what.slice(0, 80)}" may install something the guide cannot list (tools/guide.mjs)`);
  };
  for (const i of ins) {
    if (i.op === 'ADD') refuse(`ADD ${i.text}`);
    if (i.op !== 'RUN') continue;
    const parts = [];
    // Mounts: only from an earlier stage (what it brings is described by that stage), never from another image.
    for (const [, opts] of i.text.matchAll(/--mount=(\S+)/g)) {
      const from = opts.match(/(?:^|,)from=([^,]+)/)?.[1];
      if (from && !stages.has(from)) refuse(`--mount=${opts}`);
    }
    const text = expand(i.text, vars).replace(/--mount=\S+\s*/g, '');
    // Command substitutions: only read-only listings (the newest bundled Node, for example); no backquotes, no lone "&".
    if (/`/.test(text) || /(^|[^&>])&(?![&>])/.test(text.replace(/\d?>&\d/g, ''))) refuse(text);
    for (const [, sub] of text.matchAll(/\$\(([^)]*)\)/g)) {
      if (!sub.split('|').every((c) => READ_ONLY.has(c.trim().split(/\s+/)[0]))) refuse(`$(${sub})`);
    }
    const keyrings = [...text.matchAll(/signed-by=(\S+?)[\]\s]/g)].map((m) => m[1]);
    for (const segment of text.split(/&&|\|\||;/)) {
      const cmd = command(segment);
      if (!cmd) continue;
      const words = cmd.split(/\s+/);
      if (cmd === MINT_ONLY) continue; // read-only check of where the packages came from
      if (/^apk add\b/.test(cmd)) {
        parts.push(words.slice(2).filter((w) => !w.startsWith('-')).map(code).join(', '));
      } else if (RESTIC_DOWNLOAD.test(cmd)) {
        const version = RESTIC_DOWNLOAD.exec(cmd)[1];
        if (version !== vars.RESTIC_VERSION || !/(^|\s)sha256sum -c /.test(text)) refuse(cmd); // a download that is not checked is refused
        parts.push(`${code('restic ' + version)} (release binary, checked against the release SHA256SUMS)`);
      } else if (VENV.test(cmd)) {
        continue; // the environment is described by the packages installed in it, below
      } else if (PIP_INSTALL.test(cmd)) {
        const packages = [...requirements.matchAll(/^([A-Za-z0-9_.-]+)==(\S+)/gm)].map((m) => code(`${m[1]} ${m[2]}`));
        if (!packages.length) refuse(cmd);
        parts.push(`Python packages ${packages.join(', ')} (pip, hashes required)`);
      } else
      if (/^apt(-get)?$/.test(words[0])) {
        const sub = words.slice(1).find((w) => !w.startsWith('-'));
        if (sub === 'install') parts.push(words.slice(words.indexOf('install') + 1).filter((w) => !w.startsWith('-')).map(code).join(', '));
        else if (!QUIET_APT.has(sub)) refuse(cmd);
      } else if (words[0] === 'npx' && words.includes('install-deps')) {
        const pkg = words.find((w) => /^"?[a-z@/-]+@[0-9]/.test(w))?.replaceAll('"', '');
        const browsers = words.slice(words.indexOf('install-deps') + 1).filter((w) => !w.startsWith('-'));
        parts.push(`${code(pkg)} system dependencies of ${browsers.join(', ')}`);
      } else if (/^curl\s+-\S+\s+https:\/\/sh\.rustup\.rs\s*\|\s*(?:[A-Z_]+=\S+\s+)*sh -s -- .*--default-toolchain none\b/.test(cmd)) {
        continue; // the rustup installer, without a toolchain: the toolchains come below
      } else if (/(^|\/)rustup$/.test(words[0])) {
        // Only the toolchains of RUST_TOOLCHAINS (loop variable or literal) with the targets of RUST_TARGETS, and the default.
        const listed = (vars.RUST_TOOLCHAINS ?? '').split(/\s+/).filter(Boolean);
        const name = (w) => w?.replaceAll('"', '');
        if (words[1] === 'toolchain' && words[2] === 'install') {
          const rest = words.slice(4).join(' ');
          if (!(name(words[3]) === '$t' || listed.includes(name(words[3]))) || rest !== `--profile minimal --target ${vars.RUST_TARGETS}`) refuse(cmd);
          parts.push(`toolchains ${listed.map(code).join(', ')}` +
            (vars.RUST_TARGETS ? `, targets ${vars.RUST_TARGETS.split(/\s+/).map(code).join(', ')}` : ''));
        } else if (!(words[1] === 'default' && listed.includes(name(words[2])?.replace('${RUST_TOOLCHAINS%% *}', listed[0])))) {
          refuse(cmd);
        }
      } else if (NOTICES.test(cmd)) {
        continue; // notices of an installed package
      } else if (APT_KEY.test(cmd) && keyrings.includes(cmd.split(/\s+/).at(-1))) {
        continue; // a signing key, used by the apt source of the same RUN
      } else if (!QUIET.has(words[0]) || /\|/.test(cmd)) {
        refuse(cmd);
      }
    }
    if (parts.length) rows.push([label(i.comment) || 'Installed', parts.join('; ')]);
  }
  for (const i of ins.filter((x) => x.op === 'COPY')) {
    const from = i.text.match(/--from=(\S+)/)?.[1];
    const files = i.text.split(/\s+/).filter((w) => !w.startsWith('--'));
    rows.push([from ? `Copied from ${code(stages.get(from) ?? from)}` : 'Copied file',
      `${code(files.slice(0, -1).join(' '))} to ${code(files.at(-1))}`]);
  }
  return rows;
}

function imagesBlock(files) {
  const lines = ['| Image | Part | Content |', '|---|---|---|'];
  for (const [name, path] of [['runner-ci', 'images/runner/Dockerfile'], ['runner-ci-egress', 'images/egress/Dockerfile'], ['runner-ci-clock', 'images/clock/Dockerfile'], ['runner-ci-backup', 'images/backup/Dockerfile']]) {
    for (const [part, content] of imageRows(files[path], files['images/backup/requirements.txt'])) lines.push(`| ${code(name)} | ${cell(part)} | ${cell(content)} |`);
  }
  // The builder's image, then the system of its virtual machine: the stage "guest" of the same Dockerfile.
  const builder = files['images/builder/Dockerfile'];
  const guest = builder.slice(0, builder.search(/^FROM \S+ AS disk$/m));
  for (const [name, text] of [['runner-ci-builder', builder], ['runner-ci-builder, virtual machine', guest]]) {
    for (const [part, content] of imageRows(text)) lines.push(`| ${name.replace(/^[\w-]+/, code)} | ${cell(part)} | ${cell(content)} |`);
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

const variablesBlock = (files, previous) => variablesTable(files['docker-compose.yml'], files['.env.example'], previous);
const clockVariablesBlock = (files, previous) => variablesTable(files['clock/docker-compose.yml'], files['clock/.env.example'], previous);
const backupVariablesBlock = (files, previous) => variablesTable(files['backup/docker-compose.yml'], files['backup/.env.example'], previous);
const builderVariablesBlock = (files, previous) => variablesTable(files['builder/docker-compose.yml'], files['builder/.env.example'], previous);

function variablesTable(compose, env, previous) {
  const kept = descriptions(previous);
  const lines = ['| Variable | Default | Description |', '|---|---|---|'];
  for (const [name, v] of variables(compose, env)) {
    // An image of this repository: its sources say `unreleased`, the release pins its version and digest.
    const value = v.value?.replace(/:unreleased$/, ':<version>@<digest>');
    const def = v.required ? '**required**' : value ? code(value) : 'empty';
    lines.push(`| ${code(name)} | ${def} | ${kept.get(name) ?? TODO} |`);
  }
  return lines.join('\n');
}

// Egress rules, read from the http_access lines of squid.conf that come before the first "allow": ports allowed (deny
// !<ports>), ports allowed for tunnels (deny CONNECT !<ports>), destinations refused (deny <dst list>). Throws when a
// rule the guide states is missing, so that the guide never claims a protection the proxy no longer applies.
export function egress(squid) {
  const lines = squid.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const outside = lines.filter((l) => /^(include|cache_peer|never_direct|always_direct)\b/.test(l));
  if (outside.length) throw new Error(`squid.conf: directive(s) the guide cannot describe: ${outside.join('; ')} (tools/guide.mjs)`);
  const acls = new Map();
  for (const l of lines) {
    if (/^acl \S+ \S+ -/.test(l)) throw new Error(`squid.conf: acl option the guide cannot describe: ${l} (tools/guide.mjs)`);
    const m = l.match(/^acl (\S+) (\S+) (.+)$/);
    if (m) acls.set(m[1], { type: m[2], values: [...(acls.get(m[1])?.values ?? []), ...m[3].split(/\s+/)] });
  }
  const access = lines.filter((l) => l.startsWith('http_access '));
  const first = access.findIndex((l) => /^http_access allow\b/.test(l));
  if (first !== access.length - 1 || access[first] !== 'http_access allow all') {
    throw new Error('squid.conf: the guide expects deny rules, then "http_access allow all" as the only and last allow');
  }
  const rules = access.slice(0, first).map((l) => l.replace(/^http_access deny\s+/, '').split(/\s+/));
  const known = (r) =>
    (r.length === 1 && (['to_localhost', 'manager'].includes(r[0]) || acls.get(r[0])?.type === 'dst' ||
      (r[0].startsWith('!') && acls.get(r[0].slice(1))?.type === 'port'))) ||
    (r.length === 2 && r[0] === 'CONNECT' && r[1].startsWith('!') && acls.get(r[1].slice(1))?.type === 'port');
  const unknown = access.slice(0, first).filter((l, n) => !/^http_access deny /.test(l) || !known(rules[n]));
  if (unknown.length) throw new Error(`squid.conf: rule(s) the guide cannot describe: ${unknown.join('; ')} (tools/guide.mjs)`);
  const of = (name, type) => (acls.get(name)?.type === type ? acls.get(name).values : []);
  const ports = rules.filter((r) => r.length === 1 && r[0].startsWith('!')).flatMap((r) => of(r[0].slice(1), 'port'));
  const tunnels = rules.filter((r) => r.length === 2 && r[0] === 'CONNECT' && r[1].startsWith('!')).flatMap((r) => of(r[1].slice(1), 'port'));
  const refused = rules.filter((r) => r.length === 1).flatMap((r) => of(r[0], 'dst'));
  const localhost = rules.some((r) => r.length === 1 && r[0] === 'to_localhost');
  const lists = ['private_addresses', 'home_addresses'].every((n) => acls.has(n) && rules.some((r) => r.length === 1 && r[0] === n));
  if (!ports.length || !lists || !localhost) {
    throw new Error('squid.conf: "http_access deny !<ports>", "deny private_addresses", "deny home_addresses" or "deny to_localhost" missing before the first allow');
  }
  return { ports, tunnels, refused };
}

function egressBlock(files) {
  const { ports, tunnels, refused } = egress(files['images/egress/squid.conf']);
  return [
    `- Ports allowed: ${ports.map(code).join(', ')}` +
      (tunnels.length && tunnels.join() !== ports.join() ? `, and only ${tunnels.map(code).join(', ')} through a tunnel (\`CONNECT\`)` : '') +
      '; any other port is refused.',
    `- Destinations refused, checked on the address the proxy resolves itself: ${refused.map(code).join(', ')}, the connection's own public address (learned at the start, then followed), and the proxy's own addresses.`,
    '- Everything else, that is the public Internet, is allowed.',
  ].join('\n');
}

function versionBlock(files) {
  const named = (text) => [...text.matchAll(/:-(ghcr\.io\/[^}:]+):[\w.-]+\}/g)].map((m) => code(m[1]));
  const runners = named(files['docker-compose.yml']);
  const clock = named(files['clock/docker-compose.yml']);
  const backup = named(files['backup/docker-compose.yml']);
  const builder = named(files['builder/docker-compose.yml']).filter((i) => !runners.includes(i));
  return `This guide describes the stacks of the [latest release](https://github.com/bowler-hats/runner-ci/releases/latest): images ${runners.join(' and ')} for the runners, ${clock.join(' and ')} for the clock (section "Clock"), ${backup.join(' and ')} for the backup (section "Backup") and ${builder.join(' and ')}, with the runners' proxy, for the builder (section "Builder"), ` +
    'pinned by version and digest in the composes attached to each release and on the `deploy` branch (the sources tag them `unreleased`).';
}

const GENERATORS = { version: versionBlock, images: imagesBlock, variables: variablesBlock, 'clock-variables': clockVariablesBlock, 'backup-variables': backupVariablesBlock, 'builder-variables': builderVariablesBlock, egress: egressBlock };
export const SOURCES = ['docker-compose.yml', '.env.example', 'clock/docker-compose.yml', 'clock/.env.example', 'backup/docker-compose.yml', 'backup/.env.example', 'builder/docker-compose.yml', 'builder/.env.example', 'images/runner/Dockerfile', 'images/egress/Dockerfile',
  'images/clock/Dockerfile', 'images/backup/Dockerfile', 'images/backup/requirements.txt', 'images/builder/Dockerfile', 'images/egress/squid.conf'];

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
  let rendered;
  try {
    rendered = renderGuide(guide, files);
  } catch (e) {
    return [e.message];
  }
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
