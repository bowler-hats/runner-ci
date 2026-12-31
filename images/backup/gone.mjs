// What disappeared from GitHub since a repository was last checked: branches whose commits nothing in the copy holds any more,
// tags, issues, pull requests, releases, whole repositories. Never a failure: a deletion is usually wanted, and the copy follows
// GitHub (its mirror drops the branch the same night). It is said so that an unwanted one is seen while the commits can still be
// brought back. Kept in /data/seen.json (mode 600, private: it holds names), written whole then renamed.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './proc.mjs';
import { gitEnv, mirrorDir } from './mirror.mjs';

export const SEEN = 'seen.json';
// Entries already announced kept for the status page (those not announced yet are all kept, so that their count is right).
export const OLDER = 200;
const LISTS = ['heads', 'tags', 'issues', 'pulls', 'releases'];

// { repositories: { name -> { fullName, heads, tags, issues, pulls, releases } }, gone: [{ night, repo, kind, name, sha?, moved?, said? }] }
// `said`: counted in the signal of a finished pass, once Healthchecks recorded it. A repository whose entry is not whole starts anew.
export function loadSeen(dir) {
  try {
    const s = JSON.parse(readFileSync(join(dir, SEEN), 'utf8'));
    if (s?.repositories && typeof s.repositories === 'object' && Array.isArray(s.gone)) {
      const whole = Object.entries(s.repositories).filter(([, r]) => typeof r?.fullName === 'string' && LISTS.every((k) => Array.isArray(r[k])));
      return { repositories: Object.fromEntries(whole), gone: s.gone.filter((g) => g?.kind) };
    }
  } catch { /* first night, or unreadable: this night is the new starting point */ }
  return { repositories: {}, gone: [] };
}

export function saveSeen(dir, seen) {
  const older = seen.gone.filter((g) => g.said).slice(-OLDER);
  const fresh = seen.gone.filter((g) => !g.said);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${SEEN}.tmp`);
  writeFileSync(tmp, JSON.stringify({ repositories: seen.repositories, gone: [...older, ...fresh] }), { mode: 0o600 });
  renameSync(tmp, join(dir, SEEN));
}

// Does a branch, a tag or a pull request of the mirror still hold this commit? A branch deleted once its pull request is merged
// is held by refs/pull/<number>/head, even after a squash. A commit the mirror no longer has is held by nothing (git cat-file:
// exit 1 without a word). null: git could not say (stopped, a pack it cannot read...).
async function held(config, dir, sha, signal) {
  const git = async (...args) => {
    const r = await run('git', ['-C', dir, ...args], { env: gitEnv(config), signal });
    if (signal?.aborted) throw new Error('stopping');
    return r;
  };
  const there = await git('cat-file', '-e', sha);
  if (there.code !== 0) return there.code === 1 && !there.out.trim() ? false : null;
  const r = await git('for-each-ref', '--count=1', '--format=%(refname)', '--contains', sha);
  return r.code === 0 ? r.out.trim() !== '' : null;
}

// `before`: what the last good check saw (an entry of `repositories`), or undefined the first time. `view`: what GitHub has now,
// which the mirror was just checked to equal. A list the repository turned off is not a deletion: its last content is kept.
export async function compareSeen({ config, outDir, repo, before, view, signal }) {
  const { items } = view;
  const list = (kind) => (items.off?.includes(kind) && before ? before[kind] : [...items[kind]]);
  const after = { fullName: repo.full_name, heads: [...view.heads], tags: [...view.tags], issues: list('issues'), pulls: list('pulls'), releases: list('releases') };
  const gone = [];
  if (!before) return { after, gone };
  const dir = mirrorDir(outDir, repo.name);
  // A branch that moved on, or was deleted after its merge, loses nothing: only commits held by nothing are said.
  for (const [ref, sha] of before.heads) {
    const now = view.heads.get(ref);
    if (now === sha) continue;
    const kept = await held(config, dir, sha, signal);
    if (kept === null) after.heads.push([ref, sha]); // asked again the next night, beside the commit the branch is at now
    else if (!kept) gone.push({ kind: 'branches', name: ref.replace('refs/heads/', ''), sha, moved: now !== undefined });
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
