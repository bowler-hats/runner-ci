// The copy of one repository by github-backup (pinned, installed in /opt/gb), and what its output folder holds.
import { readdirSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run, tail } from './proc.mjs';

export const GITHUB_BACKUP = '/opt/gb/bin/github-backup';
// One by one, never `--all`: it includes `--hooks`, which needs the Webhooks permission the App does not have, and the 403
// stops the run. Nor `--hooks`, `--security-advisories` (other permissions) and the account-level options (starred, gists...).
// `--quiet`: only its warnings and errors are printed, which the pass reads (skippedData below).
export const OPTIONS = [
  '--quiet', '--bare', '--repositories', '--wikis', '--lfs',
  '--issues', '--issue-comments', '--issue-events',
  '--pulls', '--pull-comments', '--pull-reviews', '--pull-commits', '--pull-details',
  '--releases', '--assets', '--labels', '--milestones', '--discussions', '--attachments',
];

// Arguments of one run, for one repository. Authentication is the App's: its id and the path of its key, which the tool
// turns into installation tokens by itself (never a token or a key on the command line).
export function args({ org, name, appId, keyPath, installationId, outDir }) {
  return [org, '--organization', '--app-id', String(appId), '--app-private-key', keyPath, '--app-installation-id', String(installationId),
    '--output-directory', outDir, '--repository', name, ...OPTIONS];
}

// Environment of the git tools: no secret of the stack in it. Any uid works (HOME is the data folder; git must trust the dump
// whoever owns it: the folder may be a host folder). GIT_SHIM_DIR comes first: its `git` records the fetches that fail (git-shim.sh).
export const GIT_SHIM_DIR = '/app/backup/bin';
export const gitEnv = (config) => ({
  PATH: `${GIT_SHIM_DIR}:/usr/local/bin:/usr/bin:/bin`,
  HOME: config.dataDir,
  TMPDIR: '/tmp',
  LANG: 'C.UTF-8',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*',
  PYTHONDONTWRITEBYTECODE: '1',
});

// One run of github-backup. It ignores the exit code of git fetch, git clone and git lfs fetch (a wiki or LFS objects not
// fetched would go unseen): the shim lists them in `gitFailures`, one line `<command> <exit code> <folder>` each.
export async function backupRun(config, a, signal) {
  const gitFailures = join(tmpdir(), `backup-git-failures-${process.pid}`);
  rmSync(gitFailures, { force: true });
  const r = await run(GITHUB_BACKUP, args(a), { env: { ...gitEnv(config), BACKUP_GIT_FAILURES: gitFailures }, signal });
  let failed = [];
  try { failed = readFileSync(gitFailures, 'utf8').split('\n').filter(Boolean); } catch { /* none failed */ }
  rmSync(gitFailures, { force: true });
  return { ...r, gitFailures: failed };
}

// Data github-backup skips with a warning but exit code 0: read from its warnings (`--quiet`), each kind once with its count.
// The warnings hold repository names and URLs: only the label of a kind is kept.
const SKIPS = [
  [/Skipping download of asset/, 'release files not downloaded'],
  [/Unable to retrieve discussions? /, 'discussions not retrieved'],
  [/Unable to retrieve reviews/, 'pull request reviews not retrieved'],
  [/Unable to (check|refresh) .*cross-references/, 'issue cross-references not refreshed'],
  [/is unavailable/, 'repository unavailable'],
];
export function skippedData(out) {
  const found = new Map();
  for (const line of String(out).split('\n')) {
    for (const [re, label] of SKIPS) if (re.test(line)) found.set(label, (found.get(label) ?? 0) + 1);
  }
  return [...found].map(([label, n]) => `${label} (${n})`);
}

// LFS objects the server answered 404 for, from a shim line `lfs-missing <exit code> <folder> <count>` (0 for any other line):
// not a failure, nothing can fetch them; the pass counts them.
export const missingLfs = (line) => {
  const [cmd, , , count] = line.split(' ');
  return cmd === 'lfs-missing' ? Number(count) || 0 : 0;
};

// A failed git command recorded by the shim, as a failure text: which part of the copy (mirror or wiki) and the exit code.
export const gitFailureText = (line) => {
  const [cmd, code, dir] = line.split(' ');
  const part = dir === 'wiki' ? 'wiki' : dir === 'repository' ? 'mirror' : 'copy';
  return `git ${cmd.replace('-', ' ')} of the ${part} failed (exit ${code})`;
};

// github-backup writes the remote of a mirror with the installation token in it (`https://x-access-token:<token>@github.com/...`):
// the token is good for an hour, but it would sit in the copy, locally and off-site. The remote is rewritten without it, and the
// error logs git-lfs writes in the mirror (`lfs/logs/`, which quote that URL when a batch fails) are removed: not data.
// `stale`: also removes the locks a git killed while writing left (`config.lock`, `packed-refs.lock`, `refs/**/*.lock`...): only
// when no git of the stack runs (tidy).
export async function cleanRemotes(config, outDir, org, name, signal, { stale = false } = {}) {
  for (const [dir, suffix] of [[mirrorDir(outDir, name), ''], [join(repoDir(outDir, name), 'wiki'), '.wiki']]) {
    if (!existsSync(dir)) continue;
    rmSync(join(dir, 'lfs', 'logs'), { recursive: true, force: true });
    if (stale) for (const lock of staleLocks(dir)) rmSync(lock, { force: true });
    const r = await run('git', ['-C', dir, 'remote', 'set-url', 'origin', `https://github.com/${org}/${name}${suffix}.git`], { env: gitEnv(config), signal });
    if (r.code !== 0) throw new Error(`git remote set-url failed (${tail(r.out, 1)})`);
  }
}

// The lock files of a git folder: at its top (`config.lock`, `packed-refs.lock`, `HEAD.lock`...) and under `refs/`.
export function staleLocks(dir) {
  const found = [];
  const walk = (d, deep) => {
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.lock')) found.push(join(d, e.name));
      else if (e.isDirectory() && (deep || e.name === 'refs')) walk(join(d, e.name), true);
    }
  };
  walk(dir, false);
  return found;
}

// Folder of a repository's copy under the output folder, and its bare mirror.
export const repoDir = (outDir, name) => join(outDir, 'repositories', name);
export const mirrorDir = (outDir, name) => join(repoDir(outDir, name), 'repository');

// Items of a folder of the copy, by name pattern (a folder that does not exist has none).
const items = (dir, re, dirs = false) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => (dirs ? e.isDirectory() : e.isFile()) && re.test(e.name)); } catch { return []; }
};
// What the copy holds, to be compared with the API: one file per issue (pull requests are in pulls/), per pull request and per
// release, named by its number or its tag.
export function dumpItems(outDir, name) {
  const dir = repoDir(outDir, name);
  const names = (kind, re) => new Set(items(join(dir, kind), re).map((e) => e.name.replace(/\.json$/, '')));
  return { issues: names('issues', /^\d+\.json$/), pulls: names('pulls', /^\d+\.json$/), releases: names('releases', /\.json$/) };
}

// The items of the copy whose file does not hold them (`dump`: dumpItems): cut short, empty, or another item's. A file is GitHub's
// answer as the tool wrote it, so it carries its own number or tag. { issues, pulls, releases }: names.
export async function unreadableItems(outDir, name, dump) {
  const bad = { issues: [], pulls: [], releases: [] };
  for (const kind of Object.keys(bad)) {
    for (const item of dump[kind]) {
      try {
        const x = JSON.parse(await readFile(join(repoDir(outDir, name), kind, `${item}.json`), 'utf8'));
        if ((kind === 'releases' ? x.tag_name.replaceAll('/', '__') : String(x.number)) === item) continue;
      } catch { /* not JSON, or without its number or tag */ }
      bad[kind].push(item);
    }
  }
  return bad;
}

// The files of a release, where github-backup puts them; their size, or null when absent.
export const assetPath = (outDir, name, a) => join(repoDir(outDir, name), 'releases', a.release, a.name);
export const sizeOf = (path) => { try { const s = statSync(path); return s.isFile() ? s.size : null; } catch { return null; } };

// Names of the repositories a folder holds a copy of.
export const copiedNames = (outDir) => items(join(outDir, 'repositories'), /./, true).map((e) => e.name);

// Attachments the tool could not fetch: its manifest of an issue, a pull request or a discussion lists each one with
// `success: false`, as `<kind>/<number>/<url>`. The caller keeps only a hash of it, and names it in one private alert.
export function missedAttachments(outDir, name) {
  const missed = [];
  for (const kind of ['issues', 'pulls', 'discussions']) {
    const root = join(repoDir(outDir, name), kind, 'attachments');
    for (const e of items(root, /^\d+$/, true)) {
      const file = join(root, e.name, 'manifest.json');
      if (!existsSync(file) || !statSync(file).isFile()) continue;
      try {
        for (const a of JSON.parse(readFileSync(file, 'utf8')).attachments ?? []) if (a && a.success === false && a.url) missed.push(`${kind}/${e.name}/${a.url}`);
      } catch { /* unreadable manifest: the tool rewrites it at its next run */ }
    }
  }
  return missed;
}
