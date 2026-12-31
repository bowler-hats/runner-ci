// What the pass says of the items the copy holds badly, and of what disappeared from GitHub between two checks (images/backup/gone.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, statSync, cpSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setup, tmp, makeMirror, fakeCopy, git, itemFile } from './backup-fake.mjs';
import { statusPage } from '../images/backup/pages.mjs';
import { saveSeen, loadSeen, OLDER } from '../images/backup/gone.mjs';

const EXTERNAL = { BACKUP_OFFSITE: 'external', RESTIC_REPOSITORY: '' };
const refsOf = (dir) => Object.fromEntries(git(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').map((l) => l.split(' ')));
const commit = (dir, parent, text) => git(dir, 'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', text);
const later = (dir) => { const d = join(tmp(), 'later.git'); cpSync(dir, d, { recursive: true }); return d; };

// One stack over several nights: `world` and `mirror` are what GitHub and the copy become.
function nights({ world, mirror, ...opts }) {
  const box = { world, mirror, day: 0 };
  const x = setup({ repos: world, env: EXTERNAL, clock: () => new Date(Date.UTC(2026, 11, 1 + box.day, 3)), copy: (a) => fakeCopy(box.mirror, box.world)(a), ...opts });
  const night = async (list = box.world, dir = box.mirror) => {
    x.net.calls.length = 0;
    x.lines.length = 0;
    box.world.splice(0, box.world.length, ...list);
    box.mirror = dir;
    box.day++;
    return x.backup.nightly();
  };
  return { x, night, page: () => statusPage(x.backup.status(), x.backup.nameMap(), x.backup.gone()) };
}

test('an issue, a pull request or a release whose file is empty, cut short or another item\'s fails the pass, a kept one too', async () => {
  const mirror = join(tmp(), 'm.git');
  const refs = makeMirror(mirror);
  const world = [{ name: 'a', issueNumbers: [2, 3], pullNumbers: [1], tags: ['app/v1'], refs }];
  let damage = () => {};
  const x = setup({ repos: world, env: EXTERNAL, copy: async (a) => { const r = await fakeCopy(mirror, world)(a); damage(join(a.outDir, 'repositories', 'a')); return r; } });
  assert.equal((await x.backup.nightly()).ok, true, 'sound files, a tag with a slash included');
  for (const [file, content, said] of [
    ['issues/2.json', '{}', '1 issues (#2)'], ['issues/3.json', '', '1 issues (#3)'], ['issues/2.json', itemFile('issues', 3), '1 issues (#2)'],
    ['pulls/1.json', 'null', '1 pulls (#1)'], ['releases/app__v1.json', '{"tag_name":"app/v1"', '1 releases'], ['issues/9.json', '[]', '1 issues (#9)'],
  ]) {
    damage = (dir) => writeFileSync(join(dir, file), content);
    const s = await x.backup.nightly();
    assert.deepEqual(s.failures.map((f) => f.text), [`empty or unreadable in the copy: ${said}`], file);
    rmSync(join(x.outDir, 'repositories', 'a', file));
  }
});

test('what disappeared: branches whose commits nothing holds, tags, items, repositories; named on the page alone, never a failure', async () => {
  const one = join(tmp(), 'one.git');
  makeMirror(one);
  const main = git(one, 'rev-parse', 'main');
  const lost = commit(one, main, 'only on its branch');
  const merged = commit(one, main, 'squashed');
  const old = commit(one, main, 'before the rewrite');
  for (const [ref, sha] of [['heads/lost-work', lost], ['heads/merged', merged], ['pull/2/head', merged], ['heads/rewritten', old], ['tags/light', main]]) git(one, 'update-ref', `refs/${ref}`, sha);
  const before = [{ name: 'secret', issueNumbers: [3, 4], pullNumbers: [1, 2], tags: ['v1', 'v2'], refs: refsOf(one) }, { name: 'leaving', refs: refsOf(one) }];
  const { x, night, page } = nights({ world: before, mirror: one });
  const first = await night();
  assert.equal(first.ok, true, JSON.stringify(first.failures));
  assert.deepEqual(first.gone, {}, 'the first night only takes note');
  assert.equal(statSync(join(x.data, 'seen.json')).mode & 0o777, 0o600);
  assert.match(page(), /Disappeared from GitHub<\/h2>.*<p>nothing<\/p>/);

  const two = later(one);
  for (const ref of ['heads/lost-work', 'heads/merged', 'tags/light']) git(two, 'update-ref', '-d', `refs/${ref}`);
  git(two, 'update-ref', 'refs/heads/main', commit(two, main, 'main goes on'));
  git(two, 'update-ref', 'refs/heads/rewritten', commit(two, main, 'after the rewrite'));
  git(two, 'update-ref', 'refs/tags/v1', main);
  const second = await night([{ name: 'secret', issueNumbers: [3], pullNumbers: [1, 2], tags: ['v2'], refs: refsOf(two) }], two);
  assert.equal(second.ok, true, 'never a failure');
  assert.deepEqual(second.gone, { branches: 2, tags: 2, issues: 1, releases: 1, repositories: 1 });
  const said = 'disappeared from GitHub since the last check \\(named on the status page\\): 2 branches, 2 tags, 1 issues, 1 releases, 1 repositories';
  assert.match(x.pings().find((p) => p.slug === 'backup' && p.kind === 'ok').body, new RegExp(said));
  assert.ok(x.lines.some((l) => new RegExp(said).test(l)));
  for (const text of [...x.lines, ...x.pings().map((p) => p.body ?? ''), JSON.stringify(x.backup.status())]) assert.doesNotMatch(text, /secret|leaving|lost-work|rewritten|light/);
  const html = page();
  assert.ok(html.includes(`branch <code>lost-work</code>, was at <code>${lost.slice(0, 12)}</code>`));
  assert.ok(html.includes(`branch <code>rewritten</code> (rewritten), was at <code>${old.slice(0, 12)}</code>`));
  for (const s of ['tag <code>light</code>, was', 'tag <code>v1</code> (rewritten)', 'issue <code>#4</code>', 'release <code>v1</code>', 'org/leaving</a>: the whole repository']) assert.ok(html.includes(s), s);
  assert.ok(!html.includes('<code>merged</code>') && !html.includes('<code>main</code>'), 'held by its pull request, or moved on: nothing lost');

  const third = await night();
  assert.deepEqual(third.gone, {}, 'said once');
  assert.ok(page().includes('lost-work'), 'still on the page the nights after');
});

test('a branch deleted is still pushed back from the mirror by its commit (GUIDE.md, Outage procedure)', () => {
  const dir = join(tmp(), 'm.git');
  makeMirror(dir);
  const sha = commit(dir, 'main', 'lost');
  git(dir, 'update-ref', 'refs/heads/lost', sha);
  git(dir, 'update-ref', '-d', 'refs/heads/lost');
  const target = join(tmp(), 'github.git');
  git(dir, 'init', '-q', '--bare', target);
  git(dir, 'push', '-q', target, `${sha}:refs/heads/lost`);
  assert.equal(git(target, 'rev-parse', 'refs/heads/lost'), sha);
});

test('compared from one good check to the next: a failed night, a list turned off or an empty listing says nothing is gone', async () => {
  const mirror = join(tmp(), 'm.git');
  const refs = makeMirror(mirror);
  const full = { name: 'a', issueNumbers: [2, 3], refs };
  let broken = false;
  const world = [full];
  const { x, night } = nights({ world, mirror, copy: async (a) => (broken ? { code: 1, out: 'boom' } : fakeCopy(mirror, world)(a)) });
  await night();
  assert.deepEqual((await night([{ ...full, issueNumbers: [], has_issues: false }])).gone, {}, 'issues turned off are not deleted');
  assert.deepEqual((await night([])).gone, {}, 'a listing with no repository is a failure, not a deletion');
  broken = true;
  assert.deepEqual((await night([{ ...full, issueNumbers: [3] }])).gone, {});
  broken = false;
  assert.deepEqual((await night([{ ...full, issueNumbers: [3] }])).gone, { issues: 1 }, 'said once the repository is checked again');
  writeFileSync(join(x.data, 'seen.json'), 'not json');
  assert.deepEqual(loadSeen(x.data), { repositories: {}, gone: [] });
});

test('a retry gives the count of its whole night: what the failed attempt found is not lost', async () => {
  const mirror = join(tmp(), 'm.git');
  const refs = makeMirror(mirror);
  let failing = false;
  const world = [{ name: 'a', issueNumbers: [2, 3], refs }, { name: 'b', refs }];
  const x = setup({ repos: world, env: EXTERNAL, attempts: 3, copy: async (a) => (failing && a.name === 'b' ? { code: 1, out: 'boom' } : fakeCopy(mirror, world)(a)) });
  await x.backup.nightly();
  world[0] = { ...world[0], issueNumbers: [3] };
  failing = true;
  assert.deepEqual((await x.backup.nightly()).gone, { issues: 1 });
  failing = false;
  const retried = await x.backup.nightly();
  assert.deepEqual([retried.ok, retried.attempt, retried.gone], [true, 2, { issues: 1 }]);
  assert.equal(x.backup.gone().length, 1);
});

test('the file keeps every entry of the night and the last ones of the nights before', () => {
  const dir = tmp();
  const of = (night, n) => Array.from({ length: n }, (_, i) => ({ night, repo: 'org/a', kind: 'issues', name: String(i) }));
  saveSeen(dir, { repositories: {}, gone: [...of('2026-12-01', OLDER + 5), ...of('2026-12-02', OLDER + 7)] }, '2026-12-02');
  const { gone } = JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'));
  assert.deepEqual([gone.filter((g) => g.night === '2026-12-01').length, gone.filter((g) => g.night === '2026-12-02').length], [OLDER, OLDER + 7]);
  assert.ok(!existsSync(join(dir, 'seen.json.tmp')));
});
