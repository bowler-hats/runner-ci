// The nightly pass and the monthly restore test of the backup, against a fake GitHub, a fake restic and real git mirrors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setup, tmp, makeMirror, fakeCopy, git } from './backup-fake.mjs';
import { shortHash } from '../images/backup/scrub.mjs';
import { nightlyDue, restoreDue } from '../images/backup/schedule.mjs';

const template = join(tmp(), 'tpl.git');
const refs = makeMirror(template);
const repo = (name, extra = {}) => ({ name, issues: 2, pulls: 1, releases: 1, refs, ...extra });

test('listing: every page of the installation, and a repository created later enters the next night by itself', async () => {
  const repos = Array.from({ length: 150 }, (_, i) => repo(`r${i}`, { issues: 0, pulls: 0, releases: 0 }));
  const copied = [];
  const night = (list) => setup({ repos: list, env: { BACKUP_OFFSITE: 'external', RESTIC_REPOSITORY: '' }, copy: async (a) => { copied.push(a.name); return { code: 1, out: 'stop' }; } }).backup.nightly();
  await night(repos);
  assert.equal(copied.length, 150, 'two pages of the list (100 + 50)');
  copied.length = 0;
  await night([...repos, repo('brand-new')]);
  assert.equal(copied.length, 151);
  assert.ok(copied.includes('brand-new'), 'a new repository needs no setting');
});

test('night: copy, checks, restic init only when absent, backup of the dump, no forget or prune, three signals', async () => {
  const repos = [repo('alpha'), repo('beta', { issues: 0, pulls: 0, releases: 0 })];
  const copyRepos = fakeCopy(template, repos);
  const x = setup({ repos, restic: { repo: false }, copy: copyRepos });
  const summary = await x.backup.nightly();
  assert.equal(summary.ok, true, JSON.stringify(summary.failures));
  const subs = x.restic.commands.map((c) => c.args[0]);
  assert.deepEqual(subs, ['cat', 'init', 'backup', 'snapshots'], 'initialised because `cat config` said there is no repository');
  assert.ok(!subs.some((s) => s === 'forget' || s === 'prune'), 'never forget nor prune');
  const backupCmd = x.restic.commands.find((c) => c.args[0] === 'backup');
  assert.deepEqual(backupCmd.args.slice(0, 5), ['backup', x.dump, '--host', 'runner-ci-backup', '--tag']);
  assert.equal(backupCmd.env.RESTIC_PASSWORD, 'correct horse battery', 'the password goes by the environment');
  assert.ok(!backupCmd.args.join(' ').includes('correct horse'), 'never on the command line');
  assert.deepEqual(x.pings().map((p) => `${p.slug}:${p.kind}`), ['backup:start', 'backup:ok', 'backup-attachments:ok']);
  // A second night finds the repository: no init.
  x.restic.commands.length = 0;
  x.state.lastPassDay = null;
  await x.backup.nightly();
  assert.deepEqual(x.restic.commands.map((c) => c.args[0]), ['cat', 'backup', 'snapshots']);
});

test('night: a copy that differs from GitHub fails the pass with the counts, and no repository name leaves', async () => {
  const world = [repo('secret-project'), repo('fine')];
  const x = setup({ repos: [{ ...world[0], issues: 5 }, world[1]], restic: { repo: true }, copy: fakeCopy(template, world) }); // API says 5 issues, the copy has 2
  const summary = await x.backup.nightly();
  assert.equal(summary.ok, false);
  const id = `repo-${shortHash('org/secret-project')}`;
  assert.deepEqual(summary.failures.map((f) => f.repo), [id]);
  assert.match(summary.failures[0].text, /issues 2 in the copy, 5 on GitHub/);
  const fail = x.pings().find((p) => p.kind === 'fail');
  assert.equal(fail.slug, 'backup');
  assert.match(fail.body, /issues 2 in the copy, 5 on GitHub/);
  for (const text of [...x.lines, ...x.pings().map((p) => p.body ?? ''), JSON.stringify(x.backup.status())]) {
    assert.doesNotMatch(text, /secret-project|fine/, 'no repository name in a log line, a ping body or the status');
  }
  assert.ok(x.lines.some((l) => l.includes(id)), 'the short hash stands for it');
});

test('night: the installation token github-backup leaves in a mirror\'s remote is removed before the checks and the off-site copy', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  const config = git(join(x.outDir, 'repositories', 'a', 'repository'), 'config', 'remote.origin.url');
  assert.equal(config, 'https://github.com/org/a.git');
});

test('night: branches and tags compared to the API (refs/pull/* ignored); a moved branch is a failure', async () => {
  const world = [repo('a')];
  const ok = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  assert.equal((await ok.backup.nightly()).ok, true, 'the mirror holds refs/pull/1/head, the API does not list it: still equal');
  const moved = setup({ repos: [repo('a', { refs: { ...refs, 'refs/heads/main': 'f'.repeat(40) } })], restic: { repo: true }, copy: fakeCopy(template, world) });
  const s = await moved.backup.nightly();
  assert.equal(s.ok, false);
  assert.match(s.failures[0].text, /branches and tags differ: 0 missing, 0 extra, 1 moved/);
});

test('night: a corrupt mirror fails git fsck --full', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, restic: { repo: true }, copy: async (a) => {
    const r = await fakeCopy(template, world)(a);
    for (const f of readdirSync(join(a.outDir, 'repositories', 'a', 'repository', 'objects'))) if (/^[0-9a-f]{2}$/.test(f)) { const d = join(a.outDir, 'repositories', 'a', 'repository', 'objects', f); for (const o of readdirSync(d)) writeFileSync(join(d, o), 'garbage'); }
    return r;
  } });
  const s = await x.backup.nightly();
  assert.equal(s.ok, false);
  assert.ok(s.failures.some((f) => /git fsck failed/.test(f.text)));
});

test('night: an empty repository has no mirror and that is right; a missing mirror of a repository with branches is not', async () => {
  const world = [repo('empty', { refs: {}, issues: 0, pulls: 0, releases: 0 })];
  const x = setup({ repos: world, restic: { repo: true }, copy: async () => ({ code: 0, out: '' }) });
  assert.equal((await x.backup.nightly()).ok, true);
  const y = setup({ repos: [repo('full')], restic: { repo: true }, copy: async () => ({ code: 0, out: '' }) });
  assert.match((await y.backup.nightly()).failures[0].text, /no mirror/);
});

test('attachments: one failure signal per new missed attachment, a success after, never twice for the same one', async () => {
  const world = [repo('a')];
  const attachments = { a: ['https://github.com/user-attachments/files/1/x.pdf'] };
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { attachments }) });
  await x.backup.nightly();
  const first = x.pings().filter((p) => p.slug === 'backup-attachments');
  assert.deepEqual(first.map((p) => p.kind), ['fail']);
  assert.match(first[0].body, /^1 new attachment/);
  assert.ok(!/x\.pdf|github\.com/.test(first[0].body), 'a count only: no URL, no name');
  x.state.lastPassDay = null;
  await x.backup.nightly(); // second night, same attachment
  assert.deepEqual(x.pings().filter((p) => p.slug === 'backup-attachments').map((p) => p.kind), ['fail', 'ok'], 'no second alert');
  // A new one is reported (once) on its own.
  attachments.a = [...attachments.a, 'https://github.com/user-attachments/files/2/y.pdf'];
  x.state.lastPassDay = null;
  await x.backup.nightly();
  assert.deepEqual(x.pings().filter((p) => p.slug === 'backup-attachments').map((p) => p.kind), ['fail', 'ok', 'fail']);
  assert.match(x.pings().filter((p) => p.slug === 'backup-attachments').at(-1).body, /^1 new attachment/);
});

test('no off-site repository: the dump is made and the signal is a failure with the cause; BACKUP_OFFSITE=external passes without restic', async () => {
  const world = [repo('a')];
  const none = setup({ repos: world, env: { RESTIC_REPOSITORY: '' }, copy: fakeCopy(template, world) });
  const s = await none.backup.nightly();
  assert.equal(s.ok, false);
  assert.ok(existsSync(join(none.outDir, 'repositories', 'a', 'repository')), 'the local dump ran');
  const f = none.pings().find((p) => p.kind === 'fail');
  assert.match(f.body, /^no off-site repository set/);
  assert.equal(none.restic.commands.length, 0);
  const ext = setup({ repos: world, env: { RESTIC_REPOSITORY: '', BACKUP_OFFSITE: 'external' }, copy: fakeCopy(template, world) });
  const e = await ext.backup.nightly();
  assert.equal(e.ok, true);
  assert.match(e.offsite, /external: not verified by this stack/);
  assert.equal(ext.restic.commands.length, 0);
});

test('github-backup failure: the pass fails, the other repositories are still copied and pushed', async () => {
  const world = [repo('a'), repo('b')];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { exit: { a: 3 } }) });
  const s = await x.backup.nightly();
  assert.equal(s.ok, false);
  assert.equal(s.failures.length, 1);
  assert.match(s.failures[0].text, /github-backup exit 3/);
  assert.ok(existsSync(join(x.outDir, 'repositories', 'b')));
  assert.ok(x.restic.commands.some((c) => c.args[0] === 'backup'), 'a partial copy is still pushed');
});

test('the App is not installed: a failure with that cause, nothing copied', async () => {
  const x = setup({ repos: [], installed: false, restic: { repo: true } });
  const s = await x.backup.nightly();
  assert.equal(s.ok, false);
  assert.match(s.failures[0].text, /not installed/);
  assert.equal(x.pings().filter((p) => p.slug === 'backup-attachments').length, 0);
});

test('logs, pings and status never hold the key, a token or the password, even when a tool prints them', async () => {
  const world = [repo('a')];
  const key = `-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxyz\n-----END RSA PRIVATE KEY-----`;
  const noisy = async () => ({ code: 1, out: `fatal: https://x-access-token:ghs_${'Z'.repeat(36)}@github.com/org/a.git ${key} password correct horse battery rest:https://u:hunter2pw@h/r` });
  const x = setup({ repos: world, restic: { repo: true }, copy: noisy });
  await x.backup.nightly();
  const all = [...x.lines, ...x.pings().map((p) => p.body ?? ''), JSON.stringify(x.backup.status())].join('\n');
  for (const secret of ['ghs_ZZZZ', 'MIIEowIBAAKCAQEAxyz', 'correct horse battery', 'hunter2pw', 'ping-ping-ping', 'PINGKEY12345']) assert.ok(!all.includes(secret), `${secret} leaked`);
  assert.ok(!x.pings().some((p) => /PINGKEY/.test(p.slug)));
});

// Restore test.
const snapshotOf = (world) => {
  const dir = join(tmp('snap-'), 'github');
  for (const r of world) {
    const d = join(dir, 'repositories', r.name);
    mkdirSync(d, { recursive: true });
    cpSync(template, join(d, 'repository'), { recursive: true });
    for (const [kind, n] of [['issues', r.issues], ['pulls', r.pulls], ['releases', r.releases]]) {
      mkdirSync(join(d, kind), { recursive: true });
      for (let i = 1; i <= n; i++) writeFileSync(join(d, kind, `${kind === 'releases' ? `v${i}` : i}.json`), '{}');
    }
  }
  return dir;
};

test('restore test: restores the latest snapshot of RESTIC_REPOSITORY, never the local dump, checks it and empties its folder', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, restic: { repo: true, snapshot: snapshotOf(world) } });
  // The local dump is deliberately wrong: the test must not look at it.
  mkdirSync(join(x.outDir, 'repositories', 'a'), { recursive: true });
  const s = await x.backup.restoreTest();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  const restore = x.restic.commands.find((c) => c.args[0] === 'restore');
  assert.deepEqual(restore.args.slice(0, 2), ['restore', 'latest']);
  assert.equal(restore.env.RESTIC_REPOSITORY, '/restic');
  assert.ok(!restore.args.includes(x.dump), 'the dump is not the source');
  assert.equal(s.checked, 1);
  assert.match(s.source, /^restic snapshot abc12345/);
  assert.ok(!existsSync(join(x.data, 'restore-test')) || readdirSync(join(x.data, 'restore-test')).length === 0, 'restore folder emptied after');
  assert.deepEqual(x.pings().map((p) => `${p.slug}:${p.kind}`), ['backup-restore:start', 'backup-restore:ok']);
  assert.ok(!x.restic.commands.some((c) => ['forget', 'prune'].includes(c.args[0])));
});

test('restore test: a restored copy that differs from GitHub fails, with the counts', async () => {
  const world = [repo('a')];
  const x = setup({ repos: [{ ...world[0], pulls: 4 }], restic: { repo: true, snapshot: snapshotOf(world) } });
  const s = await x.backup.restoreTest();
  assert.equal(s.ok, false);
  assert.match(s.failures[0].text, /pulls 1 in the copy, 4 on GitHub/);
  assert.equal(x.pings().at(-1).kind, 'fail');
  assert.equal(x.pings().at(-1).slug, 'backup-restore');
});

test('restore test: a repository created after the snapshot is not expected in it; one created before and missing is a failure', async () => {
  const old = repo('old');
  const fresh = repo('fresh', { created_at: '2026-12-11T09:00:00Z' });
  const x = setup({ repos: [old, fresh], restic: { repo: true, snapshot: snapshotOf([old]) } });
  assert.equal((await x.backup.restoreTest()).ok, true);
  const gone = repo('gone', { created_at: '2020-01-01T00:00:00Z' });
  const y = setup({ repos: [old, gone], restic: { repo: true, snapshot: snapshotOf([old]) } });
  const s = await y.backup.restoreTest();
  assert.equal(s.ok, false);
  assert.match(s.failures[0].text, /not in the restored copy/);
});

test('restore test: no restic repository and BACKUP_OFFSITE=external tests the local dump and says so; neither is a failure with the cause', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, env: { RESTIC_REPOSITORY: '', BACKUP_OFFSITE: 'external' }, copy: fakeCopy(template, world) });
  await x.backup.nightly();
  const s = await x.backup.restoreTest();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  const ping = x.pings().filter((p) => p.slug === 'backup-restore').at(-1);
  assert.match(ping.body, /local dump \(the off-site copy is external and not verified by this stack\)/);
  assert.equal(x.restic.commands.length, 0);
  assert.ok(existsSync(join(x.outDir, 'repositories', 'a')), 'the local dump is left alone');
  const none = setup({ repos: world, env: { RESTIC_REPOSITORY: '' } });
  assert.match((await none.backup.restoreTest()).failures[0].text, /no off-site repository set/);
});

test('restore test: an empty restic repository (no snapshot yet) is a failure with that cause', async () => {
  const x = setup({ repos: [repo('a')], restic: { repo: true } });
  assert.match((await x.backup.restoreTest()).failures[0].text, /no snapshot yet/);
});

test('a failed night is tried again: only a log signal until the last attempt, then the failure; a success on a retry is a success', async () => {
  const world = [repo('a')];
  let down = 5; // the copy fails while down > 0
  const copy = fakeCopy(template, world);
  const flaky = async (a, s) => (down-- > 0 ? { code: 1, out: 'GitHub unavailable' } : copy(a, s));
  let t = new Date('2026-12-11T02:30:00Z');
  const x = setup({ repos: world, restic: { repo: true }, copy: flaky, attempts: 3, clock: () => t });
  const kinds = () => x.pings().filter((p) => p.slug === 'backup').map((p) => p.kind);
  await x.backup.nightly();
  assert.deepEqual(kinds(), ['start', 'log'], 'first failure: no alarm');
  assert.equal(x.state.retryAt, '2026-12-11T03:00:00.000Z', 'tried again 30 minutes later');
  assert.equal(nightlyDue(new Date('2026-12-11T02:59:00Z'), '02:30', x.state.lastPassDay, x.state.retryAt), false);
  assert.equal(nightlyDue(new Date('2026-12-11T03:00:00Z'), '02:30', x.state.lastPassDay, x.state.retryAt), true);
  assert.equal(restoreDue(new Date('2026-12-11T03:00:00Z'), 1, '2026-11', x.state.lastPassDay, x.state.retryAt), false, 'no restore test while a retry is pending');
  t = new Date('2026-12-11T03:00:00Z');
  await x.backup.nightly();
  t = new Date('2026-12-11T03:30:00Z');
  const third = await x.backup.nightly();
  assert.equal(third.attempt, 3);
  assert.deepEqual(kinds(), ['start', 'log', 'start', 'log', 'start', 'fail'], 'reported as failed at the third attempt only');
  assert.equal(x.state.retryAt, null);
  assert.match(x.pings().at(-2).body, /GitHub unavailable/);
  // Next night: attempt 1 again; it fails, then the retry succeeds.
  down = 1;
  t = new Date('2026-12-12T02:30:00Z');
  assert.equal((await x.backup.nightly()).attempt, 1);
  t = new Date('2026-12-12T03:00:00Z');
  const ok = await x.backup.nightly();
  assert.equal(ok.ok, true);
  assert.equal(ok.attempt, 2);
  assert.deepEqual(kinds().slice(6), ['start', 'log', 'start', 'ok']);
  assert.equal(x.state.retryAt, null);
});
