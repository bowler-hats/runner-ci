// The panel's reading of GitHub: registers, report, machines, pace, and whole rounds against a fake GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, createTokens } from '../images/clock/github.mjs';
import { readConfig, PERMISSIONS, FILES } from '../images/clock/panel/config.mjs';
import { createMachines, machineOf, GRACE } from '../images/clock/panel/machines.mjs';
import { createReader, pace, awaitsSignature, hasFailed, askOf, riskOf, frenchOf, madeIn, roundSleep, FAST, IDLE, SLOWEST } from '../images/clock/panel/reader.mjs';
import { readRegister, statusOf, shortTitle } from '../images/clock/panel/registers.mjs';
import { readReport, readDue, readSpending, readPlan } from '../images/clock/panel/report.mjs';
import { world, fakeFetch, KEYS, REGISTER, ARCHIVE, REPORT, WANTED, THREAD } from './panel-fake.mjs';

const quiet = { info() {}, warn() {}, error() {} };
function make(w, { env = {}, versions, machines, sleep } = {}) {
  const now = () => w.now, fetch = fakeFetch(w), config = readConfig({ PANEL_ORG: 'acme', PANEL_CLOCK_URL: 'http://clock:8787', PANEL_SIGN_PAGE: 'https://sign.example/', ...env });
  sleep ??= async (ms) => { throw Object.assign(new Error('wait'), { until: w.now + ms }); };
  const client = createClient({ fetch, sleep, now, cacheLimit: 1_000_000 });
  return createReader({ config, client, tokens: createTokens({ client, app: { id: 1, pem: KEYS.privateKey }, now }), machines: machines ?? createMachines({ now }), log: quiet, versions, now, fetch });
}

test('config: read only, no access to the code but the named files; a bad value names its variable', () => {
  assert.ok(Object.values(PERMISSIONS).every((v) => v === 'read'));
  assert.ok(!('contents' in PERMISSIONS));
  assert.ok(FILES.length <= 10, 'GitHub allows ten files');
  assert.throws(() => readConfig({}), /PANEL_ORG/);
  assert.throws(() => readConfig({ PANEL_ORG: 'a b' }), /PANEL_ORG/);
  assert.throws(() => readConfig({ PANEL_ORG: 'acme', PANEL_SIGN_PAGE: 'javascript:alert(1)' }), /PANEL_SIGN_PAGE/);
  assert.throws(() => readConfig({ PANEL_ORG: 'acme', PANEL_PORT: '0' }), /PANEL_PORT/);
  assert.equal(readConfig({ PANEL_ORG: 'acme', PANEL_PASSWORD: 'short' }).passwordShort, true);
  assert.equal(readConfig({ PANEL_ORG: 'acme', PANEL_PASSWORD: 'short' }).password, undefined);
});

test('register: counts, batches and what waits for the owner', () => {
  const r = readRegister(REGISTER, ARCHIVE);
  assert.deepEqual([r.done, r.todo, r.later], [2, 2, 1], 'a line found in both files counts once');
  assert.deepEqual(r.owner, [{ id: 'AB-2', title: 'Choose a colour' }]);
  assert.deepEqual(r.lots, [{ id: 'L1', state: 'run', title: 'First thing to do : with a long tail that is cut' }]);
  assert.deepEqual(readRegister(''), { done: 0, todo: 0, later: 0, told: false, unread: 'forme non reconnue', owner: [], lots: [] });
  assert.equal(r.unread, null);
  assert.equal(readRegister(REGISTER.replaceAll('| ID |', '| Code |'), ARCHIVE).unread, 'forme non reconnue', 'closed lines of the archive do not make it finished');
  assert.equal(readRegister(REGISTER.replace('| AB-1 |', '| 12 |')).unread, '1 ligne non reconnue');
  assert.equal(readRegister('| ID | Ligne | Statut |\n|---|---|---|\n', ARCHIVE).unread, null, 'a table with no line left is read');
  const other = readRegister('| ID | P | Nature | Ligne | Exécutant | Statut |\n|---|---|---|---|---|---|\n| AB-1 | V | sécurité | Watch it | Claude | ouvert |\n| AB-2 | P1 | image | Sign the thing | Alice (signature) | ouvert |');
  assert.deepEqual([other.todo, other.later, other.owner], [1, 1, [{ id: 'AB-2', title: 'Sign the thing' }]], 'columns are found by their name');
  for (const [w, n] of [['C puis R', 0], ['Claude ; Alice', 0], ['R→C', 1], ['maintainer', 1], ['—', 0]]) assert.equal(readRegister(`| ID | Ligne | Qui | Statut |\n|---|---|---|---|\n| AB-1 | x | ${w} | ouvert |`).owner.length, n, w);
  assert.deepEqual([r.told, readRegister('| ID | Ligne | Statut |\n|---|---|---|\n| AB-1 | x | ouvert |').told], [true, false]);
  // A register read in part is said too: each of these hides open lines behind a table that is read.
  const H = '| ID | Prio | Ligne | Qui | Statut |\n|---|---|---|---|---|\n', L = '| AB-7 | P1 | b | R | ouvert |', A = '| ID | Ligne | Statut |\n|---|---|---|\n| AB-9 | x | fait |\n';
  for (const [t, why, a = A] of [[`${H}\n${L}`, '1 ligne non reconnue'], [`${H}<!-- x -->\n${L}\n${L}`, '2 lignes non reconnues'], [`${H}\n${H.replace('ID', 'Code')}${L}`, '1 ligne non reconnue'], [`${H}\n${H.replace('ID', '**ID**')}| **AB-7** | P1 | b | R | ouvert |`, '1 ligne non reconnue'], [`${H}\n- AB-7 : b, ouvert`, '1 ligne non reconnue'], [`${H}| **AB-7** | P1 | b | R | ouvert |`, '1 ligne non reconnue'],
    [H + L, 'archive non trouvée', null], [H + L, 'archive non reconnue', '# Archive'], [H + L, '1 ligne de l’archive non reconnue', A.replace('AB-9', '**AB-9**')], [H + L, null], [`${H}${L}\n\nAB-7 waits, see \`AB-9\`.\n- Batch of AB-7`, null]]) {
    const x = readRegister(t, a); assert.equal(x.unread, why, t);
    assert.equal(x.owner.length, why ? 0 : 1, 'nothing to decide is taken from a register that is not read');
  }
  const last = readRegister(H.replace('Statut |', 'Statut | Note |') + '| AB-7 | V | b | C | à décider : proposed | fait hier |\n| AB-8 | P1 | c | C | à décider | x |');
  assert.deepEqual([last.done, last.later, last.owner.map((x) => x.id)], [0, 1, ['AB-8']], 'the status is found by its name, and says what is to be decided');
  assert.equal(readRegister('| ID | Ligne | Genre | Statut |\n|---|---|---|---|\n').told, true);
  for (const [s, w] of [['fait #1', 'closed'], ['tranché en partie', 'open'], ['tranché', 'closed'], ['veille', 'later'], ['en attente de X', 'waiting'], ['à faire', 'open']]) assert.equal(statusOf(s), w, s);
  assert.equal(shortTitle('Make the thing work everywhere : details'), 'Make the thing work everywhere');
  assert.ok(shortTitle('word '.repeat(40)).length <= 80);
});

test('report: gaps, and expiry dates with their page only when it is https', () => {
  const issue = { body: REPORT, html_url: 'u' }, r = readReport(issue);
  assert.deepEqual([r.at, r.total], ['2026-01-05T09:00:00Z', 2]);
  assert.deepEqual(r.list[0], { urgent: true, repo: 'organisation', text: 'setting x off | on', url: 'https://github.com/acme' });
  assert.equal(readReport({ body: 'something else' }), null);
  const due = readDue(issue, WANTED);
  assert.deepEqual(due.map((d) => d.name), ['TOKEN_A', 'TOKEN_B', 'example.org', 'TOKEN_C'], 'soonest first, unknown last');
  assert.equal(due[0].page, null, 'no javascript: address');
  assert.equal(due[3].at, null);
  assert.equal(readDue(issue, null).length, 2, 'without the file: names and dates');
  assert.deepEqual(readDue({ body: '<!-- etat: {broken} -->' }, 'x'), []);
});

const T0 = Date.parse('2026-01-05T09:00:00Z');
const spent = (o) => ({ body: `<!-- etat: ${JSON.stringify({ depenses: o })} -->` });
const GH = { t: T0, m: '2026-01', u: 12.4, l: 60, p: 'actions' }, JUDGE = { t: T0, m: '2026-01', u: 8.1, l: 30, d: '2026-01-01', j: {} };

test('spending: each part with its date; what is missing or misshapen is null, never zero', () => {
  assert.deepEqual(readSpending(spent({ github: GH, juge: { ...JUDGE, i: 2 }, fils: { d: '2025-12-15' } })), {
    github: { at: '2026-01-05T09:00:00.000Z', month: '2026-01', used: 12.4, limit: 60, product: 'Actions', extra: 0 },
    judge: { at: '2026-01-05T09:00:00.000Z', month: '2026-01', used: 8.1, limit: 30, since: '2026-01-01', partial: true, full: false }, threads: null, paused: '2025-12-15' });
  const threads = (o) => readSpending(spent({ fils: { ...GH, l: 150, ...o } }));
  assert.deepEqual(threads({ i: 1 }), { github: null, judge: null, threads: { at: '2026-01-05T09:00:00.000Z', month: '2026-01', used: 12.4, limit: 150, partial: true, full: false }, paused: null });
  assert.deepEqual([threads({ x: T0 }).threads.full, threads({ u: 0 }).threads.used, threads({ u: 'x' })], [true, 0, null]);
  assert.equal(threads({ d: '2025-12-15' }).paused, null, 'a figure read says the pause is over');
  const s = readSpending(spent({ github: { ...GH, u: '<b>' }, juge: { ...JUDGE, x: T0, d: 'x' } }));
  assert.equal(s.github, null);
  assert.deepEqual([s.judge.full, s.judge.since, s.paused], [true, null, null]);
  const github = (o) => readSpending(spent({ github: { ...GH, ...o }, fils: { d: '2025-12-15' } })).github;
  for (const o of [{ t: 1e20 }, { t: -1 }, { t: null }, { u: -1 }, { l: -1 }, { l: undefined }, { l: null }, { m: '2026' }]) assert.equal(github(o), null, JSON.stringify(o));
  assert.deepEqual(['git_lfs', 'actions_storage', 'constructor', '<b>'].map((p) => github({ p }).product), ['gros fichiers', 'actions storage', 'constructor', null]);
  assert.deepEqual([github({ h: 3 }).extra, github({ h: -3 }).extra], [3, 0]);
  for (const e of [1e20, null, '']) assert.equal(readDue({ body: `<!-- etat: ${JSON.stringify({ perissables: { P: { e } } })} -->` })[0].at, null, `no date, neither 1970 nor a stopped round: ${e}`);
  for (const x of [{ body: REPORT }, { body: '<!-- etat: {broken} -->' }, spent({}), spent('x'), undefined]) assert.equal(readSpending(x), null);
});

const WEEK_END = T0 + 3 * 864e5, planned = (o, x) => ({ title: 'Forfait Claude', body: `Text.\n<!-- forfait: ${JSON.stringify({ t: T0, p: 60, r: WEEK_END, ...o })} -->`, ...x });

test('plan: read from the issue of its name; another shape, a share out of bounds or a date to come is null', () => {
  const read = (o, x) => readPlan([planned(o, x)], T0);
  assert.deepEqual(read({ s: { p: 30, r: T0 + 36e5 }, m: [{ n: 'Fable', p: 95, r: T0 + 864e5 }, { n: '<b>', p: 5 }, { n: 'x', p: 'y' }, null, { p: 5 }, { n: null, p: 5 }, { n: ['A'], p: 5 }] }), {
    at: '2026-01-05T09:00:00.000Z', used: 60, resets: '2026-01-08T09:00:00.000Z', session: { used: 30, resets: '2026-01-05T10:00:00.000Z' }, models: [{ name: 'Fable', used: 95, resets: '2026-01-06T09:00:00.000Z' }] });
  assert.deepEqual([read({ s: { p: 101, r: T0 + 1 }, m: 'x' }).session, read({ s: { p: 5 } }).session, read({ m: 'x' }).models], [null, null, []]);
  for (const r of [null, 'x', T0 - 1, T0 + 9 * 864e5, 1e20]) assert.equal(read({ r }).resets, null, `no such reset: ${r}`);
  for (const o of [{ p: -1 }, { p: 101 }, { p: '60' }, { p: null }, { t: 0 }, { t: null }, { t: T0 + 6.1e5 }, { t: 1e20 }]) assert.equal(read(o), null, JSON.stringify(o));
  assert.equal(read({ t: T0 + 5.9e5 }).at, new Date(T0 + 5.9e5).toISOString());
  assert.equal(read({ t: T0 + 6.1e5 }, { updated_at: '2026-01-05T08:00:00Z' }).at, '2026-01-05T08:00:00.000Z', 'a clock ahead: the time GitHub gives');
  assert.equal(read({ r: T0 + 1 }).resets, '2026-01-05T09:00:00.001Z');
  for (const x of [{ title: 'Forfait' }, { pull_request: {} }, { body: null }, { body: '<!-- forfait: {broken} -->' }, { body: '<!-- forfait: null -->' }]) assert.equal(read({}, x), null, JSON.stringify(x));
  assert.equal(readPlan([planned({}, { body: 'a namesake' }), planned({ p: 7 })], T0).used, 7);
});

test('plan: read with the report, in the same answer; its limit reached is a problem until the reset, however old the reading', async () => {
  const w = world(), r = make(w), plain = await r.round().then(() => r.state());
  assert.equal(plain.plan, null);
  w.issues.tower = [...w.issues.tower, planned({ t: w.now, p: 99, r: w.now + 864e5 })];
  const spent = () => r.state().broken.some((b) => b.key === 'spent:plan');
  w.now += 61_000; await r.round();
  assert.deepEqual([r.state().plan.used, spent()], [99, false]);
  w.issues.tower = [w.issues.tower[0], planned({ t: w.now, p: 100, r: w.now + 864e5 })];
  w.now += 61_000; await r.round();
  assert.ok(spent());
  w.now += 20 * 36e5; await r.round();
  assert.ok(spent(), 'a share only grows until the reset');
  w.now += 5 * 36e5; await r.round();
  assert.ok(!spent(), 'reset');
  w.issues.tower = [w.issues.tower[0], planned({ t: w.now, p: 100, r: null })];
  w.now += 61_000; await r.round();
  assert.ok(spent(), 'no reset said: a fresh reading holds');
  w.now += 3 * 36e5; await r.round();
  assert.ok(!spent());
  w.issues.tower = []; w.now += 61_000; await r.round();
  assert.equal(r.state().plan, null, 'gone with the report');
});

test('spending: a limit reached is a problem this month only; GitHub stops, the judge only stays silent', async () => {
  const seen = async (o) => {
    const w = world(), report = w.issues.tower[0];
    report.body = report.body.replace(/<!-- etat[^]*/, '') + spent(o).body;
    const r = make(w);
    await r.round();
    return r.state();
  };
  const near = await seen({ github: GH, juge: JUDGE, fils: GH });
  assert.equal(near.spending.github.used, 12.4);
  assert.ok(!near.broken.some((b) => b.key?.startsWith('spent:')));
  const over = (await seen({ github: { ...GH, u: 60 }, juge: { ...JUDGE, x: T0 }, fils: { ...GH, x: T0 } })).broken.filter((b) => b.key?.startsWith('spent:'));
  assert.deepEqual(over.map((b) => [b.key, !!b.stop]), [['spent:github', true], ['spent:judge', false], ['spent:threads', false]]);
  const none = await seen({ github: { ...GH, p: 'packages', u: 0, l: 0 }, juge: JUDGE });
  assert.ok(!none.broken.some((b) => b.key?.startsWith('spent:')), 'nothing spent on a budget of nothing');
  const past = await seen({ github: GH, juge: JUDGE, fils: { ...GH, m: '2025-12', x: T0 } });
  assert.ok(!past.broken.some((b) => b.key === 'spent:threads'), 'a limit of last month says nothing of this one');
  const packages = (await seen({ github: { ...GH, p: 'packages', u: 0.4, l: 0 }, juge: JUDGE })).broken.find((b) => b.key === 'spent:github');
  assert.deepEqual([!!packages.stop, packages.detail], [false, 'budget « paquets » : GitHub refuse la suite']);
  const old = await seen({ github: { ...GH, u: 60, t: T0 - 8 * 36e5 }, juge: { ...JUDGE, x: T0, t: T0 - 8 * 36e5 } });
  assert.ok(!old.broken.some((b) => b.key?.startsWith('spent:')), 'an old reading says nothing of today');
  const last = await seen({ github: { ...GH, m: '2025-12', u: 60 }, juge: { ...JUDGE, m: '2025-12', x: T0 } });
  assert.ok(!last.broken.some((b) => b.key?.startsWith('spent:')));
});

test('words of a pull request: signature awaited, reason, thread, failure', () => {
  const a = (message, title = 'garde juge') => [{ title, message }];
  assert.ok(awaitsSignature(a("needs the owner's approval of its head commit")));
  assert.ok(!awaitsSignature(a("needs the owner's approval of its head commit", 'other')));
  assert.ok(!awaitsSignature([...a("needs the owner's approval of its head commit"), ...a('sensitive draft: not asked yet')]));
  assert.equal(askOf('À valider par Alice : adds a right\nmore'), 'adds a right');
  assert.equal(riskOf('Risk: low'), 'low');
  assert.equal(frenchOf('What: x\n\n## Détail (français)\n\n- **Un** `outil` de plus. Et la suite.\nRelecture: y'), 'Un outil de plus.');
  assert.equal(frenchOf('## Détail (français)\n\nRelecture: y'), null);
  assert.equal(frenchOf('no section'), null);
  assert.equal(frenchOf('## Détail (français)\r\n\r\n1. Une phrase, p. ex. pliée\r\nsur [deux](https://x) lignes. Suite.'), 'Une phrase, p. ex. pliée sur deux lignes.');
  assert.match(frenchOf(`## Détail (français)\n\n${'mot '.repeat(80)}`), /^(mot )+mot…$/);
  assert.deepEqual(madeIn(`x ${THREAD})`), { thread: THREAD, project: 'https://claude.ai/code/project/chan_01Abc' });
  assert.equal(madeIn('https://claude.ai.evil.example/code/project/chan_1?thread=cmsg_1'), null);
  assert.ok(hasFailed([{ name: 'check', conclusion: 'failure' }], false));
  assert.ok(!hasFailed([{ name: 'check', conclusion: 'failure' }], true), 'a draft without its version yet');
  assert.ok(!hasFailed([{ name: 'juge', conclusion: 'failure' }], false), 'the judge asks, it does not fail');
});

test('pace: never faster than five seconds, slower as the quota runs down', () => {
  assert.equal(pace({ calls: 20, spent: 0, remaining: 5000, resetIn: 3_600_000 }), FAST);
  assert.equal(pace({ calls: 200, spent: 0, remaining: 5000, resetIn: 1 }), 20_000);
  assert.equal(pace({ calls: 20, spent: 20, remaining: 5000, resetIn: 3_600_000 }), (20 * 3_600_000) / 4700);
  assert.equal(pace({ calls: 20, spent: 20, remaining: 200, resetIn: 3_600_000 }), SLOWEST);
  assert.ok(IDLE > SLOWEST);
});

test('machines: a place per container, a missing one is noticed, a redeployment is not taken for more machines', () => {
  let t = 0;
  const m = createMachines({ now: () => t }), name = (id, i = 1, kind = 'docker') => `${kind}-host-${id.repeat(12)}-r${i}`;
  assert.deepEqual(machineOf('GitHub Actions 12'), { where: 'github', slot: null });
  m.see([name('a'), name('b'), name('c', 1, 'builder')]);
  t += 5000; m.see([name('a', 2), name('b', 2)]);
  assert.deepEqual(m.state().runners, ['a'.repeat(12), 'b'.repeat(12)]);
  t += GRACE + 1; m.see([name('d')]);
  assert.deepEqual(m.state().runners, ['d'.repeat(12), null], 'the new container takes a free place');
  assert.deepEqual(m.state().expected, { runners: 2, builders: 1 });
  t += 25 * 3_600_000; m.see([name('d')]);
  assert.deepEqual(m.state().expected, { runners: 1, builders: 1 }, 'a smaller stack is taken as such a day later');
  t += 48 * 3_600_000; m.see([]);
  assert.deepEqual(m.state().runners, [null]);
  assert.deepEqual(m.state().expected, { runners: 1, builders: 1 }, 'machines that are all gone stay expected');
  assert.deepEqual(createMachines({ now: () => t, kept: JSON.parse(JSON.stringify(m.keep())) }).state().expected, { runners: 1, builders: 1 });
  assert.doesNotThrow(() => createMachines({ kept: { runner: { slots: 'x', peaks: 3 } } }).see([name('a')]));
});

test('machines: one that leaves keeps its place empty, the others do not move; a refused list teaches nothing', () => {
  let t = 0;
  const m = createMachines({ now: () => t }), name = (id) => `docker-host-${id.repeat(12)}-r1`, at = (...l) => l.map((x) => x && x.repeat(12));
  const run = (min, ids, opts) => { for (let i = 0; i < min * 6; i++) { t += 10_000; m.see(ids.map(name), opts); } };
  run(11, ['a', 'b', 'c']);
  run(2, ['b', 'c']);
  assert.deepEqual([m.state().runners, m.state().expected.runners], [at(null, 'b', 'c'), 3]);
  run(2, ['d', 'b', 'c']);
  assert.deepEqual(m.state().runners, at('d', 'b', 'c'), 'the new one takes the empty place');
  // A redeployment: the old ones and the new ones are online together for four minutes.
  run(4, ['d', 'b', 'c', 'e', 'f', 'a']);
  run(3, ['e', 'f', 'a']);
  assert.deepEqual([m.state().runners, m.state().expected.runners], [at('e', 'f', 'a'), 3]);
  run(30 * 60, ['e'], { whole: false });
  assert.equal(m.state().expected.runners, 3);
  run(11, ['e', 'f', 'a', 'b']);
  assert.equal(m.state().expected.runners, 4, 'one more that stays is counted');
});

test('a register whose archive cannot be read is said, today and in what it closed in a week', async () => {
  const projectOf = async (f) => { const w = world(); w.before = { 'dev/AVANCEMENT.md': REGISTER, 'dev/AVANCEMENT-clos.md': '' }; f(w); const r = make(w); await r.round(); return r.state().projects.map((p) => [p.unread, p.week]); };
  assert.deepEqual(await projectOf((w) => { delete w.files['widget/dev/AVANCEMENT-clos.md']; }), [['archive non trouvée', null]]);
  assert.deepEqual(await projectOf((w) => { w.before['dev/AVANCEMENT.md'] = '# Other form'; }), [[null, null]]);
});

test('a round: jobs, signatures, versions, breakdowns, report, topics and projects', async () => {
  const w = world(), r = make(w);
  w.before = { 'dev/AVANCEMENT.md': REGISTER.replace('fait v1.0.0 |\n## B', 'à faire |\n## B'), 'dev/AVANCEMENT-clos.md': '' };
  const { ok, wait } = await r.round();
  assert.ok(ok); assert.ok(wait >= FAST);
  const s = r.state(), widget = s.repos.find((x) => x.name === 'widget');
  assert.deepEqual(s.repos.map((x) => x.name), ['tower', 'widget']);
  assert.deepEqual(s.jobs.map((j) => [j.id, j.state, j.where, j.slot, j.pr]), [[1, 'run', 'builder', 'c'.repeat(12), 1], [2, 'queue', 'runner', null, 1]], 'dynamic runs and finished jobs are left out');
  assert.deepEqual(s.machines, { runners: ['a'.repeat(12), 'b'.repeat(12)], builders: ['c'.repeat(12)], expected: { runners: 2, builders: 1 } });
  assert.equal(s.signatures.length, 1);
  assert.equal(s.signatures[0].link, `https://sign.example/#v=1&repo=acme%2Fwidget&rid=11&pr=1&sha=${'1'.repeat(40)}`);
  assert.deepEqual([s.signatures[0].why, s.signatures[0].says, s.signatures[0].act], ['adds a secret', 'adds a secret', 'sign']);
  assert.deepEqual(widget.prs.map((p) => [p.n, p.bot, p.failed, p.thread]), [[1, null, false, THREAD], [2, null, false, null], [3, 'Renovate', true, null]]);
  assert.deepEqual(widget.version, { tag: 'v1.2.3', at: '2026-01-05T08:00:00Z' });
  assert.deepEqual(s.broken.map((b) => b.what), ['widget : échec sur la branche principale', 'Repository gone is missing : deleted or moved'], 'the urgent issue is the urgent line of the report');
  assert.equal(s.gaps.list.length, 2);
  assert.equal(s.due.length, 4);
  assert.deepEqual(s.topics.map((t) => [t.url, t.prs.map((p) => p.n)]), [[THREAD, [1, 9]]]);
  assert.deepEqual(s.projects.map((p) => [p.name, p.done, p.todo, p.week, p.claude]), [['widget', 2, 2, 2, 'https://claude.ai/code/project/chan_01Abc']]);
  assert.deepEqual(s.services.map((x) => [x.text, x.ko]), [['à l’heure', false]]);
  assert.deepEqual(r.keep(), { 11: { tag: 'v1.2.3', at: '2026-01-05T08:00:00Z' } });
  assert.ok(w.calls.every((c) => c.method === 'GET' || /access_tokens$/.test(c.path)), 'nothing is written to GitHub');
  assert.equal(w.calls.filter((c) => /access_tokens$/.test(c.path)).length, 1);
  assert.doesNotMatch(JSON.stringify(s), /ghs_|PRIVATE KEY/);
  const read = new Set(w.calls.filter((c) => c.path.includes('/contents/')).map((c) => c.path.split('/contents/')[1]));
  assert.ok([...read].every((f) => FILES.includes(f)), 'no other file is asked for');
});

test('the second round costs nothing of the quota when nothing changed', async () => {
  const w = world(), r = make(w);
  await r.round(); w.now += 60_000; await r.round(); // the first reading of the default branch goes further back
  const left = w.limits.remaining;
  w.now += 60_000;
  assert.ok((await r.round()).ok);
  assert.equal(w.limits.remaining, left);
});

test('a signature whose request names no reason for the owner says its French sentence, and keeps its risk line', async () => {
  const w = world();
  w.pulls.widget[0].body = 'Risk: a new key\n\n## Détail (français)\n\nUne clé de plus. Suite.';
  const r = make(w);
  await r.round();
  assert.deepEqual([r.state().signatures[0].says, r.state().signatures[0].why], ['Une clé de plus.', 'a new key']);
});

test('without the sign page or the files, the board still says what it knows', async () => {
  const w = world(), r = make(w, { env: { PANEL_SIGN_PAGE: '', PANEL_CLOCK_URL: '' } });
  w.fail = (path) => (path.includes('/contents/') ? new Response('{"message":"Resource not accessible by integration"}', { status: 403 }) : undefined);
  assert.ok((await r.round()).ok);
  const s = r.state();
  assert.deepEqual([s.signatures[0].act, s.signatures[0].link], ['read', 'https://github.com/acme/widget/pull/1']);
  assert.deepEqual([s.projects, s.services, s.due.length], [[], [], 2]);
});

test('troubles: App not installed, quota used up, one repository refused, runners refused, clock away, report late', async () => {
  let w = world(), r = make(w);
  w.missing = true;
  assert.deepEqual(await r.round(), { wait: 15_000, ok: false, missing: true, trouble: { text: 'l’appli du panneau n’est plus installée' } });

  w = world(); r = make(w); await r.round(); w.now += 5000;
  w.fail = () => new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(w.now / 1000 + 600) } });
  const { trouble } = await r.round();
  assert.equal(trouble.text, 'limite de GitHub atteinte');
  assert.ok(Math.abs(Date.parse(trouble.until) - w.now - 600_000) <= 2000);
  const calls = w.calls.length, wait = (await r.round()).wait;
  assert.ok(wait > 500_000, 'waits until GitHub says');
  assert.equal(w.calls.length, calls, 'and asks nothing meanwhile');

  w = world(); r = make(w); w.partial = true; w.clock = null;
  w.fail = (path) => (path.startsWith('/repos/acme/widget/') || path.startsWith('/orgs/') ? new Response('{"message":"no"}', { status: 403 }) : undefined);
  for (let i = 0; i < 3; i++) { assert.ok((await r.round()).ok); w.now += 60_000; }
  w.now += 8 * 3_600_000;
  const s = r.state(), what = s.broken.map((b) => b.what).join();
  assert.equal(s.repos.find((x) => x.name === 'widget').unread, 'GitHub en refuse la lecture');
  assert.ok(what.includes('widget : dépôt non lu'));
  for (const t of ['Dépôts manquants', 'Machines du serveur illisibles', 'Contrôle à l’arrêt']) assert.ok(what.includes(t), t);
  assert.equal(s.services[0].ko, true);
});

const refuse = (status, body = '{"message":"no"}') => new Response(body, { status });
const rounds = async (w, r, n, step = 60_000) => { let x; for (let i = 0; i < n; i++) { x = await r.round(); w.now += step; } return x; };
const whats = (r) => r.state().broken.map((b) => b.what);

test('nothing readable is never "all is well"; one repository in trouble does not hold the others', async () => {
  let w = world(), r = make(w);
  w.fail = (path) => (path.startsWith('/repos/') ? refuse(403) : undefined);
  await r.round();
  assert.deepEqual(r.state().broken.map((b) => [b.what, b.stop]), [['2 dépôts non lus', true]]);

  w = world(); r = make(w);
  w.repos.push({ ...w.repos[0], id: 20, name: 'third', full_name: 'acme/third' });
  for (const k of ['pulls', 'closed', 'runs', 'main', 'issues']) w[k].third = [];
  await rounds(w, r, 1);
  w.fail = (path) => (path.startsWith('/repos/acme/widget/') ? refuse(502) : undefined);
  assert.ok((await rounds(w, r, 4)).ok, 'the board goes on');
  let s = r.state();
  assert.equal(s.repos.find((x) => x.name === 'widget').unread, 'GitHub ne répond pas');
  assert.ok(whats(r).includes('widget : dépôt non lu'));
  assert.equal(s.signatures.length, 1, 'what was waiting still waits');
  assert.equal(s.jobs.length, 0, 'its jobs may be long finished');
  w.fail = () => refuse(502);
  const out = await rounds(w, r, 1);
  assert.deepEqual([out.ok, out.trouble], [false, { text: 'GitHub ne répond pas' }]);
  w.fail = (path) => (path.startsWith('/repos/') ? refuse(401) : undefined);
  assert.equal((await r.round()).trouble.text, 'GitHub refuse la clé du panneau');
});

test('a repository that leaves the list is said for a day; an archived one just leaves', async () => {
  const w = world(), r = make(w), all = w.repos;
  w.issues.tower[0].body = w.issues.tower[0].body.replace(/<!-- etat[^]*/, '') + spent({ fils: { d: '2025-12-15' } }).body;
  await r.round(); w.now += 6 * 60_000;
  w.repos = [all[1]];
  await r.round();
  assert.match(r.state().repos.find((x) => x.name === 'widget').unread, /^disparu/);
  assert.equal(r.state().signatures.length, 1);
  assert.ok(whats(r).includes('widget : dépôt non lu'));
  w.now += 25 * 3_600_000; await r.round();
  assert.deepEqual(r.state().repos.map((x) => x.name), ['tower']);
  w.repos = all; w.now += 6 * 60_000; await r.round();
  w.repos = [{ ...all[0], archived: true }, all[1]]; w.now += 6 * 60_000; await r.round();
  assert.deepEqual(r.state().repos.map((x) => x.name), ['tower']);
  assert.ok(r.state().spending);
  w.now += 4 * 60_000; await r.round();                  // the report read again, the list not yet
  w.repos = [{ ...all[1], archived: true }]; w.now += 90_000; await r.round();
  assert.equal(r.state().spending, null, 'gone with the repository of the report');
});

test('the default branch: failures of runs a bot launches count, a trial by hand neither fails nor hides, an old failure is not lost', async () => {
  const on = (id, workflow_id, event, conclusion, type, extra) => ({ id, workflow_id, name: `w${workflow_id}`, event, status: 'completed', conclusion, actor: { login: type === 'Bot' ? 'acme-clock[bot]' : 'someone', type }, updated_at: '2026-01-05T09:00:00Z', html_url: 'u', ...extra });
  const w = world(), r = make(w), failed = () => r.state().broken.filter((b) => b.what.endsWith('échec sur la branche principale')).map((b) => b.detail).sort();
  w.main.widget = [
    on(9, 1, 'workflow_dispatch', 'failure', 'Bot'),
    on(8, 2, 'workflow_dispatch', 'failure', 'User'), on(7, 2, 'schedule', 'failure', 'User'),
    on(6, 3, 'workflow_dispatch', 'failure', 'User'), on(5, 3, 'push', 'success', 'User'),
    on(4, 4, 'workflow_dispatch', 'success', 'User'), on(3, 4, 'schedule', 'failure', 'User'),
  ];
  await r.round();
  assert.deepEqual(failed(), ['w1', 'w2']);
  assert.equal(new Set(r.state().broken.filter((b) => b.repo === 'widget').map((b) => b.key)).size, 2, 'each keeps a name of its own, for its window');
  let again = on(9, 1, 'workflow_dispatch', 'failure', 'Bot');
  w.fail = (path) => { const x = /\/actions\/runs\/(\d+)$/.exec(path); return x ? new Response(JSON.stringify(Number(x[1]) === 9 ? again : on(7, 2, 'schedule', 'failure', 'User')), { status: 200 }) : undefined; };
  w.main.widget = [on(20, 5, 'push', 'success', 'User')];
  w.now += 60_000; await r.round();
  assert.deepEqual(failed(), ['w1', 'w2'], 'pushed out of the page, still failed');
  again = { ...again, conclusion: 'success' };
  w.now += 60_000; await r.round();
  assert.deepEqual(failed(), ['w2'], 'run again with success');
  w.now += 8 * 24 * 3_600_000; await r.round();
  assert.deepEqual(failed(), []);
});

test('runners refused after having been read: the list is said unreadable, no machine is called missing', async () => {
  const w = world(), r = make(w);
  Object.assign(w.jobs[501][1], { status: 'in_progress', runner_name: w.runners[0].name }); // the only runner still seen, by its job
  await r.round(); w.now += 10 * 60_000; await r.round(); w.now += 60_000;
  w.fail = (path) => (path.startsWith('/orgs/') ? refuse(403) : undefined);
  await r.round();
  const { machines } = r.state();
  assert.deepEqual([machines.unread, machines.expected.runners], [true, 2]);
  assert.ok(whats(r).includes('Machines du serveur illisibles'));
  await rounds(w, r, 30 * 12, 5 * 60_000);
  assert.equal(r.state().machines.expected.runners, 2, 'a day and more of refusals does not lower what is expected');
  // Away for a moment, the list read before stands; for long, it is said.
  const w2 = world(), r2 = make(w2);
  await r2.round(); w2.now += 20_000;
  w2.fail = (path) => (path.startsWith('/orgs/') ? refuse(503) : undefined);
  assert.ok((await r2.round()).ok); assert.equal(r2.state().machines.unread, undefined);
  assert.ok((await rounds(w2, r2, 3, 20_000)).ok); assert.equal(r2.state().machines.unread, true);
});

test('a judge that failed without asking for a signature is a failed check; a draft it has not judged is not', async () => {
  const w = world(), r = make(w), failed = () => r.state().repos.find((x) => x.name === 'widget').prs[0].failed;
  w.annotations[100] = [{ title: 'garde juge', message: 'the judge could not answer' }];
  await r.round();
  assert.deepEqual([failed(), r.state().signatures.length], [true, 0]);
  const w2 = world(), r2 = make(w2);
  w2.annotations[100] = [{ title: 'garde juge', message: 'judged draft: not asked yet; rerun this job' }];
  await r2.round();
  assert.equal(r2.state().repos.find((x) => x.name === 'widget').prs[0].failed, false);
});

test('a report closed or changed is said, and found again within minutes; the urgent issue shows when the report has no urgent line', async () => {
  const w = world(), r = make(w), kept = w.issues.tower;
  kept[0].body = kept[0].body.replace(/<!-- etat[^]*/, '') + spent({ fils: { d: '2025-12-15' } }).body;
  await r.round(); w.now += 61_000;
  assert.ok(r.state().spending);
  w.issues.tower = [];
  await r.round();
  assert.equal(r.state().spending, null);
  assert.ok(whats(r).includes('Contrôle introuvable'));
  w.issues.tower = [{ ...kept[0], body: REPORT.replace('| urgent |', '| écart |') }, kept[1]];
  w.now += 5 * 60_000; await r.round();
  assert.ok(!whats(r).includes('Contrôle introuvable'));
  const alert = r.state().broken.find((b) => b.alert);
  assert.deepEqual([alert.what, alert.detail], ['Repository gone is missing : deleted or moved', 'a kind of trouble'], 'what is concerned, then the kind of trouble');
  const same = '| urgent | R1 | (org) | setting `x` off \\| on | [lien](https://github.com/acme) |';
  w.issues.tower = [kept[0], { ...kept[1], body: `${same}\n| urgent | VIS | widget | now public | [x](https://github.com/acme) |` }];
  w.now += 5 * 60_000; await r.round();
  assert.deepEqual(r.state().broken.filter((b) => b.alert).map((b) => [b.what, b.repo]), [['widget : now public', 'widget']], 'each case of an issue, but not the one the report already gives');
  w.issues.tower = [{ ...kept[0], body: 'another form' }];
  w.now += 61_000; await r.round();
  assert.ok(whats(r).includes('Contrôle introuvable'));
});

test('a clock never reached is not said on time', async () => {
  const w = world(), r = make(w);
  w.clock = null;
  await r.round();
  assert.equal(r.state().services[0].text, 'pas encore lue');
});

test('GitHub away while the token has to be renewed is not said as a limit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = world(), r = make(w, { sleep: roundSleep(() => false, () => w.now) }), wait = async (p) => { let done; p.finally(() => { done = true; }); while (!done) { t.mock.timers.tick(1000); await new Promise((x) => setImmediate(x)); } return p; };
  await wait(r.round()); w.now += 3_600_000;
  w.fail = () => refuse(502);
  assert.deepEqual((await wait(r.round())).trouble, { text: 'GitHub ne répond pas' });
  await assert.rejects(roundSleep(() => false, () => 1000)(60_000), (e) => e.until === 61_000);
});

test('a list of repositories that does not come, or a repository that never answers, does not hold the board', async (t) => {
  const w = world(), r = make(w);
  w.repos.push({ ...w.repos[0], id: 20, name: 'third', full_name: 'acme/third' });
  for (const k of ['pulls', 'closed', 'runs', 'main', 'issues']) w[k].third = [];
  await r.round(); w.now += 6 * 60_000;
  w.fail = (path) => (path === '/installation/repositories' ? refuse(502) : undefined);
  assert.ok((await r.round()).ok);
  assert.equal(r.state().repos.length, 3);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  w.fail = (path) => (path.startsWith('/repos/acme/widget/') ? new Promise(() => {}) : undefined);
  let done = null;
  r.round().then((x) => { done = x; });
  for (let i = 0; i < 40 && !done; i++) { t.mock.timers.tick(1000); await new Promise((x) => setImmediate(x)); }
  assert.ok(done?.ok);
});

test('the repository of the report away at the first reading: asked again a minute later', async () => {
  const w = world(), r = make(w);
  w.fail = (path) => (path === '/repos/acme/tower/issues' ? refuse(502) : undefined);
  await r.round();
  assert.equal(r.state().gaps, null);
  w.fail = () => undefined; w.now += 61_000;
  await r.round();
  assert.equal(r.state().gaps.total, 2);
});
