// The checks of a copy of one repository: the mirror is sound (git fsck), its branches and tags are GitHub's, every issue, pull
// request and release GitHub has is in it, each of their files holds its item, and every release file is there whole.
import { existsSync, rmSync } from 'node:fs';
import { run, tail } from './proc.mjs';
import { gitEnv, mirrorDir, dumpItems, unreadableItems, assetPath, sizeOf } from './mirror.mjs';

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

// dump and api: { issues, pulls, releases } as Sets of names. What GitHub has and the copy lacks is a failure. What the copy has
// and GitHub no longer has (an issue deleted or transferred, a release deleted) is kept, as a backup should: counted, not a failure.
export function compareItems(dump, api) {
  const missing = [];
  const kept = {};
  for (const k of ['issues', 'pulls', 'releases']) {
    const lack = [...api[k]].filter((x) => !dump[k].has(x)).length;
    if (lack) missing.push(`${lack} ${k}`);
    const extra = api.off?.includes(k) ? 0 : [...dump[k]].filter((x) => !api[k].has(x)).length; // a list turned off says nothing
    if (extra) kept[k] = extra;
  }
  return { ok: !missing.length, missing, kept };
}

// Release files: each one GitHub lists is in the copy with its size. A file of another size (a download cut short, which the tool
// would never fetch again since it exists) is removed when `repair` is set, so that the next run of the tool fetches it whole.
export function checkAssets(outDir, name, assets, { repair = false } = {}) {
  let absent = 0;
  let wrong = 0;
  for (const a of assets) {
    const path = assetPath(outDir, name, a);
    const size = sizeOf(path);
    if (size === null) absent++;
    else if (typeof a.size === 'number' && size !== a.size) {
      wrong++;
      if (repair) rmSync(path, { force: true });
    }
  }
  const problems = [];
  if (absent) problems.push(`${absent} release file(s) missing from the copy`);
  if (wrong) problems.push(`${wrong} release file(s) of the wrong size${repair ? ' (removed: fetched again by the next run)' : ''}`);
  return problems;
}

// bad: unreadableItems. Numbers of issues and pull requests are given (the first ones), never the tag of a release.
export function unreadableText(bad) {
  const some = (l) => `#${l.slice(0, 5).join(', #')}${l.length > 5 ? '...' : ''}`;
  const parts = Object.entries(bad).filter(([, l]) => l.length).map(([k, l]) => `${l.length} ${k}${k === 'releases' ? '' : ` (${some(l)})`}`);
  return parts.length ? [`empty or unreadable in the copy: ${parts.join(', ')}`] : [];
}

export async function mirrorRefs(config, dir, signal) {
  const r = await run('git', ['-C', dir, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/tags'], { env: gitEnv(config), signal });
  if (r.code !== 0) throw new Error(`git for-each-ref failed (${tail(r.out, 1)})`);
  return new Map(r.out.split('\n').filter(Boolean).map((l) => l.split(' ').reverse()));
}

// The mirror alone is sound (git fsck): for a copy that no pass checked against GitHub (its copy failed that night).
export async function checkMirror({ config, outDir, name, signal }) {
  const dir = mirrorDir(outDir, name);
  if (!existsSync(dir)) return [];
  const fsck = await run('git', ['-C', dir, 'fsck', '--full', '--no-dangling'], { env: gitEnv(config), signal });
  return fsck.code !== 0 ? [`git fsck failed (${tail(fsck.out, 2)})`] : [];
}

// Verdict for one repository: { ok, problems: [short texts without any name], kept }. `api`: { heads, tags (Maps), items
// (apiItems) }. An empty repository (nothing on GitHub) has no mirror, and that is right. `repair`: see checkAssets.
export async function checkRepository({ config, outDir, name, api, signal, repair = false }) {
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
  const dump = dumpItems(outDir, name);
  const items = compareItems(dump, api.items);
  if (!items.ok) problems.push(`missing from the copy: ${items.missing.join(', ')}`);
  problems.push(...unreadableText(await unreadableItems(outDir, name, dump)));
  problems.push(...checkAssets(outDir, name, api.items.assets, { repair }));
  return { ok: !problems.length, problems, kept: items.kept };
}
