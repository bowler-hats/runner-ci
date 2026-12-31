// tools/backup-check.py: the check of a copy brought back from elsewhere, against the record the pass writes (toRecord).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { RECORD, toRecord } from '../images/backup/pass.mjs';
import { itemFile, tmp, git, makeMirror } from './backup-fake.mjs';

const script = new URL('../tools/backup-check.py', import.meta.url).pathname;
const python = execFileSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim();
const check = (args, env = process.env) => spawnSync(python, [script, ...args], { encoding: 'utf8', env });

// A dump as the pass leaves it: github/repositories/<name>/{repository, issues, pulls, releases}, and the record.
function dump() {
  const root = tmp('backup-check-');
  const out = join(root, 'github');
  const repo = join(out, 'repositories', 'tool');
  const refs = makeMirror(join(repo, 'repository'));
  mkdirSync(join(repo, 'issues'), { recursive: true });
  mkdirSync(join(repo, 'pulls'));
  mkdirSync(join(repo, 'releases', 'v1'), { recursive: true });
  for (const f of ['issues/2.json', 'issues/3.json', 'pulls/1.json', 'pulls/4.json', 'releases/v1.json', 'releases/v2.json']) writeFileSync(join(repo, f), itemFile(f.split('/')[0], f.split('/')[1].replace('.json', '')));
  writeFileSync(join(repo, 'releases', 'v1', 'tool.tgz'), 'abc');
  writeFileSync(join(repo, 'releases', 'v1', 'notes.txt'), 'n');
  const kept = (p) => new Map(Object.entries(refs).filter(([r]) => r.startsWith(p)));
  const view = { heads: kept('refs/heads/'), tags: kept('refs/tags/'),
    items: { issues: new Set(['2', '3']), pulls: new Set(['1', '4']), releases: new Set(['v1', 'v2']),
      assets: [{ release: 'v1', name: 'tool.tgz', size: 3 }, { release: 'v1', name: 'notes.txt', size: 1 }] } };
  const record = { at: '2026-12-16T00:00:24.195Z', repositories: { tool: toRecord({ full_name: 'org/tool' }, view) } };
  writeFileSync(join(out, RECORD), `${JSON.stringify(record)}\n`);
  return { root, out, repo, mirror: join(repo, 'repository'), record };
}
const rewrite = (out, record) => writeFileSync(join(out, RECORD), JSON.stringify(record));

test('a whole copy passes, from the dump folder or its github/ folder', () => {
  const { root, out } = dump();
  for (const folder of [root, out]) {
    const r = check([folder]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /pass of 2026-12-16T00:00:24\.195Z: 1 repositories/);
    assert.match(r.stdout, /^ok {3}org\/tool$/m);
    assert.match(r.stdout, /Whole: all 1 repositories\./);
  }
});

test('an item whose file is empty, cut short or another item\'s is a damage, kept ones included', () => {
  const { root, repo } = dump();
  writeFileSync(join(repo, 'issues', '2.json'), '{}');
  writeFileSync(join(repo, 'issues', '9.json'), ''); // gone from GitHub, kept in the copy
  writeFileSync(join(repo, 'pulls', '4.json'), itemFile('pulls', 1));
  writeFileSync(join(repo, 'releases', 'v2.json'), '{"tag_name": "v2"');
  writeFileSync(join(repo, 'releases', 'app__v3.json'), itemFile('releases', 'app/v3')); // a sound one
  const r = check([root]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^FAIL org\/tool: empty or unreadable in the copy: 2 issues \(#2, #9\), 1 pulls \(#4\), 1 releases \(v2\)$/m);
});

test('each kind of damage is found and counted', () => {
  const { root, repo, mirror } = dump();
  git(mirror, 'tag', 'extra', 'refs/heads/main');
  git(mirror, 'tag', '-d', 'v1');
  const moved = git(mirror, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'two');
  git(mirror, 'update-ref', 'refs/heads/main', moved);
  for (const f of ['issues/3.json', 'pulls/4.json', 'releases/v2.json', 'releases/v1/notes.txt']) rmSync(join(repo, f));
  writeFileSync(join(repo, 'releases', 'v1', 'tool.tgz'), 'ab');
  const r = check([root]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^FAIL org\/tool: branches and tags differ: 1 missing, 1 extra, 1 moved; missing from the copy: 1 issues, 1 pulls, 1 releases; 1 release file\(s\) missing from the copy; 1 release file\(s\) of the wrong size$/m);
  assert.match(r.stdout, /Whole: 0 of 1 repositories\./);
});

test('a lost mirror, a lost repository, a mirror without its empty folders', () => {
  const a = dump();
  rmSync(a.mirror, { recursive: true });
  assert.match(check([a.root]).stdout, /^FAIL org\/tool: no mirror of its branches and tags$/m);
  rmSync(a.repo, { recursive: true });
  assert.match(check([a.root]).stdout, /^FAIL org\/tool: not in the restored copy$/m);
  a.record.repositories.tool = toRecord({ full_name: 'org/tool' }, { heads: new Map(), tags: new Map(), items: { issues: new Set(), pulls: new Set(), releases: new Set(), assets: [] } });
  rewrite(a.out, a.record);
  assert.equal(check([a.root]).status, 0); // an empty repository: nothing to copy
  const b = dump();
  rmSync(join(b.mirror, 'refs'), { recursive: true });
  assert.match(check([b.root]).stdout, /^FAIL org\/tool: the mirror lacks its folder\(s\) refs: the tool that copied it drops empty folders/m);
});

test('a corrupt object fails git fsck; a copied repository the record lacks gets git fsck alone', () => {
  const corrupt = (mirror) => {
    const objects = join(mirror, 'objects');
    const dir = readdirSync(objects).find((d) => /^[0-9a-f]{2}$/.test(d));
    const file = join(objects, dir, readdirSync(join(objects, dir))[0]);
    rmSync(file, { force: true });
    writeFileSync(file, 'not an object');
  };
  const { root, out, mirror } = dump();
  corrupt(mirror);
  const other = join(out, 'repositories', 'other', 'repository');
  makeMirror(other);
  let r = check([root]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^FAIL org\/tool: git fsck failed/m);
  assert.match(r.stdout, /^ok {3}other \(not in the record: git fsck only\)$/m);
  assert.match(r.stdout, /Whole: 1 of 2 repositories\./);
  corrupt(other);
  r = check([root]);
  assert.match(r.stdout, /^FAIL other \(not in the record: git fsck only\): git fsck failed/m);
  assert.match(r.stdout, /Whole: 0 of 2 repositories\./);
});

test('what cannot be checked: no record, a record of another form, no git', () => {
  let r = check([tmp('backup-check-empty-')]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /no readable record \(checked\.json\).*pick a backup version made after the end of a pass/);
  assert.equal(check([]).status, 2);
  const { root, out, record } = dump();
  for (const bad of [null, { repositories: [] }, { repositories: { tool: [] } }]) {
    rewrite(out, bad);
    r = check([root]);
    assert.equal(r.status, 2, `${JSON.stringify(bad)}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stderr, '');
  }
  rewrite(out, record);
  r = check([root], { PATH: tmp('backup-check-nogit-') });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /git is not installed \(on a Mac: xcode-select --install\)/);
});
