// The checks of a copy of one repository: the mirror is sound (git fsck), its branches and tags are GitHub's, and the counts of
// issues, pull requests and releases are GitHub's. Pure comparisons apart from the two git calls.
import { existsSync } from 'node:fs';
import { run } from './proc.mjs';
import { tail } from './proc.mjs';
import { gitEnv, mirrorDir, dumpCounts } from './mirror.mjs';

// refs: Map ref name -> sha. Branches and tags only: the mirror also holds refs/pull/*, which are not compared.
export function compareRefs(mirror, api) {
  const kept = (m) => [...m].filter(([ref]) => ref.startsWith('refs/heads/') || ref.startsWith('refs/tags/'));
  const mine = new Map(kept(mirror));
  const theirs = new Map(kept(api));
  const missing = [...theirs.keys()].filter((r) => !mine.has(r)).length;
  const extra = [...mine.keys()].filter((r) => !theirs.has(r)).length;
  const changed = [...theirs].filter(([r, sha]) => mine.has(r) && mine.get(r) !== sha).length;
  return { missing, extra, changed, ok: !missing && !extra && !changed };
}

export function compareCounts(dump, api) {
  const diffs = Object.keys(api).filter((k) => dump[k] !== api[k]).map((k) => `${k} ${dump[k]} in the copy, ${api[k]} on GitHub`);
  return { ok: !diffs.length, diffs };
}

export async function mirrorRefs(config, dir, signal) {
  const r = await run('git', ['-C', dir, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/tags'], { env: gitEnv(config), signal });
  if (r.code !== 0) throw new Error(`git for-each-ref failed (${tail(r.out, 1)})`);
  return new Map(r.out.split('\n').filter(Boolean).map((l) => l.split(' ').reverse()));
}

// Verdict for one repository: { ok, problems: [short texts without any name] }. `api`: { heads, tags (Maps), counts }.
// An empty repository (nothing on GitHub) has no mirror, and that is right.
export async function checkRepository({ config, outDir, name, api, signal }) {
  const problems = [];
  const dir = mirrorDir(outDir, name);
  const apiRefs = new Map([...api.heads, ...api.tags]);
  if (!existsSync(dir)) {
    if (apiRefs.size) problems.push('no mirror of its branches and tags');
  } else {
    const fsck = await run('git', ['-C', dir, 'fsck', '--full', '--no-dangling'], { env: gitEnv(config), signal });
    if (fsck.code !== 0) problems.push(`git fsck failed (${tail(fsck.out, 2)})`);
    try {
      const refs = compareRefs(await mirrorRefs(config, dir, signal), apiRefs);
      if (!refs.ok) problems.push(`branches and tags differ: ${refs.missing} missing, ${refs.extra} extra, ${refs.changed} moved`);
    } catch (e) { problems.push(e.message); }
  }
  const counts = compareCounts(dumpCounts(outDir, name), api.counts);
  if (!counts.ok) problems.push(`counts differ: ${counts.diffs.join(', ')}`);
  return { ok: !problems.length, problems };
}
