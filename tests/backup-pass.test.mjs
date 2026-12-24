// The nightly pass and the monthly restore test of the backup, against a fake GitHub, a fake restic and real git mirrors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, mkdtempSync, cpSync, existsSync, readdirSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, tmp, makeMirror, fakeCopy, git, writeItems } from './backup-fake.mjs';
import { loadState } from '../images/backup/store.mjs';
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

test('night: a copy that lacks what GitHub has fails the pass with what is missing, and no repository name leaves', async () => {
  const world = [repo('secret-project'), repo('fine')];
  const x = setup({ repos: [{ ...world[0], issues: 5 }, world[1]], restic: { repo: true }, copy: fakeCopy(template, world) }); // API says 5 issues, the copy has 2
  const summary = await x.backup.nightly();
  assert.equal(summary.ok, false);
  const id = `repo-${shortHash('org/secret-project')}`;
  assert.deepEqual(summary.failures.map((f) => f.repo), [id]);
  assert.match(summary.failures[0].text, /missing from the copy: 3 issues/);
  const fail = x.pings().find((p) => p.kind === 'fail');
  assert.equal(fail.slug, 'backup');
  assert.match(fail.body, /missing from the copy: 3 issues/);
  for (const text of [...x.lines, ...x.pings().map((p) => p.body ?? ''), JSON.stringify(x.backup.status())]) {
    assert.doesNotMatch(text, /secret-project|fine/, 'no repository name in a log line, a ping body or the status');
  }
  assert.ok(x.lines.some((l) => l.includes(id)), 'the short hash stands for it');
  assert.equal(x.backup.nameMap().get(id), 'org/secret-project', 'named for the status page alone');
});

test('night: the installation token github-backup leaves in a mirror\'s remote is removed before the checks and the off-site copy', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  const config = git(join(x.outDir, 'repositories', 'a', 'repository'), 'config', 'remote.origin.url');
  assert.equal(config, 'https://github.com/org/a.git');
});

test('night: the token is removed from the remote also when github-backup fails after its clone, and left by no stopped run', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { exit: { a: 1 } }) });
  assert.equal((await x.backup.nightly()).ok, false);
  assert.equal(git(join(x.outDir, 'repositories', 'a', 'repository'), 'config', 'remote.origin.url'), 'https://github.com/org/a.git');
  // A run killed hard leaves it: the next start (tidy) removes it before anything else.
  git(join(x.outDir, 'repositories', 'a', 'repository'), 'remote', 'set-url', 'origin', `https://x-access-token:ghs_${'K'.repeat(36)}@github.com/org/a.git`);
  await x.backup.tidy();
  assert.equal(git(join(x.outDir, 'repositories', 'a', 'repository'), 'config', 'remote.origin.url'), 'https://github.com/org/a.git');
});

test('night: an issue or a release gone from GitHub stays in the copy, counted, never a failure; issues turned off are not asked for', async () => {
  const world = [repo('a', { issues: 2, releases: 2 })];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  // On GitHub, an issue is transferred and a release deleted; the copy keeps both (github-backup never removes a file).
  world[0].issueNumbers = [2];
  world[0].releases = 1;
  const y = setup({ repos: world, restic: { repo: true }, copy: async () => ({ code: 0, out: '' }) });
  cpSync(x.outDir, y.outDir, { recursive: true });
  const s = await y.backup.nightly();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  assert.deepEqual(s.kept, { issues: 1, releases: 1 });
  assert.match(y.pings().find((p) => p.slug === 'backup' && p.kind === 'ok').body, /kept in the copy, no longer on GitHub: 1 issues, 1 releases/);
  // Issues disabled: GitHub answers 410 to the list; the listing's flag says so, and nothing is expected.
  const off = [repo('b', { has_issues: false, issues: 0 })];
  const z = setup({ repos: off, restic: { repo: true }, copy: fakeCopy(template, off) });
  const t = await z.backup.nightly();
  assert.equal(t.ok, true, JSON.stringify(t.failures));
  assert.ok(!z.net.calls.some((c) => c.path === '/repos/org/b/issues'), 'not asked for');
});

test('night: release files checked by size; a file cut short is removed so that the next run fetches it whole', async () => {
  const world = [repo('a', { releases: 1, assets: [{ release: 'v1', name: 'app.zip', size: 10 }] })];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  const cut = [repo('a', { releases: 1, assets: [{ release: 'v1', name: 'app.zip', size: 10, written: 4 }] })];
  const y = setup({ repos: cut, restic: { repo: true }, copy: fakeCopy(template, cut) });
  const s = await y.backup.nightly();
  assert.equal(s.ok, false);
  assert.match(s.failures[0].text, /1 release file\(s\) of the wrong size \(removed: fetched again by the next run\)/);
  assert.ok(!existsSync(join(y.outDir, 'repositories', 'a', 'releases', 'v1', 'app.zip')));
  const none = [repo('a', { releases: 1, assets: [{ release: 'v1', name: 'app.zip', size: 10 }] })];
  const z = setup({ repos: none, restic: { repo: true }, copy: fakeCopy(template, [repo('a', { releases: 1 })]) });
  assert.match((await z.backup.nightly()).failures[0].text, /1 release file\(s\) missing from the copy/);
});

test('night: data github-backup skips with only a warning, and a git fetch the shim saw fail, are failures without names', async () => {
  const world = [repo('a')];
  const out = { a: '2026-12-15T02:30:01.000: Unable to retrieve reviews for pull request org/a#1, skipping reviews: HTTP 502\n2026-12-15T02:30:02.000: Skipping download of asset https://api.github.com/repos/org/a/releases/assets/9 due to socker error: reset\n2026-12-15T02:30:03.000: Unable to retrieve discussions for org/a, skipping: boom' };
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { out, gitFailures: { a: ['fetch 128 wiki', 'lfs-fetch 2 repository'] } }) });
  const s = await x.backup.nightly();
  assert.equal(s.ok, false);
  const texts = s.failures.map((f) => f.text);
  for (const t of ['git fetch of the wiki failed (exit 128)', 'git lfs fetch of the mirror failed (exit 2)', 'github-backup skipped data: pull request reviews not retrieved (1)', 'github-backup skipped data: release files not downloaded (1)', 'github-backup skipped data: discussions not retrieved (1)']) assert.ok(texts.includes(t), `${t} in ${JSON.stringify(texts)}`);
  assert.ok(!texts.join(' ').includes('org/a'), 'the warnings themselves are not repeated');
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
    for (const f of readdirSync(join(a.outDir, 'repositories', 'a', 'repository', 'objects'))) if (/^[0-9a-f]{2}$/.test(f)) { const d = join(a.outDir, 'repositories', 'a', 'repository', 'objects', f); for (const o of readdirSync(d)) { chmodSync(join(d, o), 0o644); writeFileSync(join(d, o), 'garbage'); } }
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
  assert.match(first[0].body, /org\/a issues #1: https:\/\/github\.com\/user-attachments\/files\/1\/x\.pdf/, 'the private alert names the repository, the item and the file (owner\'s decision)');
  assert.ok(!x.lines.some((l) => /x\.pdf|org\/a\b/.test(l)), 'the logs count them only');
  x.state.lastPassDay = null;
  await x.backup.nightly(); // second night, same attachment
  assert.deepEqual(x.pings().filter((p) => p.slug === 'backup-attachments').map((p) => p.kind), ['fail', 'ok'], 'no second alert');
  // A new one is reported (once) on its own.
  attachments.a = [...attachments.a, 'https://github.com/user-attachments/files/2/y.pdf'];
  x.state.lastPassDay = null;
  await x.backup.nightly();
  assert.deepEqual(x.pings().filter((p) => p.slug === 'backup-attachments').map((p) => p.kind), ['fail', 'ok', 'fail']);
  assert.match(x.pings().filter((p) => p.slug === 'backup-attachments').at(-1).body, /^1 new attachment/);
  assert.match(x.pings().filter((p) => p.slug === 'backup-attachments').at(-1).body, /y\.pdf/);
  assert.doesNotMatch(x.pings().filter((p) => p.slug === 'backup-attachments').at(-1).body, /x\.pdf/, 'the one already reported is not named again');
});

test('attachments: an alert Healthchecks did not record names them again next night; a long list is named over several alerts', async () => {
  const world = [repo('a')];
  const attachments = { a: ['https://github.com/user-attachments/files/1/x.pdf'] };
  let down = true;
  let savedBefore;
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { attachments }), hcFail: (path) => {
    if (!down || !path.endsWith('/backup-attachments/fail')) return undefined;
    savedBefore = JSON.parse(x.saved.at(-1)).attachmentsAlerted;
    return new Response('', { status: 400 });
  } });
  const alerts = () => x.pings().filter((p) => p.slug === 'backup-attachments');
  await x.backup.nightly();
  assert.equal(x.state.reported.length, 0, 'not recorded: not remembered as reported');
  assert.equal(savedBefore, true, 'saved before it is sent: a stop right after changes nothing');
  assert.ok(x.lines.some((l) => /alert was not delivered/.test(l)));
  down = false;
  x.state.lastPassDay = null;
  await x.backup.nightly();
  assert.deepEqual(alerts().map((p) => p.kind), ['fail', 'ok'], 'the lost answer may hide a recorded alert: a success first');
  x.state.lastPassDay = null;
  await x.backup.nightly();
  assert.deepEqual(alerts().map((p) => p.kind), ['fail', 'ok', 'fail'], 'named again');
  assert.match(alerts().at(-1).body, /x\.pdf/);
  x.state.lastPassDay = null;
  await x.backup.nightly();
  assert.equal(alerts().at(-1).kind, 'ok', 'once recorded, never again');
  // More names than an alert holds: the first names what fits, the next night the rest, then a success.
  attachments.a = Array.from({ length: 1500 }, (_, i) => `https://github.com/user-attachments/files/${1000 + i}/${'d'.repeat(60)}.pdf`);
  const before = alerts().length;
  for (let n = 0; n < 6; n++) { x.state.lastPassDay = null; await x.backup.nightly(); }
  const later = alerts().slice(before);
  assert.match(later[0].body, /^1500 new attachment\(s\) not fetched, 1500 in all; \d+ named below, the \d+ others in the next alert/);
  assert.ok(later.every((p) => (p.body ?? '').length < 90_000), 'within what Healthchecks keeps');
  const names = later.filter((p) => p.kind === 'fail').flatMap((p) => p.body.split('\n').filter((l) => l.startsWith('org/a ')));
  assert.equal(names.length, 1500, 'every one named');
  assert.equal(new Set(names).size, 1500, 'none twice');
  assert.deepEqual(later.map((p) => p.kind), ['fail', 'ok', 'fail', 'ok', 'fail', 'ok'], 'the check goes back up between two alerts: Healthchecks e-mails a change of status only');
});

test('attachments: new ones two nights in a row: the second is named by the alert of the third night, sent from an up check', async () => {
  const world = [repo('a')];
  const file = (n) => `https://github.com/user-attachments/files/${n}/f${n}.pdf`;
  const attachments = { a: [file(1)] };
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { attachments }) });
  const night = async () => { x.state.lastPassDay = null; await x.backup.nightly(); return x.pings().filter((p) => p.slug === 'backup-attachments').at(-1); };
  assert.equal((await night()).kind, 'fail');
  attachments.a.push(file(2));
  const second = await night();
  assert.equal(second.kind, 'ok');
  assert.match(second.body, /^1 new attachment\(s\) not fetched, 2 in all: named in the alert of the next pass/);
  const third = await night();
  assert.equal(third.kind, 'fail');
  assert.match(third.body, /f2\.pdf/);
  assert.doesNotMatch(third.body, /f1\.pdf/);
  assert.equal((await night()).kind, 'ok');
});

test('attachments: a success Healthchecks did not record leaves the check down: the next night sends it again before any alert', async () => {
  const world = [repo('a')];
  const file = (n) => `https://github.com/user-attachments/files/${n}/f${n}.pdf`;
  const attachments = { a: [file(1)] };
  let refused = false;
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { attachments }), hcFail: (path) => (refused && path.endsWith('/backup-attachments') ? new Response('', { status: 400 }) : undefined) });
  const night = async () => { x.state.lastPassDay = null; await x.backup.nightly(); return x.pings().filter((p) => p.slug === 'backup-attachments').at(-1).kind; };
  assert.equal(await night(), 'fail');
  attachments.a.push(file(2));
  refused = true;
  await night();
  refused = false;
  assert.equal(await night(), 'ok', 'still down at Healthchecks: a failure now would send no e-mail');
  assert.equal(JSON.parse(x.saved.at(-1)).attachmentsAlerted, false, 'a recorded success is saved: a restart does not delay the next alert by a night');
  assert.equal(await night(), 'fail');
});

test('attachments: no state file, one from before this rule, or an unreadable one: a success comes before any alert', () => {
  const dir = mkdtempSync(join(tmpdir(), 'state-'));
  assert.equal(loadState(dir).attachmentsAlerted, true, 'first start');
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ reported: ['x'] }));
  assert.equal(loadState(dir).attachmentsAlerted, true);
  assert.deepEqual(loadState(dir).reported, ['x']);
  writeFileSync(join(dir, 'state.json'), '{');
  assert.equal(loadState(dir).attachmentsAlerted, true);
});

test('attachments without a Healthchecks key: counted, never remembered as reported, and the log says how to have them named', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, env: { BACKUP_HC_PING_KEY: '' }, restic: { repo: true }, copy: fakeCopy(template, world, { attachments: { a: ['https://github.com/user-attachments/files/1/x.pdf'] } }) });
  await x.backup.nightly();
  assert.equal(x.state.reported.length, 0);
  assert.ok(x.lines.some((l) => /no Healthchecks ping key: .* named once BACKUP_HC_PING_KEY is set/.test(l)));
  assert.ok(!x.lines.some((l) => /named again by the next alert/.test(l)));
});

test('LFS objects GitHub no longer has: counted in the success, not a failure; any other LFS error fails the night', async () => {
  const world = [repo('a'), repo('b')];
  const gone = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { gitFailures: { a: ['lfs-missing 2 repository 3'] } }) });
  const s = await gone.backup.nightly();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  assert.equal(s.lfsMissing, 3);
  assert.match(gone.pings().find((p) => p.slug === 'backup' && p.kind === 'ok').body, /LFS objects GitHub no longer has \(not in the copy either\): 3/);
  const broken = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world, { gitFailures: { a: ['lfs-fetch 2 repository'] } }) });
  const t = await broken.backup.nightly();
  assert.equal(t.ok, false);
  assert.match(t.failures[0].text, /git lfs fetch of the mirror failed \(exit 2\)/);
});

test('tidy: the names of the copied folders are known before any list, a lock and git-lfs logs a killed run left are removed', async () => {
  const x = setup({ repos: [], restic: { repo: true } });
  const mirror = join(x.outDir, 'repositories', 'secret-project', 'repository');
  mkdirSync(join(x.outDir, 'repositories', 'secret-project'), { recursive: true });
  cpSync(template, mirror, { recursive: true });
  git(mirror, 'remote', 'set-url', 'origin', `https://x-access-token:ghs_${'T'.repeat(36)}@github.com/org/secret-project.git`);
  writeFileSync(join(mirror, 'config.lock'), '');
  writeFileSync(join(mirror, 'packed-refs.lock'), '');
  mkdirSync(join(mirror, 'refs', 'heads', 'feature'), { recursive: true });
  writeFileSync(join(mirror, 'refs', 'heads', 'feature', 'x.lock'), '');
  mkdirSync(join(mirror, 'lfs', 'logs'), { recursive: true });
  writeFileSync(join(mirror, 'lfs', 'logs', 'x.log'), `https://x-access-token:ghs_${'T'.repeat(36)}@github.com/org/secret-project.git/info/lfs`);
  await x.backup.tidy();
  assert.ok(x.backup.knownNames().includes('org/secret-project'), 'scrubbed from any tidy message, though nothing was listed yet');
  for (const lock of ['config.lock', 'packed-refs.lock', 'refs/heads/feature/x.lock']) assert.ok(!existsSync(join(mirror, lock)), lock);
  assert.ok(!existsSync(join(mirror, 'lfs', 'logs')));
  assert.equal(git(mirror, 'remote', 'get-url', 'origin').trim(), 'https://github.com/org/secret-project.git');
  assert.ok(!x.lines.some((l) => /secret-project/.test(l)));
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
  const att = x.pings().filter((p) => p.slug === 'backup-attachments');
  assert.deepEqual(att.map((p) => p.kind), ['ok'], 'no second, misleading alarm: the attachments check says the copy was not read');
  assert.match(att[0].body, /not read tonight/);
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
    writeItems(d, r);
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

test('restore test: a restored copy that lacks what GitHub has fails, with what is missing', async () => {
  const world = [repo('a')];
  const x = setup({ repos: [{ ...world[0], pulls: 4 }], restic: { repo: true, snapshot: snapshotOf(world) } });
  const s = await x.backup.restoreTest();
  assert.equal(s.ok, false);
  assert.match(s.failures[0].text, /missing from the copy: .*3 pulls/);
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

test('restore test: compared with what the pass checked, not with GitHub since; a copy changed after the pass fails', async () => {
  const world = [repo('a')];
  const x = setup({ repos: world, env: { RESTIC_REPOSITORY: '', BACKUP_OFFSITE: 'external' }, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  const record = JSON.parse(readFileSync(join(x.outDir, 'checked.json'), 'utf8'));
  assert.deepEqual(Object.keys(record.repositories), ['a'], 'the record is in the copy, by repository');
  assert.doesNotMatch(JSON.stringify(x.backup.status()), /checked\.json|"a"/);
  // After the pass, on GitHub: a pull request opened, the default branch moved, a branch created, a tag deleted (as a merged
  // pull request's branch is): against GitHub, 1 missing, 1 extra, 1 moved.
  const heads = Object.keys(refs).filter((r) => r.startsWith('refs/heads/'));
  const tags = Object.keys(refs).filter((r) => r.startsWith('refs/tags/'));
  assert.ok(heads.length && tags.length);
  world[0] = { ...world[0], pulls: 2, refs: { ...Object.fromEntries(Object.entries(refs).filter(([r]) => r !== tags[0])), [heads[0]]: 'f'.repeat(40), 'refs/heads/next': 'e'.repeat(40) } };
  const s = await x.backup.restoreTest();
  assert.equal(s.ok, true, JSON.stringify(s.failures));
  assert.equal(s.checked, 1);
  assert.match(s.source, /compared with what the pass of 20\d\d-.* checked/);
  // The copy itself changed since the pass (a branch lost): that is what a restore test is for.
  git(join(x.outDir, 'repositories', 'a', 'repository'), 'update-ref', '-d', heads[0]);
  const t = await x.backup.restoreTest();
  assert.equal(t.ok, false);
  assert.match(t.failures[0].text, /branches and tags differ: 1 missing, 0 extra, 0 moved/);
  // A repository the pass checked and the copy no longer holds.
  rmSync(join(x.outDir, 'repositories', 'a'), { recursive: true, force: true });
  assert.match((await x.backup.restoreTest()).failures[0].text, /not in the restored copy/);
});

test('restore test: a repository with no branch but with issues, gone from the copy, is a failure', async () => {
  const world = [repo('a'), repo('bare', { refs: {}, pulls: 0, releases: 0 })];
  // As github-backup leaves a repository with no branch: its items, no mirror.
  const mirrored = fakeCopy(template, world);
  const copy = async (run) => {
    if (run.name !== 'bare') return mirrored(run);
    writeItems(join(run.outDir, 'repositories', 'bare'), world[1]);
    return { code: 0, out: '' };
  };
  const x = setup({ repos: world, env: { RESTIC_REPOSITORY: '', BACKUP_OFFSITE: 'external' }, copy });
  assert.equal((await x.backup.nightly()).ok, true);
  assert.equal((await x.backup.restoreTest()).ok, true);
  rmSync(join(x.outDir, 'repositories', 'bare'), { recursive: true, force: true });
  const s = await x.backup.restoreTest();
  assert.equal(s.ok, false);
  assert.ok(s.failures.some((f) => f.text === 'not in the restored copy'), JSON.stringify(s.failures));
});

test('record: written in the copy before restic backup, removed at a pass\'s start (none after a pass stopped half-way); not written: the pass fails, restic still runs', async () => {
  const world = [repo('a'), repo('b')];
  const x = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  assert.equal(x.restic.state.recordAtBackup, true, 'in the copy when restic backs it up');
  const stop = new AbortController();
  const copy = fakeCopy(template, world);
  const y = setup({ repos: world, restic: { repo: true }, copy: async (a, s) => { const r = await copy(a, s); stop.abort(); return r; } });
  mkdirSync(y.outDir, { recursive: true });
  writeFileSync(join(y.outDir, 'checked.json'), '{"at":"old","repositories":{}}');
  assert.equal(await y.backup.nightly(stop.signal), null, 'stopped');
  assert.ok(!existsSync(join(y.outDir, 'checked.json')), 'no record of an earlier pass left beside a copy half made');
  const z = setup({ repos: world, restic: { repo: true }, copy: fakeCopy(template, world) });
  mkdirSync(join(z.outDir, 'checked.json', 'x'), { recursive: true });
  const s = await z.backup.nightly();
  assert.equal(s.ok, false);
  assert.ok(s.failures.some((f) => /record of the checks \(checked\.json\) was not written/.test(f.text)));
  assert.ok(z.restic.commands.some((c) => c.args[0] === 'backup'), 'the off-site copy is still made');
});

test('restore test: a repository whose copy failed that night is checked by git fsck alone; a night that lists nothing still checks every mirror', async () => {
  const world = [repo('a'), repo('b')];
  const env = { RESTIC_REPOSITORY: '', BACKUP_OFFSITE: 'external' };
  const x = setup({ repos: world, env, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  const y = setup({ repos: world, env, copy: fakeCopy(template, world, { exit: { b: 1 } }) });
  cpSync(x.outDir, y.outDir, { recursive: true });
  assert.equal((await y.backup.nightly()).ok, false, 'the copy of b failed');
  assert.equal((await y.backup.restoreTest()).ok, true);
  const objects = join(y.outDir, 'repositories', 'b', 'repository', 'objects');
  for (const f of readdirSync(objects)) if (/^[0-9a-f]{2}$/.test(f)) for (const o of readdirSync(join(objects, f))) { chmodSync(join(objects, f, o), 0o644); writeFileSync(join(objects, f, o), 'garbage'); }
  const t = await y.backup.restoreTest();
  assert.equal(t.ok, false);
  assert.equal(t.fsckOnly, 1);
  assert.equal(t.failures[0].repo, `repo-${shortHash('org/b')}`);
  assert.match(t.failures[0].text, /git fsck failed/);
  writeFileSync(join(y.outDir, 'checked.json'), '{"at":"2026-12-15T00:00:00Z","repositories":{}}');
  const u = await y.backup.restoreTest();
  assert.equal(u.fsckOnly, 2);
  assert.equal(u.ok, false, 'an empty record does not make a broken mirror pass');
});

test('record: a pass that fails before any copy (App not installed) leaves the copy and its record; the month is done only from BACKUP_RESTORE_DAY on; failure texts and hashes are the pass\'s', async () => {
  const world = [repo('secret-project')];
  const env = { RESTIC_REPOSITORY: '', BACKUP_OFFSITE: 'external', BACKUP_RESTORE_DAY: '15' };
  const x = setup({ repos: world, env, copy: fakeCopy(template, world) });
  assert.equal((await x.backup.nightly()).ok, true);
  const y = setup({ repos: world, env, installed: false, copy: fakeCopy(template, world) });
  cpSync(x.outDir, y.outDir, { recursive: true });
  assert.equal((await y.backup.nightly()).ok, false);
  assert.ok(existsSync(join(y.outDir, 'checked.json')), 'the record of the copy is still there');
  // Restore day 15: a test on the night of the 3rd does not stand for the month; one on the 16th does.
  x.state.lastPassDay = '2027-01-03';
  x.state.lastRestoreMonth = '2026-12';
  assert.equal((await x.backup.restoreTest()).ok, true);
  assert.equal(x.state.lastRestoreMonth, '2026-12');
  x.state.lastPassDay = '2027-01-16';
  await x.backup.restoreTest();
  assert.equal(x.state.lastRestoreMonth, '2027-01');
  // A failure text that holds the repository's name is scrubbed like the pass's; the hash is the one of GitHub's full name.
  const mirror = join(x.outDir, 'repositories', 'secret-project', 'repository');
  rmSync(mirror, { recursive: true, force: true });
  writeFileSync(mirror, 'not a mirror'); // git then names the path, and so the repository
  const t = await x.backup.restoreTest();
  assert.equal(t.ok, false);
  assert.equal(t.failures[0].repo, `repo-${shortHash('org/secret-project')}`);
  assert.ok(t.failures.some((f) => /cannot change to/.test(f.text)), JSON.stringify(t.failures));
  assert.doesNotMatch(JSON.stringify(x.backup.status()), /secret-project/);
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

test('a retry past midnight belongs to the night it retries: three attempts in all, and the next night still runs at its time', async () => {
  const world = [repo('a')];
  let down = 2;
  const copy = fakeCopy(template, world);
  const flaky = async (a, s) => (down-- > 0 ? { code: 1, out: 'GitHub unavailable' } : copy(a, s));
  let t = new Date('2026-12-11T23:40:00Z');
  const x = setup({ repos: world, restic: { repo: true }, copy: flaky, attempts: 3, clock: () => t });
  await x.backup.nightly();
  assert.equal(x.state.retryAt, '2026-12-12T00:10:00.000Z');
  t = new Date('2026-12-12T00:10:00Z');
  const second = await x.backup.nightly();
  assert.equal(second.attempt, 2, 'counted from the pending retry, not from the day');
  assert.equal(x.state.lastPassDay, '2026-12-11', 'still the night of the 11th');
  t = new Date('2026-12-12T00:40:00Z');
  assert.equal((await x.backup.nightly()).ok, true);
  assert.equal(nightlyDue(new Date('2026-12-12T23:40:00Z'), '23:40', x.state.lastPassDay, x.state.retryAt), true, 'the night of the 12th is not skipped');
});
