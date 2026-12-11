// The copy of one repository by github-backup (pinned, installed in /opt/gb), and what its output folder holds.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run, tail } from './proc.mjs';

export const GITHUB_BACKUP = '/opt/gb/bin/github-backup';
// One by one, never `--all`: it includes `--hooks`, which needs the Webhooks permission the App does not have, and the 403
// stops the run. Nor `--hooks`, `--security-advisories` (other permissions) and the account-level options (starred, gists...).
export const OPTIONS = [
  '--bare', '--repositories', '--wikis', '--lfs',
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
// whoever owns it: the folder may be a host folder).
export const gitEnv = (config) => ({
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: config.dataDir,
  TMPDIR: '/tmp',
  LANG: 'C.UTF-8',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*',
  PYTHONDONTWRITEBYTECODE: '1',
});

export const backupRun = (config, a, signal) => run(GITHUB_BACKUP, args(a), { env: gitEnv(config), signal });

// github-backup writes the remote of a mirror with the installation token in it (`https://x-access-token:<token>@github.com/...`):
// the token is good for an hour, but it would sit in the copy, locally and off-site. The remote is rewritten without it.
export async function cleanRemotes(config, outDir, org, name, signal) {
  for (const [dir, suffix] of [[mirrorDir(outDir, name), ''], [join(repoDir(outDir, name), 'wiki'), '.wiki']]) {
    if (!existsSync(dir)) continue;
    const r = await run('git', ['-C', dir, 'remote', 'set-url', 'origin', `https://github.com/${org}/${name}${suffix}.git`], { env: gitEnv(config), signal });
    if (r.code !== 0) throw new Error(`git remote set-url failed (${tail(r.out, 1)})`);
  }
}

// Folder of a repository's copy under the output folder, and its bare mirror.
export const repoDir = (outDir, name) => join(outDir, 'repositories', name);
export const mirrorDir = (outDir, name) => join(repoDir(outDir, name), 'repository');

// Items of a folder of the copy, by name pattern (a folder that does not exist has none).
const items = (dir, re, dirs = false) => {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => (dirs ? e.isDirectory() : e.isFile()) && re.test(e.name)); } catch { return []; }
};
// What the copy holds, to be compared with the API: one file per issue (pull requests are in pulls/), per pull request and per release.
export function dumpCounts(outDir, name) {
  const dir = repoDir(outDir, name);
  return {
    issues: items(join(dir, 'issues'), /^\d+\.json$/).length,
    pulls: items(join(dir, 'pulls'), /^\d+\.json$/).length,
    releases: items(join(dir, 'releases'), /\.json$/).length,
  };
}

// Names of the repositories a folder holds a copy of.
export const copiedNames = (outDir) => items(join(outDir, 'repositories'), /./, true).map((e) => e.name);

// Attachments the tool could not fetch: its manifest of an issue, a pull request or a discussion lists each one with
// `success: false`. Identified by a hash of repository, item and URL by the caller: nothing readable is kept.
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
