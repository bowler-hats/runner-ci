// Units of the backup: settings, schedule, the App manifest, the options of github-backup, the checks, the scrubbing of logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../images/backup/settings.mjs';
import { nightlyDue, restoreDue, nextNightly, nextRestore } from '../images/backup/schedule.mjs';
import { manifest } from '../images/clock/app.mjs';
import { setupPage, statusPage } from '../images/backup/pages.mjs';
import { OPTIONS, args, gitEnv, dumpCounts, missedAttachments } from '../images/backup/mirror.mjs';
import { compareRefs, compareCounts, mirrorRefs, checkRepository } from '../images/backup/verify.mjs';
import { createScrubber, createBackupLogger, shortHash } from '../images/backup/scrub.mjs';
import { createOffsite } from '../images/backup/offsite.mjs';
import { pingUrl } from '../images/clock/healthchecks.mjs';
import { tmp, makeMirror } from './backup-fake.mjs';

const cfg = (env = {}) => readConfig({ BACKUP_ORG: 'org', ...env });

test('settings: defaults, and a bad value names its variable', () => {
  const c = cfg();
  assert.deepEqual([c.time, c.restoreDay, c.offsite, c.port, c.appName, c.hcSlug], ['02:30', 1, 'restic', 8788, 'org-backup', 'backup']);
  assert.throws(() => readConfig({}), /BACKUP_ORG/);
  for (const [name, value] of [['BACKUP_TIME', '2:30'], ['BACKUP_TIME', '24:00'], ['BACKUP_RESTORE_DAY', '31'], ['BACKUP_RESTORE_DAY', '0'], ['BACKUP_OFFSITE', 'maybe'], ['BACKUP_PORT', 'x'], ['BACKUP_APP_ID', 'abc'], ['BACKUP_HC_SLUG', 'A B']])
    assert.throws(() => cfg({ [name]: value }), new RegExp(name));
  assert.throws(() => cfg({ RESTIC_REPOSITORY: '/r' }), /RESTIC_PASSWORD/, 'a repository without its password');
  assert.deepEqual(cfg({ RESTIC_REPOSITORY: '/r', RESTIC_PASSWORD: 'pass', BACKUP_HC_PING_KEY: 'pingkey' }).secrets, ['pass', 'pingkey']);
});

test('schedule: nightly at BACKUP_TIME (UTC), caught up after a restart the same day, once a day', () => {
  const at = (s) => new Date(s);
  assert.equal(nightlyDue(at('2026-12-11T02:29:00Z'), '02:30', '2026-12-10'), false);
  assert.equal(nightlyDue(at('2026-12-11T02:30:00Z'), '02:30', '2026-12-10'), true);
  assert.equal(nightlyDue(at('2026-12-11T14:00:00Z'), '02:30', '2026-12-10'), true, 'container was down at 02:30');
  assert.equal(nightlyDue(at('2026-12-11T14:00:00Z'), '02:30', '2026-12-11'), false, 'already attempted today');
  assert.equal(nightlyDue(at('2026-12-11T14:00:00Z'), '02:30', null), true, 'first start');
  assert.equal(nextNightly(at('2026-12-11T14:00:00Z'), '02:30').toISOString(), '2026-12-12T02:30:00.000Z');
  assert.equal(nextNightly(at('2026-12-11T01:00:00Z'), '02:30').toISOString(), '2026-12-11T02:30:00.000Z');
});

test('schedule: monthly restore test on its day or later, once a month, after that day\'s pass', () => {
  const at = (s) => new Date(s);
  assert.equal(restoreDue(at('2026-12-01T03:00:00Z'), 1, '2026-11', '2026-12-01'), true);
  assert.equal(restoreDue(at('2026-12-01T03:00:00Z'), 1, '2026-11', '2026-11-30'), false, 'the night pass of the day comes first');
  assert.equal(restoreDue(at('2026-12-01T03:00:00Z'), 1, '2026-12', '2026-12-01'), false, 'done this month');
  assert.equal(restoreDue(at('2026-12-14T03:00:00Z'), 10, '2026-11', '2026-12-14'), true, 'late month: caught up');
  assert.equal(restoreDue(at('2026-12-09T03:00:00Z'), 10, '2026-11', '2026-12-09'), false, 'before its day');
  assert.equal(nextRestore(at('2026-12-11T00:00:00Z'), 1, '2026-12').toISOString().slice(0, 10), '2027-01-01');
});

test('App manifest: read-only contents, issues, pull requests, discussions and metadata; no webhook permission, no event, no write', () => {
  const m = manifest(cfg(), 'http://192.0.2.10:8788');
  assert.deepEqual(m.default_permissions, { contents: 'read', issues: 'read', pull_requests: 'read', discussions: 'read', metadata: 'read' });
  assert.ok(!('repository_hooks' in m.default_permissions) && !('organization_hooks' in m.default_permissions));
  assert.ok(Object.values(m.default_permissions).every((v) => v === 'read'));
  assert.deepEqual(m.default_events, []);
  assert.deepEqual(m.hook_attributes, { url: 'http://192.0.2.10:8788/unused', active: false });
  assert.equal(m.public, false);
  assert.equal(m.name, 'org-backup');
  assert.equal(m.redirect_url, 'http://192.0.2.10:8788/callback');
  const page = setupPage(cfg(), 'st4te', 'http://192.0.2.10:8788');
  assert.match(page, /action="https:\/\/github\.com\/organizations\/org\/settings\/apps\/new\?state=st4te"/);
  assert.doesNotMatch(page, /<script/i);
});

test('github-backup: options one by one, never --all nor --hooks; the key is a path, no token anywhere on the command line', () => {
  assert.ok(!OPTIONS.includes('--all') && !OPTIONS.includes('--hooks') && !OPTIONS.includes('--security-advisories'));
  for (const wanted of ['--bare', '--repositories', '--wikis', '--issues', '--issue-comments', '--issue-events', '--pulls', '--pull-comments', '--pull-reviews', '--pull-commits', '--pull-details', '--releases', '--assets', '--labels', '--milestones', '--discussions', '--attachments', '--lfs'])
    assert.ok(OPTIONS.includes(wanted), wanted);
  const a = args({ org: 'org', name: 'r', appId: 42, keyPath: '/data/app.pem', installationId: 7, outDir: '/dump/github' });
  assert.deepEqual(a.slice(0, 9), ['org', '--organization', '--app-id', '42', '--app-private-key', '/data/app.pem', '--app-installation-id', '7', '--output-directory']);
  assert.ok(a.includes('--repository') && a[a.indexOf('--repository') + 1] === 'r');
  assert.ok(!a.some((x) => /^(-t|--token|--token-fine|--private-key|--all|--hooks|--no-prune)$/.test(x) || /^gh[pousr]_|BEGIN/.test(x)));
  const env = gitEnv(cfg());
  assert.equal(env.GIT_CONFIG_VALUE_0, '*', 'the dump may belong to any user: git trusts it');
  assert.ok(!Object.keys(env).some((k) => /RESTIC|AWS|PASSWORD|SECRET|TOKEN|PING/.test(k)), 'no secret of the stack in the environment of the git tools');
});

test('checks: refs compare branches and tags only; counts compare issues, pull requests, releases', () => {
  const mine = new Map([['refs/heads/main', 'a'], ['refs/tags/v1', 'b'], ['refs/pull/1/head', 'c'], ['refs/pull/2/head', 'd']]);
  const api = new Map([['refs/heads/main', 'a'], ['refs/tags/v1', 'b']]);
  assert.deepEqual(compareRefs(mine, api), { missing: 0, extra: 0, changed: 0, ok: true });
  assert.deepEqual(compareRefs(new Map([['refs/heads/main', 'a']]), api), { missing: 1, extra: 0, changed: 0, ok: false });
  assert.equal(compareRefs(new Map([...mine, ['refs/heads/old', 'e']]), api).extra, 1, 'a branch deleted upstream but kept in the mirror');
  assert.equal(compareRefs(new Map([['refs/heads/main', 'z'], ['refs/tags/v1', 'b']]), api).changed, 1);
  assert.deepEqual(compareCounts({ issues: 3, pulls: 2, releases: 1 }, { issues: 3, pulls: 2, releases: 1 }), { ok: true, diffs: [] });
  assert.deepEqual(compareCounts({ issues: 3, pulls: 2, releases: 1 }, { issues: 4, pulls: 2, releases: 0 }).diffs, ['issues 3 in the copy, 4 on GitHub', 'releases 1 in the copy, 0 on GitHub']);
});

test('the copy on disk: counts of files, attachments listed as failed by the tool\'s manifests', () => {
  const out = tmp();
  const d = join(out, 'repositories', 'r');
  for (const [dir, files] of [['issues', ['1.json', '2.json', '.last_update']], ['pulls', ['3.json']], ['releases', ['v1.json', 'v1', 'v2.json']]]) {
    mkdirSync(join(d, dir), { recursive: true });
    for (const f of files) f === 'v1' ? mkdirSync(join(d, dir, f)) : writeFileSync(join(d, dir, f), '{}');
  }
  assert.deepEqual(dumpCounts(out, 'r'), { issues: 2, pulls: 1, releases: 2 });
  assert.deepEqual(dumpCounts(out, 'absent'), { issues: 0, pulls: 0, releases: 0 });
  mkdirSync(join(d, 'discussions', 'attachments', '4'), { recursive: true });
  writeFileSync(join(d, 'discussions', 'attachments', '4', 'manifest.json'), JSON.stringify({ attachments: [{ url: 'https://x/ok', success: true }, { url: 'https://x/bad', success: false, error: 'HTTP 404' }] }));
  assert.deepEqual(missedAttachments(out, 'r'), ['discussions/4/https://x/bad']);
});

test('real git: the mirror of a repository passes fsck and its refs equal the API\'s, refs/pull/* aside', async () => {
  const dir = join(tmp(), 'm.git');
  const refs = makeMirror(dir);
  const config = cfg();
  const read = await mirrorRefs(config, dir);
  assert.equal(read.get('refs/heads/main'), refs['refs/heads/main']);
  assert.ok(!read.has('refs/pull/1/head'), 'only branches and tags are read');
  const out = tmp();
  mkdirSync(join(out, 'repositories', 'r'), { recursive: true });
  (await import('node:fs')).cpSync(dir, join(out, 'repositories', 'r', 'repository'), { recursive: true });
  const heads = new Map(Object.entries(refs).filter(([r]) => r.startsWith('refs/heads/')));
  const tags = new Map(Object.entries(refs).filter(([r]) => r.startsWith('refs/tags/')));
  const v = await checkRepository({ config, outDir: out, name: 'r', api: { heads, tags, counts: { issues: 0, pulls: 0, releases: 0 } } });
  assert.deepEqual(v, { ok: true, problems: [] });
});

test('restic commands: repository and password from the environment only; init only when `cat config` says there is none; never forget or prune', async () => {
  const calls = [];
  let exists = false;
  const exec = async (cmd, a, o) => { calls.push({ a, o }); return a[0] === 'cat' ? (exists ? { code: 0, out: '' } : { code: 10, out: 'none' }) : { code: 0, out: '[]' }; };
  const o = createOffsite({ config: cfg(), extraEnv: { RESTIC_REPOSITORY: 's3:https://h/b', RESTIC_PASSWORD: 'pw', AWS_SECRET_ACCESS_KEY: 'k', BACKUP_HC_PING_KEY: 'nope', PATH: '/x' }, exec });
  assert.deepEqual(await o.ensure(), { created: true });
  exists = true;
  assert.deepEqual(await o.ensure(), { created: false });
  await o.backup('/dump');
  assert.deepEqual(calls.map((c) => c.a[0]), ['cat', 'init', 'cat', 'backup']);
  const env = calls[0].o.env;
  assert.deepEqual([env.RESTIC_REPOSITORY, env.RESTIC_PASSWORD, env.AWS_SECRET_ACCESS_KEY, env.BACKUP_HC_PING_KEY], ['s3:https://h/b', 'pw', 'k', undefined]);
  assert.ok(!calls.some((c) => c.a.join(' ').includes('s3:') || c.a.join(' ').includes('pw')), 'never on the command line');
  const wrongPassword = createOffsite({ config: cfg(), exec: async () => ({ code: 12, out: 'wrong password' }) });
  await assert.rejects(wrongPassword.ensure(), /exit 12/, 'a wrong password is never answered by a new repository');
});

test('scrubbing: key, tokens, JWT, ping key, restic password and URL credentials are blanked; repository names become short hashes', () => {
  const scrub = createScrubber({ secrets: ['s3cret-pass', 'PINGKEY12345'], names: () => ['org/private-thing', 'private-thing', 'x'] });
  const text = `https://hc-ping.com/PINGKEY12345/backup rest:https://user:hunter2@host/r s3cret-pass ghs_${'A'.repeat(30)} Bearer abc.def eyJhbGciOiJSUzI1NiJ9.eyJpYXQiOjF9.sig -----BEGIN RSA PRIVATE KEY-----\nMII\n-----END RSA PRIVATE KEY----- clone org/private-thing then private-thing-2 and xylophone`;
  const out = scrub(text);
  for (const leaked of ['PINGKEY12345', 'hunter2', 's3cret-pass', 'ghs_AAAA', 'abc.def', 'eyJhbGci', 'MII']) assert.ok(!out.includes(leaked), leaked);
  assert.ok(out.includes(`repo-${shortHash('org/private-thing')}`));
  assert.ok(out.includes('private-thing-2') && out.includes('xylophone'), 'only whole names');
  const lines = [];
  const log = createBackupLogger(scrub, (l) => lines.push(l));
  log.error(new Error('failed with s3cret-pass at org/private-thing'));
  assert.ok(!/s3cret-pass|private-thing/.test(lines[0]));
});

test('Healthchecks: start, success and failure URLs with auto-provisioning', () => {
  assert.equal(pingUrl('K', 'backup', 'start'), 'https://hc-ping.com/K/backup/start?create=1');
  assert.equal(pingUrl('K', 'backup', true), 'https://hc-ping.com/K/backup?create=1');
  assert.equal(pingUrl('K', 'backup', false), 'https://hc-ping.com/K/backup/fail?create=1');
});

test('status page: counts and short hashes, the external off-site said unverified, no script', () => {
  const html = statusPage({ app: { id: 1, slug: 'org-backup' }, offsite: 'external', running: null,
    lastPass: { at: '2026-12-11T02:30:00Z', ok: false, seconds: 5, repositories: 2, offsite: 'external', attachments: { missed: 3, newlyMissed: 1 }, failures: [{ repo: 'repo-abc123', text: 'counts differ' }] },
    lastRestore: null });
  assert.match(html, /external<\/b>.*does not verify it/);
  assert.match(html, /repo-abc123: counts differ/);
  assert.doesNotMatch(html, /<script/i);
});
