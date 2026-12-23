// The copy of the settings and rulesets (images/backup/configuration.mjs), through whole passes against a fake GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { setup, tmp, makeMirror, fakeCopy, ORG_RULES } from './backup-fake.mjs';
import { shortHash } from '../images/backup/scrub.mjs';
import { statusPage } from '../images/backup/pages.mjs';
import { PERMISSIONS } from '../images/backup/settings.mjs';

const template = join(tmp(), 'tpl.git');
const refs = makeMirror(template);
const repo = (name, extra = {}) => ({ name, refs, ...extra });
const external = { BACKUP_OFFSITE: 'external', RESTIC_REPOSITORY: '' };
const own = { id: 5, name: 'signed', target: 'branch', source_type: 'Repository', source: 'org/alpha', enforcement: 'active', conditions: {}, rules: [{ type: 'required_signatures' }], bypass_actors: [] };
const night = (repos, more = {}) => setup({ repos, env: external, copy: fakeCopy(template, repos), ...more });
const read = (x, ...path) => JSON.parse(readFileSync(join(x.outDir, ...path), 'utf8'));
const json = (status, body) => new Response(JSON.stringify(body), { status });

test('settings: one file per repository, the organization\'s rulesets once each with their repositories, nothing volatile and no token', async () => {
  const repos = [repo('beta', { settings: { topics: ['x'], custom_properties: { class: 'trial' } } }), repo('alpha', { rulesets: [11, 5] }), repo('gamma', { rulesets: [] })];
  const x = night(repos, { rulesets: [...ORG_RULES, own] });
  const s = await x.backup.nightly();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  const alpha = read(x, 'repositories', 'alpha', 'settings.json');
  assert.deepEqual(alpha.rulesets, [own], 'its own ruleset whole, without addresses');
  assert.deepEqual(alpha.organizationRulesets, [{ id: 11, name: 'pr-required' }]);
  assert.equal(alpha.merge.squash_merge_commit_title, 'PR_TITLE');
  assert.equal(alpha.merge.allow_merge_commit, false);
  assert.deepEqual(alpha.notReadable, []);
  const beta = read(x, 'repositories', 'beta', 'settings.json').repository;
  assert.deepEqual([beta.topics, beta.custom_properties, beta.default_branch], [['x'], { class: 'trial' }, 'main']);
  const org = read(x, 'organization-rulesets.json').rulesets;
  assert.deepEqual(org, [{ ...ORG_RULES[0], notReadable: ['bypass_actors'], repositories: ['alpha', 'beta'] }]);
  assert.equal(x.net.calls.filter((c) => /\/rulesets\/11$/.test(c.path)).length, 1, 'read once in the pass');
  const files = ['alpha', 'beta', 'gamma'].map((n) => join(x.outDir, 'repositories', n, 'settings.json')).concat(join(x.outDir, 'organization-rulesets.json'));
  const before = files.map((f) => readFileSync(f, 'utf8'));
  assert.doesNotMatch(before.join(''), /CLONETOKEN|ghs_|pushed_at|stargazers|_links|node_id/);
  await x.backup.nightly();
  assert.deepEqual(files.map((f) => readFileSync(f, 'utf8')), before, 'a second night without a change writes the same files');
});

test('settings: read with the permissions the App already has, GraphQL only when REST does not show the merge settings', async () => {
  assert.deepEqual(PERMISSIONS, { contents: 'read', issues: 'read', pull_requests: 'read', discussions: 'read', metadata: 'read' });
  const repos = [repo('a', { settings: { allow_squash_merge: false, allow_merge_commit: true } })];
  const x = night(repos);
  assert.equal((await x.backup.nightly()).ok, true);
  assert.deepEqual(read(x, 'repositories', 'a', 'settings.json').merge, { allow_squash_merge: false, allow_merge_commit: true });
  assert.ok(!x.net.calls.some((c) => c.path === '/graphql'));
});

test('settings: what GitHub does not show is written in the file and counted in the signal and on the page, not a failure', async () => {
  const repos = [repo('hidden-one', { merge: false }), repo('hidden-two')];
  const x = night(repos, { fail: (path) => (path === '/repos/org/hidden-two/rulesets' ? json(403, { message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }) : undefined) });
  const s = await x.backup.nightly();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  assert.deepEqual(s.unread, { 'merge settings': 1, rulesets: 1 });
  const one = read(x, 'repositories', 'hidden-one', 'settings.json');
  assert.deepEqual([one.merge, one.notReadable], [null, ['merge settings']]);
  assert.deepEqual(read(x, 'repositories', 'hidden-two', 'settings.json').notReadable, ['rulesets']);
  const said = /settings GitHub does not show to the App: merge settings \(1 repositories\), rulesets \(1 repositories\)/i;
  assert.match(x.pings().find((p) => p.slug === 'backup' && p.kind === 'ok').body, said);
  assert.match(statusPage(x.backup.status()), said);
});

test('settings: a refused or failed read fails the pass with its cause, without a name; the copy goes on and the last files stay', async () => {
  const repos = [repo('secret-one'), repo('secret-two')];
  let broken = null;
  const x = night(repos, { fail: (path) => broken?.(path) });
  assert.equal((await x.backup.nightly()).ok, true);
  const org = readFileSync(join(x.outDir, 'organization-rulesets.json'), 'utf8');
  const id = `repo-${shortHash('org/secret-one')}`;
  for (const [cause, answer] of [
    [/^settings not copied: .*rulesets.*HTTP 403 Resource not accessible/, (p) => (p === '/repos/org/secret-one/rulesets' ? json(403, { message: 'Resource not accessible by integration' }) : undefined)],
    [/^settings not copied: .*HTTP 502/, (p) => (p === '/repos/org/secret-one' ? json(502, {}) : undefined)],
    [/^settings not copied: POST \/graphql: no merge settings in the answer/, (p) => (p === '/graphql' ? json(200, { errors: [{ message: 'Something went wrong' }] }) : undefined)],
  ]) {
    broken = answer;
    const s = await x.backup.nightly();
    assert.equal(s.ok, false);
    const mine = s.failures.filter((f) => f.repo === id);
    assert.equal(mine.length, 1, JSON.stringify(s.failures));
    assert.match(mine[0].text, cause);
    assert.equal(readFileSync(join(x.outDir, 'organization-rulesets.json'), 'utf8'), org, 'never replaced by a shorter one');
    assert.ok(existsSync(join(x.outDir, 'repositories', 'secret-two', 'repository')));
    assert.equal(read(x, 'checked.json').repositories['secret-one'].heads.length > 0, true, 'its content is still copied and checked');
    assert.equal(read(x, 'checked.json').organizationRulesets, undefined);
  }
  for (const text of [...x.lines, ...x.pings().map((p) => p.body ?? ''), JSON.stringify(x.backup.status())]) assert.doesNotMatch(text, /secret-(one|two)/);
});

test('settings: a copy that fails does not keep the settings out', async () => {
  const repos = [repo('a'), repo('b')];
  const x = night(repos, { copy: fakeCopy(template, repos, { exit: { a: 1 } }) });
  const s = await x.backup.nightly();
  assert.deepEqual(s.failures.map((f) => f.text.slice(0, 20)), ['github-backup exit 1']);
  assert.ok(existsSync(join(x.outDir, 'repositories', 'a', 'settings.json')));
  assert.deepEqual(read(x, 'organization-rulesets.json').rulesets[0].repositories, ['a', 'b']);
});

test('restore test and tools/backup-check.py: settings lost or changed after the pass fail; a record made before them still passes', async () => {
  const repos = [repo('a'), repo('empty', { refs: {} })];
  const x = night(repos, { copy: (a) => (a.name === 'empty' ? { code: 0, out: '' } : fakeCopy(template, repos)(a)) });
  const python = () => { try { return { code: 0, out: execFileSync('python3', ['tools/backup-check.py', x.outDir], { encoding: 'utf8' }) }; } catch (e) { return { code: e.status, out: e.stdout }; } };
  assert.equal((await x.backup.nightly()).ok, true);
  assert.equal((await x.backup.restoreTest()).ok, true);
  assert.deepEqual([python().code, /Whole: all 2 repositories\./.test(python().out)], [0, true]);
  const files = { settings: join(x.outDir, 'repositories', 'a', 'settings.json'), org: join(x.outDir, 'organization-rulesets.json') };
  const good = { settings: readFileSync(files.settings), org: readFileSync(files.org) };
  for (const [k, what] of [['settings', 'its settings'], ['org', 'the organization\'s rulesets']]) {
    for (const [damage, text] of [[() => writeFileSync(files[k], '{}'), `${what} differ from what the pass wrote`], [() => rmSync(files[k]), `${what} missing from the copy`]]) {
      damage();
      assert.deepEqual((await x.backup.restoreTest()).failures.map((f) => f.text), [text]);
      const p = python();
      assert.equal(p.code, 1);
      assert.ok(p.out.includes(text), p.out);
      writeFileSync(files[k], good[k]);
    }
  }
  rmSync(join(x.outDir, 'repositories', 'empty'), { recursive: true });
  assert.match((await x.backup.restoreTest()).failures[0].text, /not in the restored copy/);
  assert.equal(python().code, 1);
  // A record of an earlier version: no hash, nothing expected.
  const record = read(x, 'checked.json');
  delete record.organizationRulesets;
  for (const r of Object.values(record.repositories)) delete r.settings;
  writeFileSync(join(x.outDir, 'checked.json'), JSON.stringify(record));
  rmSync(files.org);
  rmSync(files.settings);
  assert.equal((await x.backup.restoreTest()).ok, true);
  assert.equal(python().code, 0);
});
