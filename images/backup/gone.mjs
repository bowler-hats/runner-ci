// What disappeared from GitHub since a repository was last checked: branches whose commits nothing in the copy holds any more,
// tags, issues, pull requests, releases, whole repositories. Never a failure: a deletion is usually wanted, and the copy follows
// GitHub (its mirror drops the branch the same night). It is said so that an unwanted one is seen while the commits can still be
// brought back. Kept in /data/seen.json (mode 600, private: it holds names), written whole then renamed.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './proc.mjs';
import { gitEnv, mirrorDir } from './mirror.mjs';

export const SEEN = 'seen.json';
// Entries of the earlier nights kept for the status page (those of the night are all kept, so that their count is right).
export const OLDER = 200;

// { repositories: { name -> { fullName, heads, tags, issues, pulls, releases } }, gone: [{ night, repo, kind, name, sha?, moved? }] }
export function loadSeen(dir) {
  try {
    const s = JSON.parse(readFileSync(join(dir, SEEN), 'utf8'));
    if (s?.repositories && typeof s.repositories === 'object' && Array.isArray(s.gone)) return s;
  } catch { /* first night, or unreadable: this night is the new starting point */ }
  return { repositories: {}, gone: [] };
}

export function saveSeen(dir, seen, night) {
  const tonight = seen.gone.filter((g) => g.night === night);
  const older = seen.gone.filter((g) => g.night !== night).slice(-OLDER);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${SEEN}.tmp`);
  writeFileSync(tmp, JSON.stringify({ repositories: seen.repositories, gone: [...older, ...tonight] }), { mode: 0o600 });
  renameSync(tmp, join(dir, SEEN));
}

// Does a branch, a tag or a pull request of the mirror still hold this commit? A branch deleted once its pull request is merged
// is held by refs/pull/<number>/head, even after a squash. An object the mirror no longer has is held by nothing.
async function held(config, dir, sha, signal) {
  const r = await run('git', ['-C', dir, 'for-each-ref', '--count=1', '--format=%(refname)', '--contains', sha], { env: gitEnv(config), signal });
  if (signal?.aborted) throw new Error('stopping');
  return r.code === 0 && r.out.trim() !== '';
}

// `before`: what the last good check saw (an entry of `repositories`), or undefined the first time. `view`: what GitHub has now,
// which the mirror was just checked to equal. A list the repository turned off is not a deletion: its last content is kept.
export async function compareSeen({ config, outDir, repo, before, view, signal }) {
  const { items } = view;
  const list = (enabled, kind) => (enabled === false && before ? before[kind] : [...items[kind]]);
  const after = { fullName: repo.full_name, heads: [...view.heads], tags: [...view.tags], issues: list(repo.has_issues, 'issues'), pulls: list(repo.has_pull_requests, 'pulls'), releases: list(true, 'releases') };
  const gone = [];
  if (!before) return { after, gone };
  const dir = mirrorDir(outDir, repo.name);
  // A branch that moved on, or was deleted after its merge, loses nothing: only commits held by nothing are said.
  for (const [ref, sha] of before.heads) {
    const now = view.heads.get(ref);
    if (now !== sha && !(await held(config, dir, sha, signal))) gone.push({ kind: 'branches', name: ref.replace('refs/heads/', ''), sha, moved: now !== undefined });
  }
  // A tag names a version: said as soon as it goes or moves, whatever still holds its commit.
  for (const [ref, sha] of before.tags) {
    const now = view.tags.get(ref);
    if (now !== sha) gone.push({ kind: 'tags', name: ref.replace('refs/tags/', ''), sha, moved: now !== undefined });
  }
  for (const kind of ['issues', 'pulls', 'releases']) {
    const left = new Set(after[kind]);
    for (const name of before[kind]) if (!left.has(name)) gone.push({ kind, name });
  }
  return { after, gone };
}

// Counts per kind, without any name: for the log, the signals and /status.json.
export function countGone(list) {
  const n = {};
  for (const { kind } of list) n[kind] = (n[kind] ?? 0) + 1;
  return n;
}
