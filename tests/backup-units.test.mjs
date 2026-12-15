// Units of the backup: settings, schedule, the App manifest, the options of github-backup, the checks, the scrubbing of logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { execFileSync, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { readConfig } from '../images/backup/settings.mjs';
import { nightlyDue, restoreDue, dueNow, nextNightly, nextRestore, dayOf, monthOf, localTime } from '../images/backup/schedule.mjs';
import { manifest } from '../images/clock/app.mjs';
import { setupPage, statusPage } from '../images/backup/pages.mjs';
import { OPTIONS, args, gitEnv, dumpItems, missedAttachments, skippedData, gitFailureText, missingLfs } from '../images/backup/mirror.mjs';
import { compareRefs, compareItems, mirrorRefs, checkRepository } from '../images/backup/verify.mjs';
import { writableProblem, writeAdvice } from '../images/backup/folders.mjs';
import { createScrubber, createBackupLogger, shortHash } from '../images/backup/scrub.mjs';
import { createOffsite } from '../images/backup/offsite.mjs';
import { pingUrl } from '../images/clock/healthchecks.mjs';
import { tmp, makeMirror } from './backup-fake.mjs';

const cfg = (env = {}) => readConfig({ BACKUP_ORG: 'org', ...env });

test('settings: defaults, and a bad value names its variable', () => {
  const c = cfg();
  assert.deepEqual([c.tz, c.time, c.restoreDay, c.offsite, c.port, c.appName, c.hcSlug], ['UTC', '02:30', 1, 'restic', 8788, 'org-backup', 'backup']);
  assert.equal(cfg({ TZ: 'Europe/Paris' }).tz, 'Europe/Paris');
  assert.throws(() => readConfig({}), /BACKUP_ORG/);
  for (const [name, value] of [['BACKUP_TIME', '2:30'], ['BACKUP_TIME', '24:00'], ['BACKUP_RESTORE_DAY', '31'], ['BACKUP_RESTORE_DAY', '0'], ['BACKUP_OFFSITE', 'maybe'], ['BACKUP_PORT', 'x'], ['BACKUP_APP_ID', 'abc'], ['BACKUP_HC_SLUG', 'A B'], ['TZ', 'Paris/Europe'], ['TZ', 'CEST+2']])
    assert.throws(() => cfg({ [name]: value }), new RegExp(name));
  assert.throws(() => cfg({ RESTIC_REPOSITORY: '/r' }), /RESTIC_PASSWORD/, 'a repository without its password');
  assert.deepEqual(cfg({ RESTIC_REPOSITORY: '/r', RESTIC_PASSWORD: 'pass', BACKUP_HC_PING_KEY: 'pingkey' }).secrets, ['pass', 'pingkey']);
  assert.throws(() => cfg({ BACKUP_OFFSITE: 'external', RESTIC_REPOSITORY: '/r', RESTIC_PASSWORD: 'pass' }), /RESTIC_REPOSITORY: leave it empty when BACKUP_OFFSITE=external/, 'one off-site copy: the restore test would read a restic repository the nights never write');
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
  assert.equal(restoreDue(at('2026-12-15T15:00:00Z'), 1, null, '2026-12-15'), true, 'first start: the first restore test follows the first pass, the same day');
  assert.equal(restoreDue(at('2026-12-02T00:30:00Z'), 1, '2026-11', '2026-12-01'), true, 'a pass of the 1st that ended after midnight is still followed by its test');
  assert.equal(restoreDue(at('2026-12-02T00:30:00Z'), 1, '2026-11', null), false, 'no pass yet');
  // A failed restore test runs again after the next pass (lastPass started after it), never before, never twice for one pass.
  const failed = { at: '2026-12-15T03:23:37Z', ok: false };
  const pass15 = { at: '2026-12-15T03:05:07Z', ok: true };
  const pass16 = { at: '2026-12-16T00:30:00Z', ok: true };
  assert.equal(restoreDue(at('2026-12-15T05:00:00Z'), 1, '2026-12', '2026-12-15', null, failed, pass15), false, 'the pass it followed: not again');
  assert.equal(restoreDue(at('2026-12-16T00:50:00Z'), 1, '2026-12', '2026-12-16', null, failed, pass16), true, 'again after the next pass');
  assert.equal(restoreDue(at('2026-12-16T00:50:00Z'), 1, '2026-12', '2026-12-16', '2026-12-16T01:20:00Z', failed, pass16), false, 'not while that pass is retried');
  assert.equal(restoreDue(at('2026-12-16T00:50:00Z'), 1, '2026-12', '2026-12-16', null, { ...failed, ok: true }, pass16), false, 'a success waits for next month');
  assert.equal(restoreDue(at('2026-12-17T00:10:00Z'), 1, '2026-12', '2026-12-16', null, { at: '2026-12-16T23:50:00Z', ok: false }, { at: '2026-12-16T23:30:00Z' }), false, 'a test past midnight after its pass: not again at once');
  assert.equal(nextRestore(at('2026-12-11T00:00:00Z'), 1, '2026-12'), '2027-01-01');
  assert.equal(nextRestore(at('2026-12-11T00:00:00Z'), 15, '2026-12'), '2026-12-15', 'this month\'s day still ahead');
  assert.equal(nextRestore(at('2026-12-31T23:30:00Z'), 1, '2026-12', 'Europe/Paris'), '2027-01-01', 'already 1 January in Paris: this month, not done yet');
  assert.equal(restoreDue(at('2026-12-31T23:30:00Z'), 1, '2026-12', '2027-01-01', null, 'Europe/Paris'), true, 'the day and month of TZ');
});

test('scheduler: from the state v1.6.0 left after the first night (restore test failed), the next night runs the pass then the test, once', () => {
  const config = { time: '01:30', tz: 'Europe/Paris', restoreDay: 1 };
  const state = { lastPassDay: '2026-12-15', lastPass: { at: '2026-12-15T03:05:07Z', ok: true }, retryAt: null, lastRestoreMonth: '2026-12', lastRestore: { at: '2026-12-15T03:23:37Z', ok: false } };
  assert.equal(dueNow(new Date('2026-12-15T05:00:00Z'), config, state), null, 'after the upgrade: nothing until the night');
  assert.equal(dueNow(new Date('2026-12-16T00:30:00Z'), config, state), 'pass');
  Object.assign(state, { lastPassDay: '2026-12-16', lastPass: { at: '2026-12-16T00:30:00Z', ok: true } });
  assert.equal(dueNow(new Date('2026-12-16T00:50:00Z'), config, state), 'restore', 'the failed test runs again');
  Object.assign(state, { lastRestore: { at: '2026-12-16T00:50:00Z', ok: true } });
  assert.equal(dueNow(new Date('2026-12-16T00:51:00Z'), config, state), null);
  // A month's test is not stood for by a replay before its day (BACKUP_RESTORE_DAY 15).
  const c15 = { ...config, restoreDay: 15 };
  assert.equal(dueNow(new Date('2027-01-15T00:31:00Z'), c15, { lastPassDay: '2027-01-15', lastPass: { at: '2027-01-15T00:30:00Z' }, retryAt: null, lastRestoreMonth: '2026-12', lastRestore: { at: '2027-01-03T00:50:00Z', ok: true } }), 'restore');
});

test('schedule: BACKUP_TIME and the days on the clock of TZ, summer time included', () => {
  const at = (s) => new Date(s);
  const tz = 'Europe/Paris';
  // Winter (UTC+1): 01:30 in Paris is 00:30 UTC; summer (UTC+2): 23:30 UTC the day before.
  assert.equal(nightlyDue(at('2026-12-15T00:29:00Z'), '01:30', '2026-12-14', null, tz), false);
  assert.equal(nightlyDue(at('2026-12-15T00:30:00Z'), '01:30', '2026-12-14', null, tz), true);
  assert.equal(nightlyDue(at('2026-07-14T23:30:00Z'), '01:30', '2026-07-14', null, tz), true, 'already 15 July 01:30 in Paris');
  assert.equal(nightlyDue(at('2026-07-14T23:29:00Z'), '01:30', '2026-07-14', null, tz), false);
  assert.equal(nextNightly(at('2026-12-15T03:00:00Z'), '01:30', tz).toISOString(), '2026-12-16T00:30:00.000Z');
  assert.equal(nextNightly(at('2026-07-14T12:00:00Z'), '01:30', tz).toISOString(), '2026-07-14T23:30:00.000Z');
  // Spring (29 March 2026): 02:30 never shows in Paris; the pass runs at 03:00, once.
  assert.equal(nightlyDue(at('2026-03-29T00:59:00Z'), '02:30', '2026-03-28', null, tz), false, '01:59 in Paris');
  assert.equal(nightlyDue(at('2026-03-29T01:00:00Z'), '02:30', '2026-03-28', null, tz), true, '03:00 in Paris, just after the gap');
  assert.equal(nextNightly(at('2026-03-28T12:00:00Z'), '02:30', tz).toISOString(), '2026-03-29T01:00:00.000Z', 'shown at the first minute after the gap');
  // Autumn (25 October 2026): 02:30 shows twice in Paris; the second time, today's pass is already done.
  assert.equal(nightlyDue(at('2026-10-25T00:30:00Z'), '02:30', '2026-10-24', null, tz), true, 'first 02:30 (summer time)');
  assert.equal(nightlyDue(at('2026-10-25T01:30:00Z'), '02:30', '2026-10-25', null, tz), false, 'second 02:30 (winter time): once a day');
  assert.equal(nextNightly(at('2026-10-24T12:00:00Z'), '02:30', tz).toISOString(), '2026-10-25T00:30:00.000Z', 'the first of the two 02:30');
  assert.equal(dayOf(at('2026-12-31T23:30:00Z'), tz), '2027-01-01');
  assert.equal(monthOf(at('2026-12-31T23:30:00Z'), tz), '2027-01');
  assert.equal(dayOf(at('2026-12-31T23:30:00Z')), '2026-12-31', 'UTC by default');
  assert.equal(localTime(at('2026-12-16T00:30:00Z'), tz), '2026-12-16 01:30 Europe/Paris');
  // South, half-hour summer time (Lord Howe: +10:30, +11 from 4 October 2026) and a change at midnight (Santiago, 6 September 2026).
  assert.equal(nextNightly(at('2026-10-03T12:00:00Z'), '02:15', 'Australia/Lord_Howe').toISOString(), '2026-10-03T15:30:00.000Z', '02:00 -> 02:30: 02:15 skipped');
  assert.equal(nextNightly(at('2026-12-15T12:00:00Z'), '01:30', 'Asia/Kolkata').toISOString(), '2026-12-15T20:00:00.000Z');
  assert.equal(nextNightly(at('2026-09-05T12:00:00Z'), '00:15', 'America/Santiago').toISOString(), '2026-09-06T04:00:00.000Z', 'midnight skipped: the pass at 01:00');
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

test('checks: refs compare branches and tags only; items: what GitHub has must be in the copy, what it no longer has is kept', () => {
  const mine = new Map([['refs/heads/main', 'a'], ['refs/tags/v1', 'b'], ['refs/pull/1/head', 'c'], ['refs/pull/2/head', 'd']]);
  const api = new Map([['refs/heads/main', 'a'], ['refs/tags/v1', 'b']]);
  assert.deepEqual(compareRefs(mine, api), { missing: 0, extra: 0, changed: 0, ok: true });
  assert.deepEqual(compareRefs(new Map([['refs/heads/main', 'a']]), api), { missing: 1, extra: 0, changed: 0, ok: false });
  assert.equal(compareRefs(new Map([...mine, ['refs/heads/old', 'e']]), api).extra, 1, 'a branch deleted upstream but kept in the mirror');
  assert.equal(compareRefs(new Map([['refs/heads/main', 'z'], ['refs/tags/v1', 'b']]), api).changed, 1);
  const S = (...x) => new Set(x);
  const dump = { issues: S('3', '4'), pulls: S('1'), releases: S('v1') };
  assert.deepEqual(compareItems(dump, { issues: S('3', '4'), pulls: S('1'), releases: S('v1') }), { ok: true, missing: [], kept: {} });
  // An issue transferred away (4) and a release deleted (v1): kept, not a failure. A new issue (5) not in the copy: a failure,
  // even though the counts are equal (one gone, one new).
  assert.deepEqual(compareItems(dump, { issues: S('3', '5'), pulls: S('1'), releases: S() }), { ok: false, missing: ['1 issues'], kept: { issues: 1, releases: 1 } });
});

test('the copy on disk: items by file name, attachments listed as failed by the tool\'s manifests', () => {
  const out = tmp();
  const d = join(out, 'repositories', 'r');
  for (const [dir, files] of [['issues', ['1.json', '2.json', '.last_update']], ['pulls', ['3.json']], ['releases', ['v1.json', 'v1', 'v2.json', 'app__v3.json']]]) {
    mkdirSync(join(d, dir), { recursive: true });
    for (const f of files) f === 'v1' ? mkdirSync(join(d, dir, f)) : writeFileSync(join(d, dir, f), '{}');
  }
  const names = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort()]));
  assert.deepEqual(names(dumpItems(out, 'r')), { issues: ['1', '2'], pulls: ['3'], releases: ['app__v3', 'v1', 'v2'] });
  assert.deepEqual(names(dumpItems(out, 'absent')), { issues: [], pulls: [], releases: [] });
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
  const v = await checkRepository({ config, outDir: out, name: 'r', api: { heads, tags, items: { issues: new Set(), pulls: new Set(), releases: new Set(), assets: [] } } });
  assert.deepEqual(v, { ok: true, problems: [], kept: {} });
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
    lastRestore: null, next: { pass: '2026-12-16T00:30:00.000Z', passLocal: '2026-12-16 01:30 Europe/Paris', restoreTest: '2027-01-01' } });
  assert.match(html, /Next pass: 2026-12-16 01:30 Europe\/Paris; next restore test: 2027-01-01\./);
  assert.match(html, /external<\/b>.*does not verify it/);
  assert.match(html, /repo-abc123: counts differ/);
  assert.doesNotMatch(html, /<script/i);
});

test('status page: a known repository is named with its link (its branches for a difference of branches), its short hash kept', () => {
  const names = new Map([['repo-abc123', 'org/a<b'], ['repo-def456', 'org/c']]);
  const html = statusPage({ app: { id: 1, slug: 'org-backup' }, offsite: 'external', running: null,
    lastPass: { at: '2026-12-11T02:30:00Z', ok: false, seconds: 5, repositories: 2, offsite: 'external', attachments: { missed: 0, newlyMissed: 0 }, failures: [{ repo: 'repo-abc123', text: 'counts differ' }, { repo: 'repo-999999', text: 'x' }, { repo: null, text: 'y' }] },
    lastRestore: { at: '2026-12-11T03:00:00Z', ok: false, checked: 2, source: 'local dump', failures: [{ repo: 'repo-def456', text: 'branches and tags differ: 0 missing, 1 extra, 3 moved' }] } }, names);
  assert.match(html, /<a href="https:\/\/github.com\/org\/a&lt;b" rel="noreferrer">org\/a&lt;b<\/a> \(<code>repo-abc123<\/code>\): counts differ/);
  assert.match(html, /<a href="https:\/\/github.com\/org\/c\/branches\/all" rel="noreferrer">org\/c<\/a> \(<code>repo-def456<\/code>\): branches and tags differ/);
  assert.match(html, /repo-999999: x/, 'an unknown hash stays a hash');
  assert.match(html, /pass: y/);
});

test('github-backup warnings: the data it skips is named by kind and counted, never with the names the warnings hold', () => {
  const out = [
    '2026-12-15T02:30:00.000: Retrying read in 1.0s (attempt 1/6)',
    '2026-12-15T02:30:01.000: Skipping download of asset https://api.github.com/repos/o/secret/releases/assets/1 due to HTTPError: Not Found',
    '2026-12-15T02:30:02.000: Skipping download of asset https://api.github.com/repos/o/secret/releases/assets/2 due to socker error: reset',
    '2026-12-15T02:30:03.000: Unable to retrieve discussion o/secret#4, skipping: boom',
    '2026-12-15T02:30:04.000: Unable to check o/secret for new cross-references, issues referenced since the last backup may be missed: x',
    '2026-12-15T02:30:05.000: Skipping attachment https://github.com/user-attachments/files/1/x.pdf: Fine-grained and GitHub App tokens cannot download',
    '2026-12-15T02:30:06.000: Repository o/secret is unavailable: 451',
  ].join('\n');
  assert.deepEqual(skippedData(out), ['release files not downloaded (2)', 'discussions not retrieved (1)', 'issue cross-references not refreshed (1)', 'repository unavailable (1)']);
  assert.deepEqual(skippedData('2026-12-15T02:30:00.000: Retrying read in 1.0s'), [], 'a retry is not a loss');
  assert.ok(OPTIONS.includes('--quiet'), 'only warnings and errors are printed: none is pushed out of the kept output by info lines');
  assert.equal(gitFailureText('clone 128 wiki'), 'git clone of the wiki failed (exit 128)');
});

test('git shim: a failed fetch, clone or LFS fetch is recorded without its arguments; success and other commands are not', () => {
  const shim = new URL('../images/backup/git-shim.sh', import.meta.url).pathname;
  const dir = tmp();
  const log = join(dir, 'failures');
  const env = { ...process.env, BACKUP_GIT_FAILURES: log };
  const sh = (cwd, ...a) => { try { execFileSync('sh', [shim, ...a], { cwd, env, stdio: 'ignore' }); return 0; } catch (e) { return e.status; } };
  mkdirSync(join(dir, 'wiki'));
  assert.notEqual(sh(join(dir, 'wiki'), 'fetch', '--all'), 0, 'not a repository: git fails, and its exit code is passed on');
  assert.notEqual(sh(dir, 'clone', '--mirror', 'https://x-access-token:ghs_SECRET@127.0.0.1:9/o/r.git', join(dir, 'repository')), 0);
  assert.equal(sh(dir, 'version'), 0);
  assert.notEqual(sh(dir, 'rev-parse', '--is-bare-repository'), 0, 'not recorded: not a fetch');
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual(lines.map((l) => l.replace(/ \d+ /, ' N ')), ['fetch N wiki', 'clone N repository']);
  assert.ok(!readFileSync(log, 'utf8').includes('ghs_'), 'never the URL');
});

// An LFS server that answers the batch request: `404` (each object missing on the server, as GitHub says it of an object it does
// not have), or `500` (the batch itself refused). The real git-lfs runs against it through the shim.
async function lfsServer(mode) {
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      if (mode === '500') { res.writeHead(500); res.end('boom'); return; }
      const objects = (JSON.parse(b || '{}').objects ?? []).map((o) => ({ oid: o.oid, size: o.size, error: { code: 404, message: 'Object does not exist on the server' } }));
      res.writeHead(200, { 'content-type': 'application/vnd.git-lfs+json' });
      res.end(JSON.stringify({ transfer: 'basic', objects }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

test('git shim: an LFS fetch whose only errors are objects the server does not have is "lfs-missing" with their count; any other error stays a failure', async () => {
  const shim = new URL('../images/backup/git-shim.sh', import.meta.url).pathname;
  const dir = tmp();
  const src = join(dir, 'src');
  mkdirSync(src);
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' });
  g(src, 'init', '-q');
  g(src, 'lfs', 'install', '--local');
  g(src, 'lfs', 'track', '*.bin');
  writeFileSync(join(src, 'a.bin'), 'one');
  writeFileSync(join(src, 'b.bin'), 'two');
  g(src, 'add', '.');
  g(src, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
  const mirror = join(dir, 'repository');
  g(dir, 'clone', '-q', '--mirror', src, mirror);
  const run = promisify(execFile);
  for (const [mode, expected] of [['404', /^lfs-missing \d+ repository 2$/], ['500', /^lfs-fetch \d+ repository$/]]) {
    const server = await lfsServer(mode);
    const log = join(dir, `failures-${mode}`);
    // The remote holds a token, as github-backup leaves it: never in the line.
    g(mirror, 'remote', 'set-url', 'origin', `http://x-access-token:ghs_SECRET@127.0.0.1:${server.address().port}/org/r.git`);
    const code = await run('sh', [shim, 'lfs', 'fetch', '--all'], { cwd: mirror, env: { ...process.env, BACKUP_GIT_FAILURES: log } }).then(() => 0, (e) => e.code);
    server.close();
    assert.notEqual(code, 0, `${mode}: git-lfs fails, and its exit code is passed on`);
    const line = readFileSync(log, 'utf8').trim();
    assert.match(line, expected, mode);
    assert.ok(!line.includes('ghs_'), 'never the URL');
  }
  // No temporary file for git-lfs's errors (a full /tmp): a failure, never a fetch skipped in silence.
  const noTmp = join(dir, 'failures-notmp');
  const code = await run('sh', [shim, 'lfs', 'fetch', '--all'], { cwd: mirror, env: { ...process.env, TMPDIR: join(dir, 'absent'), BACKUP_GIT_FAILURES: noTmp } }).then(() => 0, (e) => e.code);
  assert.notEqual(code, 0);
  assert.equal(readFileSync(noTmp, 'utf8').trim(), 'lfs-fetch 1 repository');
  assert.equal(missingLfs('lfs-missing 2 repository 2'), 2);
  assert.equal(missingLfs('lfs-fetch 2 repository'), 0);
  assert.equal(missingLfs('fetch 128 wiki'), 0);
});

test('folders: a dump folder the container cannot write is said with both ids, so that BACKUP_UID and BACKUP_GID are read, not guessed', async () => {
  const ok = tmp();
  assert.equal(writableProblem(ok), null);
  assert.ok(!existsSync(join(ok, `.backup-write-test-${process.pid}`)), 'the probe is removed');
  const absent = join(ok, 'absent', 'deeper');
  assert.match(writableProblem(absent, { uid: 1000, gid: 1000 }), /the folder .* cannot be written \(ENOENT\); its owner: unknown; the container's user: uid 1000, gid 1000; create it, or mount it \(never 0\)/);
  if (process.getuid?.() !== 0) {
    const locked = join(ok, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o555);
    assert.match(writableProblem(locked), /EACCES\); its owner: uid \d+, gid \d+; .*the container's user owns it already, which grants nothing on a NAS: give the user/);
  }
  // Owned by root (a NAS shared folder with access lists, a folder Docker created): never 0, an entry for the user itself.
  const rootOwned = (await import('node:fs')).statSync('/').uid === 0;
  if (rootOwned && process.getuid?.() !== 0) assert.match(writableProblem('/'), /owner: uid 0, gid \d+; .*give the user that BACKUP_UID and BACKUP_GID set .*never 0/);
  // The four branches of the advice, as a NAS shows them: another owner (an administrator's account), the container's user
  // owning it, root, absent.
  const nas = writeAdvice({ code: 'EACCES', ownerUid: 1026, uid: 1033, gid: 100 });
  assert.match(nas, /^give the user that BACKUP_UID and BACKUP_GID set \(its only group in the container is gid 100\) write access to it, never 0: on a NAS, a Read and Write entry for that user itself in the folder's permissions, applied to the folder, its subfolders and files \(a right it holds through a NAS group, such as administrators, does not reach the container, and a No access or Deny entry wins\); on another host, make it the owner$/);
  assert.doesNotMatch(nas, /other access|owner's id/, 'no claim about what the owner\'s id would reach: the container sees its two volumes only');
  assert.match(writeAdvice({ code: 'EACCES', ownerUid: 1033, uid: 1033, gid: 100 }), /^the container's user owns it already, which grants nothing on a NAS: give the user/);
  assert.match(writeAdvice({ code: 'EACCES', ownerUid: 0, uid: 1000, gid: 1000 }), /^give the user .*never 0/);
  assert.equal(writeAdvice({ code: 'ENOENT', uid: 1000, gid: 1000 }), 'create it, or mount it (never 0)');
});
