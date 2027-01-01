// The board's script, run without a browser: a page of empty elements, enough for the words, the windows and the fold of
// the right column. The drawing itself (sizes, colors, hover) is looked at in a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../images/clock/panel/public/panel.js', import.meta.url), 'utf8');
function element(id = '') {
  return { id, dataset: {}, style: {}, hidden: false, innerHTML: '', textContent: '', className: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0, open: false, classList: { toggle() {} }, setAttribute() {}, focus() {}, querySelector: () => null, querySelectorAll: () => [], showModal() { this.open = true; }, close() { this.open = false; }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) };
}
function page() {
  const known = new Map(), lists = {}, column = element();
  const one = (s) => { if (!known.has(s)) known.set(s, Object.assign(element(s.replace(/^#/, '')), { parentElement: column })); return known.get(s); };
  const document = { querySelector: one, querySelectorAll: (s) => lists[s] ?? [], addEventListener() {}, contains: () => true, body: element(), documentElement: element(), activeElement: null };
  const c = vm.createContext({ document, addEventListener() {}, setInterval() {}, localStorage: { getItem: () => null, setItem() {} }, CSS: { escape: (x) => x }, innerWidth: 1000, innerHeight: 800, console });
  vm.runInContext(code, c);
  return { one, known, lists, column, context: c, run: (x) => vm.runInContext(x, c), render: (s) => { c.state = s; vm.runInContext('render(state)', c); } };
}
const live = readFileSync(new URL('../images/clock/panel/public/live.js', import.meta.url), 'utf8');
const at = () => new Date().toISOString(), days = (n) => new Date(Date.now() + n * 864e5).toISOString();
const sig = (repo, n) => ({ repo, n, title: `t${n}`, at: at(), link: 'https://x', act: 'sign' });
const state = (extra = {}) => ({ at: at(), org: 'acme', server: 'serveur', machines: { runners: ['a', 'b'], builders: ['c'], expected: { runners: 2, builders: 1 } }, repos: [{ name: 'widget', prs: [] }], jobs: [], signatures: [], broken: [], services: [], gaps: null, due: [], topics: [], projects: [], ...extra });

test('verdict: all well, slowed, stopped; a machine gone is named, one that cannot be read is not called missing', () => {
  const p = page(), says = () => [p.one('#verdict').innerHTML, p.one('#why').innerHTML];
  p.render(state());
  assert.deepEqual(says(), ['Tout roule', 'aucun problème']);
  p.render(state({ machines: { runners: [null, 'b'], builders: ['c'], expected: { runners: 2, builders: 1 } } }));
  assert.deepEqual(says(), ['Ça gêne', '1 runner du serveur hors ligne']);
  assert.match(p.one('#runners').innerHTML, /Runner 1<.*hors ligne.*Runner 2<.*libre/);
  p.render(state({ machines: { runners: [null, null], builders: ['c'], expected: { runners: 2, builders: 1 } } }));
  assert.equal(says()[0], 'Bloqué');
  p.render(state({ machines: { runners: [null, null], builders: [null], expected: { runners: 2, builders: 1 }, unread: true } }));
  assert.equal(says()[0], 'Tout roule', 'the server says by itself that the list is refused');
  assert.match(p.one('#runners').innerHTML, /état inconnu/);
  p.render(state({ machines: { runners: [], builders: [], expected: { runners: 0, builders: 0 }, unread: true } }));
  assert.match(p.one('#builder').innerHTML, /état inconnu : liste illisible/);
});

test('no news: the verdict is the silence and its reason', () => {
  const p = page();
  p.render(state());
  p.run('const real = Date.now; Date.now = () => real() + 120000; S.trouble = "limite"; tick()');
  assert.deepEqual([p.one('#verdict').innerHTML, p.one('#why').innerHTML], ['Plus de nouvelles', 'limite']);
  p.run('linked = false; tick()');
  assert.equal(p.one('#why').innerHTML, 'le panneau ne répond plus');
  p.run('linked = true; without("clé refusée")');
  assert.equal(p.one('#why').innerHTML, 'clé refusée');
});

test('an open window stays on its signature or its problem when the list changes, and says when it is over', () => {
  const p = page(), body = () => p.one('#body').innerHTML, bad = (url) => ({ key: 'main:widget:1', what: 'widget : échec', detail: 'x', url });
  p.render(state({ signatures: [sig('widget', 1)], broken: [bad('u1')] }));
  p.run('open("sign:widget:1")');
  p.render(state({ signatures: [sig('other', 9), sig('widget', 1)] }));
  assert.match(body(), /widget · PR 1/);
  p.render(state({ signatures: [sig('other', 9)] }));
  assert.match(body(), /Signature plus attendue/);
  p.render(state({ broken: [bad('u1')] }));
  p.run('open("bad:main:widget:1")');
  p.render(state({ broken: [{ what: 'autre', detail: '', stop: true }, bad('u2')] }));
  assert.match(body(), /widget : échec/, 'failed again: the same problem');
});

test('the window of a running job is the same text from one second to the next: only the clocks in it move', () => {
  const p = page(), job = { id: 7, repo: 'widget', wf: 'check', name: 'tests', title: 't', state: 'run', where: 'runner', slot: 'a', created: at(), started: at(), pr: null, branch: 'main', url: 'https://x', steps: [{ name: 'One', start: at(), end: null }] };
  p.render(state({ jobs: [job] }));
  const first = p.run('detail("job:7", true)');
  p.run('const real = Date.now; Date.now = () => real() + 5000');
  assert.equal(p.run('detail("job:7", true)'), first);
  assert.match(first, /data-since/);
});

test('expiry dates: days of the calendar, and past ones said as past', () => {
  const p = page(), when = (d) => p.run(`when({ at: ${JSON.stringify(d)} })`);
  p.render(state());
  assert.deepEqual([when(days(-3)), when(days(0)), when(days(1)), when(days(30))], ['expiré depuis 3 jours', 'expire aujourd’hui', 'dans 1 jour', 'dans 30 jours']);
  // At ten in the evening, half past midnight is tomorrow, and this morning is today, but past.
  const evening = new Date(2026, 0, 5, 22).getTime();
  p.run(`Date.now = () => ${evening}`);
  const on = (...x) => new Date(...x).toISOString();
  assert.equal(when(on(2026, 0, 6, 0, 30)), 'dans 1 jour');
  p.render({ ...state(), at: on(evening), due: [{ name: 'T', at: on(2026, 0, 5, 8) }] });
  assert.match(p.one('#services').innerHTML, /class="svc ko" data-k="due:"><b>Échéances<\/b><span>T expire aujourd’hui/);
});

test('the right column: what does not fit is counted, versions go first and signatures last', () => {
  const p = page(), make = (n) => Array.from({ length: n }, () => element());
  const items = { '#out': make(8), '#failed': make(5), '#broken': make(5), '#sign': make(8) };
  for (const [z, l] of Object.entries(items)) p.lists[`${z} :is(.o,.f,.bad,.sig)`] = l;
  const shown = (z) => items[z].filter((e) => !e.hidden).length;
  Object.defineProperty(p.column, 'scrollHeight', { get: () => Object.keys(items).reduce((n, z) => n + shown(z), 0) * 10 });
  p.column.clientHeight = 120;
  p.render(state());
  assert.deepEqual(Object.keys(items).map(shown), [0, 1, 3, 8]);
  assert.deepEqual([p.one('#broken .more').textContent, p.one('#failed .more').textContent, p.one('#sign .more').hidden], ['+ 2 autres', '+ 4 autres dépôts', true]);
  const tight = []; p.one('#spend').classList = { toggle: (c, on) => tight.push(`${c} ${on}`) };
  p.render(state());
  assert.deepEqual(tight, ['tight false', 'tight true'], 'the spending is reduced');
  tight.length = 0;
  p.column.clientHeight = 1000;
  p.render(state());
  assert.deepEqual(Object.keys(items).map(shown), [8, 5, 5, 8], 'everything comes back when there is room');
  assert.deepEqual(tight, ['tight false']);
  for (const z of Object.keys(items)) p.lists[`${z} :is(.o,.f,.bad,.sig)`] = [];
  p.known.set('#sign .more', null);                       // an empty zone has no line that counts
  p.render(state());
  assert.equal(p.one('#sign').hidden, false, 'no signature: the zone says so');
  p.lists['#sign :is(.o,.f,.bad,.sig)'] = items['#sign'];
  p.render(state({ signatures: [sig('widget', 1)] }));
  assert.equal(p.one('#sign').hidden, false, 'and it is there when one comes');
});

test('spending: each figure beside its limit, near it said by its color; missing, old or of another month in words', () => {
  const p = page(), month = new Date().toISOString().slice(0, 7), text = () => p.one('#spend').innerHTML;
  const github = { at: at(), month, used: 12.4, limit: 60, product: 'Actions', extra: 0 }, judge = { at: at(), month, used: 8.1, limit: 30, since: `${month}-01`, partial: false, full: false };
  const lines = (spending) => { p.render(state({ spending })); return text().split('<span class="sp ').slice(1); };
  p.render(state());
  assert.equal(p.one('#spend').hidden, true, 'no reading kept anywhere: no card');
  let [g, j, t] = lines({ github, judge, paused: '2026-12-15' });
  assert.equal(p.one('#spend').hidden, false);
  assert.match(g, /^"><b>GitHub, mois<.*<b>12\.40 \$<\/b> sur 60 \$.*width:20\.6/);
  assert.match(j, /^"><b>Juge de la garde, mois<.*<b>≈ 8\.10 \$/);
  assert.match(t, /en pause depuis le 15\/12/);
  assert.match(text(), /aucune limite proche/);
  [g, j, t] = lines({ github: { ...github, used: 48, product: 'gros fichiers' }, judge: { ...judge, used: 29, full: true, partial: true }, paused: null });
  assert.match(g, /^soon"><b>GitHub \(gros fichiers\), mois/);
  assert.match(j, /^over".*au moins ≈ 29\.00/);
  assert.match(t, /non lu/);
  assert.ok(!text().includes('aucune limite proche'));
  const threads = { at: at(), month, used: 42, limit: 150, partial: false, full: false };
  t = lines({ github, judge, threads, paused: null })[2];
  assert.match(t, /^"><b>Crédit API des fils, mois<.*<b>≈ 42\.00 \$<\/b> sur 150 \$.*width:28%/);
  assert.match(text(), /aucune limite proche/);
  assert.match(lines({ github, judge, threads: { ...threads, used: 0 }, paused: null })[2], /≈ 0\.00 \$/, 'open and not used yet');
  assert.match(lines({ github, judge, threads: { ...threads, full: true, partial: true }, paused: null })[2], /^over".*au moins ≈ 42/);
  p.run('open("spend:")');
  assert.match(p.one('#body').innerHTML, /Crédit API des fils, mois<\/b> : au moins ≈ 42\.00 \$ sur 150 \$.*Limite atteinte\. Estimation donnée par chaque appel, dont certains sans coût connu/);
  lines({ github: { ...github, used: 48, product: 'gros fichiers' }, judge: { ...judge, used: 29, full: true, partial: true }, paused: null });
  assert.match(text(), /chiffres incomplets/, 'said beside a line near its limit too: the reduced card hides the others');
  lines({ github: { ...github, used: 48 }, judge, paused: '2026-12-15' });
  assert.ok(!/chiffres incomplets|aucune limite/.test(text()));
  assert.match(lines({ github: { ...github, extra: 7 }, judge: { ...judge, since: `${month}-29` }, paused: null })[0], /^"><b>GitHub \(Actions\), mois/);
  const quiet = (j) => { lines({ github, judge: { ...judge, ...j }, paused: '2026-12-15' }); return /aucune limite proche/.test(text()); };
  assert.deepEqual([quiet({}), quiet({ partial: true }), quiet({ since: `${month}-29` })], [true, false, false]);
  assert.match(text(), /au moins ≈ 8\.10/, 'counted from the 29th: at least');
  assert.match(lines({ github: { ...github, used: 90 }, judge, paused: null })[0], /width:100%/);
  assert.match(lines({ github: { ...github, product: '<b>' }, judge, paused: null })[0], /GitHub \(&lt;b&gt;\)/);
  [g, j] = lines({ github: { ...github, at: days(-2) }, judge: null, paused: null });
  assert.ok(/pas lu depuis 2 j/.test(g) && !/\$|width/.test(g), 'an old figure is not shown');
  assert.ok(/non lu/.test(j) && !/\$|width/.test(j));
  assert.match(text(), /chiffres incomplets/);
  assert.match(lines({ github: { ...github, at: days(-6.9 / 24) }, judge, paused: null })[0], /12\.40/);
  assert.match(lines({ github: { ...github, at: days(-7.1 / 24) }, judge, paused: null })[0], /pas lu depuis 7 h/);
  assert.match(lines({ github: { ...github, month: '2020-01' }, judge, paused: null })[0], /pas encore lu ce mois/);
  assert.match(lines({ github: { ...github, used: 60 }, judge, paused: null })[0], /^over"/);
  assert.match(lines({ github: { ...github, used: 0, limit: 0 }, judge, paused: null })[0], /^".*width:0%/);
  p.render(state({ spending: { github, judge: { ...judge, partial: true, since: `${month}-29` }, paused: null } }));
  p.run('open("spend:")');
  assert.match(p.one('#body').innerHTML, /dont certains n’ont pas pu être lus, comptés depuis le/);
  assert.match(p.one('#body').innerHTML, /settings\/billing/);
  assert.match(p.one('#body').innerHTML, /Relevé /);
});

test('spending: the pace of the month once a week has passed; a limit reached says so instead; no estimate on a figure not read', () => {
  const p = page(), noon = Date.parse('2026-04-10T12:00:00Z'), iso = new Date(noon).toISOString();
  const on = (t) => p.run(`Date.now = () => ${t}`);
  on(noon);
  const github = { at: iso, month: '2026-04', used: 12, limit: 60, product: 'Actions', extra: 0 }, judge = { at: iso, month: '2026-04', used: 5, limit: 30, since: '2026-04-01', partial: false, full: true };
  const says = (spending, seen = iso) => { p.render({ ...state({ spending }), at: seen }); return p.run('detail("spend:", true)'); };
  const both = says({ github, judge, paused: null });
  assert.match(both, /À ce rythme, 36\.00 \$/);
  assert.match(both, /Limite atteinte\./);
  assert.equal(both.split('À ce rythme').length, 2);
  assert.ok(!says({ github, judge: null, paused: null }).includes('Estimation'));
  assert.ok(!both.includes('Hors budget'));
  assert.match(says({ github: { ...github, extra: 7 }, judge, paused: null }), /Hors budget : 7\.00 \$/);
  assert.equal(says({ github, judge: { ...judge, full: false, since: '2026-04-03' }, paused: null }).split('À ce rythme').length, 2, 'no pace from a month counted from its third day');
  const early = '2026-04-06T12:00:00.000Z';
  on(Date.parse(early));
  const soon = says({ github: { ...github, at: early }, judge: { ...judge, at: early }, paused: null }, early);
  assert.ok(/12\.00/.test(soon) && !soon.includes('À ce rythme'), 'too early to say');
});

test('plan: its week with a bar; read long ago, a floor in words without a bar; past the reset, nothing; off, the card stays complete', () => {
  const p = page(), text = () => p.one('#spend').innerHTML, month = new Date().toISOString().slice(0, 7);
  const github = { at: at(), month, used: 12.4, limit: 60, product: 'Actions', extra: 0 }, judge = { at: at(), month, used: 8.1, limit: 30, since: `${month}-01`, partial: false, full: false };
  const spending = { github, judge, paused: '2026-12-15' }, week = { at: at(), used: 60.7, resets: days(3), session: null, models: [] };
  const line = (plan, o = { spending }) => { p.render(state({ ...o, plan: plan && { ...week, ...plan } })); return text().split('<span class="sp ')[4]; };
  assert.match(line(null), /^"><b>Forfait Claude, semaine<.*non relié/);
  assert.match(text(), /aucune limite proche/);
  assert.match(line({}), /^"><b>Forfait Claude, semaine<\/b><span class="v"><b>60 %<\/b><.*width:60\.7%/);
  const old = line({ at: days(-14 / 24) });
  assert.ok(/^">.*<span class="v">au moins 60 %, il y a 14 h</.test(old) && !/width|<b>au/.test(old), old);
  assert.match(text(), /aucune limite proche/, 'a computer that is off is no missing figure');
  assert.match(line({ at: days(-2.9 / 24) }), /width/);
  assert.ok(!/width/.test(line({ at: days(-3.1 / 24) })));
  assert.match(line({ at: days(-1), used: 91 }), /^soon">.*<b>au moins 91 %<\/b>, il y a 1 j/, 'near its limit: the color stays');
  assert.ok(/pas lu depuis la remise à zéro/.test(line({ at: days(-1), used: 100, resets: days(-.1) })) && !/100 %|width|over/.test(line({ at: days(-1), used: 100, resets: days(-.1) })));
  assert.match(line({ at: days(-1), resets: null }), /pas lu depuis 1 j/);
  assert.match(line({ resets: null }), /width/);
  assert.deepEqual([89.9, 90, 99.9, 100].map((used) => /^\w*/.exec(line({ used }))[0]), ['', 'soon', 'soon', 'over']);
  assert.match(line({ used: 99.9 }), /99 %/, 'never rounded up to the limit');
  assert.match(line({ models: [{ name: 'Fable', used: 100 }, { name: 'Other', used: 89 }] }), /^over">.*<b>60 %, Fable 100 %<\/b>.*width:100%/);
  assert.match(line({ models: [{ name: 'Fable', used: 100, resets: days(-.1) }] }), /^">.*<b>60 %<\/b>/, 'a model whose own week is over');
  assert.match(line({ used: 95, models: [{ name: 'Fable', used: 92 }] }), /<b>95 %<\/b>/, 'a model under the total adds nothing');
  assert.match(line({}, {}), /60 %/, 'without the report\'s figures too');
  p.render(state({ spending, plan: { ...week, session: { used: 30, resets: days(.1) } } }));
  const more = p.run('detail("spend:", true)');
  assert.ok(/Forfait Claude, semaine<\/b> : 60 %\./.test(more) && /Remise à zéro \w+ \d+/.test(more) && /Limite de 5 h : 30 %\./.test(more), more);
  p.render(state({ spending, plan: { ...week, session: { used: 30, resets: days(-.1) } } }));
  assert.ok(!p.run('detail("spend:", true)').includes('5 h'));
  p.render(state({ spending, plan: { ...week, at: days(-14 / 24), session: { used: 30, resets: days(.1) } } }));
  assert.ok(/: au moins 60 %\./.test(p.run('detail("spend:", true)')) && !p.run('detail("spend:", true)').includes('5 h'));
  p.render(state({ plan: week }));
  assert.match(p.run('detail("spend:", true)'), /60 %/);
  p.render(state({ spending, plan: null }));
  assert.ok(!p.run('detail("spend:", true)').includes('Forfait Claude, semaine'));
});

test('a problem met elsewhere than on GitHub does not say its button leads there', () => {
  const p = page(), button = (url) => { p.render(state({ broken: [{ key: 'k', what: 'x', detail: 'y', url }] })); return p.run('detail("bad:k", true)'); };
  assert.match(button('https://github.com/acme'), /Voir sur GitHub/);
  assert.match(button('https://platform.claude.com/cost'), /Ouvrir la page/);
});

test('an unread repository is not among those at rest', () => {
  const p = page();
  p.render(state({ repos: Array.from({ length: 40 }, (_, i) => ({ name: `r${i}`, prs: [], unread: i === 39 ? 'GitHub ne répond pas' : null })) }));
  assert.match(p.one('#repos').innerHTML, /r39/);
  assert.doesNotMatch(p.run('detail("quiet:", true)'), /r39</);
});

test('the stream: a lost one is said, a panel back without anything read gives its reason, a new version reloads', () => {
  const p = page(), says = () => p.one('#why').innerHTML, send = (s) => p.source.onmessage({ data: JSON.stringify({ build: 'b1', ...s }) });
  let reloads = 0;
  Object.assign(p.context, { location: { reload() { reloads++; } }, EventSource: class { constructor() { p.source = this; } }, setTimeout() {}, clearTimeout() {} });
  p.run(live);
  send(state());
  assert.equal(p.one('#verdict').innerHTML, 'Tout roule');
  p.run('const real = Date.now; Date.now = () => real() + 120000');
  p.source.onerror(); p.run('tick()');
  assert.equal(says(), 'le panneau ne répond plus');
  send({ trouble: { text: 'limite de GitHub atteinte', until: '2026-01-05T10:00:00Z' } });
  assert.match(says(), /^limite de GitHub atteinte, reprise à \d\d:\d\d$/);
  assert.equal(reloads, 0);
  send({ build: 'b2' });
  assert.equal(reloads, 1);
});

test('the start page says why nothing is read yet', async () => {
  const why = {}, stage = { stage: 'start', trouble: { text: 'GitHub ne répond pas' } };
  vm.runInNewContext(live, { document: { getElementById: () => why }, fetch: async () => ({ ok: true, status: 200, json: async () => stage }), location: { reload() { throw new Error('reloaded'); } }, setTimeout() {}, clearTimeout() {}, Date });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(why.textContent, 'GitHub ne répond pas');
});

test('the foot of the page: the same urgent count as the problems, what waits for a decision, what Claude is on', () => {
  const p = page(), foot = () => p.one('#services').innerHTML, pr = (open) => ({ repo: 'widget', n: 1, title: 't', open, at: at() });
  const base = { gaps: { at: at(), url: 'https://x', total: 63, list: [] }, projects: [{ repo: 'widget', name: 'widget', done: 1, todo: 2, later: 0, owner: [{ id: 'A-1', title: 'Choose' }, { id: 'A-2', title: 'Sign' }], lots: [], week: 1 }], topics: [{ url: 'https://a', at: at(), prs: [pr(false)] }, { url: 'https://b', at: at(), prs: [pr(true)] }] };
  p.render(state(base));
  assert.match(foot(), /63 écarts, aucun urgent.*1 sujet en cours.*À décider<\/b><span>2 points/);
  p.render(state({ ...base, broken: [{ what: 'Dépôt x absent', detail: 'alerte urgente du contrôle', alert: true, url: 'https://x' }] }));
  assert.match(foot(), /svc soon" data-k="gaps:"><b>Contrôle<\/b><span>63 écarts, 1 alerte urgente/);
  assert.match(p.run('detail("mine:", true)'), /widget · Choose.*A-1/);
  assert.match(p.one('#topics').innerHTML, /https:\/\/b.*https:\/\/a/, 'what goes on first');
});

test('an urgent case comes before what only slows, named by its repository; a signature says what it is for in French', () => {
  const p = page(), slow = { what: 'widget : échec sur la branche principale', detail: 'check' };
  p.render(state({ broken: [slow, { what: 'gone : maintenant public', detail: 'k', alert: true }] }));
  assert.equal(p.one('#why').innerHTML, 'gone : maintenant public');
  p.render(state({ broken: [slow], gaps: { at: at(), url: 'https://x', total: 2, list: [{ urgent: true, repo: 'gone', text: 'maintenant public', url: null }] } }));
  assert.equal(p.one('#why').innerHTML, 'gone : maintenant public');
  p.render(state({ signatures: [{ ...sig('widget', 1), says: 'Une <phrase>.' }], repos: [{ name: 'widget', prs: [{ n: 2, title: 't', failed: true, bot: 'Renovate' }] }] }));
  assert.match(p.one('#sign').innerHTML, /class="what">Une &lt;phrase&gt;\.</);
  assert.match(p.run('detail("sign:widget:1", false)'), /Une &lt;phrase&gt;.*t1/);
  assert.match(p.one('#failed').innerHTML, /widget <i>Renovate<\/i>/);
});

test('the queue: one chip per repository and machine, since the oldest wait, and a true count of the others', () => {
  const p = page(), T = (n) => `2026-12-30T00:0${n}:00Z`;
  const wait = (id, repo, where, n) => ({ id, repo, where, wf: 'check', name: 'tests', title: 't', state: 'queue', created: T(n), started: null, slot: null, steps: [], pr: null, url: 'https://x' });
  // What is written between the tags, read rather than obtained by erasing them.
  const text = (html) => [...html.matchAll(/(?:^|>)([^<]*)/g)].map((m) => m[1]).join('');
  const chips = (...jobs) => { p.render(state({ jobs })); return [...p.one('#queue').innerHTML.matchAll(/<button data-k="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => [m[1], text(m[2].replace(/<span data-since="([^"]*)"><\/span>/, '$1'))]); };
  assert.deepEqual(chips(wait(1, 'widget', 'builder', 5), wait(2, 'gone', 'github', 4)), [['job:2', `gone → GitHub · ${T(4)}`], ['job:1', `widget → builder · ${T(5)}`]]);
  assert.deepEqual(chips(wait(1, 'widget', 'runner', 6), wait(2, 'widget', 'runner', 3)), [['queue:', `widget × 2 → runner · ${T(3)}`]]);
  assert.deepEqual(chips(wait(1, 'widget', 'runner', 1), wait(2, 'widget', 'builder', 2)), [['job:1', `widget → runner · ${T(1)}`], ['job:2', `widget → builder · ${T(2)}`]]);
  assert.deepEqual(chips(wait(1, 'a', 'runner', 1), wait(2, 'b', 'runner', 2), wait(3, 'c', 'runner', 3), wait(4, 'c', 'runner', 4), wait(5, 'd', 'runner', 5)).map((c) => c[1]).slice(2), ['+ 3']);
  assert.match(p.run('detail("queue:", false)'), /<span>d · /);
});

test('a line from each repository to its machines is there without any hover; a crowd of jobs on GitHub shares one per repository', () => {
  const p = page(), run = (id, repo, where) => ({ id, repo, where, wf: 'check', name: 'tests', title: 't', state: 'run', created: at(), started: at(), slot: null, steps: [], pr: null, url: 'https://x' });
  const lines = (many, ...jobs) => { p.known.set('#github .many', many); p.render(state({ jobs })); return [...p.one('#wires').innerHTML.matchAll(/<g class="(\w*)">/g)].map((m) => m[1]); };
  assert.deepEqual(lines(null, run(1, 'widget', 'runner'), run(2, 'widget', 'github'), run(3, 'other', 'github'), { ...run(4, 'other', 'runner'), state: 'queue' }), ['', '', '']);
  p.run('focusRepo("widget")');
  assert.deepEqual([...p.one('#wires').innerHTML.matchAll(/<g class="(\w*)">/g)].map((m) => m[1]), ['on', 'on', 'off']);
  assert.deepEqual(lines({}, run(1, 'widget', 'runner'), run(2, 'widget', 'github'), run(3, 'widget', 'github'), run(4, 'other', 'github')), ['', '', '']);
  assert.deepEqual(lines(null), []);
});

test('projects: a register read wrong is said, and none is ever called finished; a long reason is cut at its first sense', () => {
  const p = page(), base = { repo: 'widget', name: 'widget', done: 5, todo: 0, later: 0, unread: null, owner: [], lots: [], week: 1 }, plans = () => p.one('#plans').innerHTML;
  p.render(state({ projects: [{ ...base, unread: 'forme non reconnue' }] }));
  assert.match(plans(), /width:0%.*registre illisible<\/b> : forme non reconnue/);
  assert.match(plans(), /class="none">–<.*class="o ">–<\/span>/, 'nothing is counted from it');
  p.render(state({ projects: [{ ...base, later: 1 }] }));
  assert.match(plans(), /5 faites, aucune ouverte, 1 pour plus tard/);
  assert.match(plans(), /class="o ">–<\/span>/, 'a register that does not say who decides is not a zero');
  p.render(state({ broken: [{ what: 'Dépôt gone absent de la liste de l’organisation : supprimé, transféré, ou sorti de l’accès', detail: '' }] }));
  assert.equal(p.one('#why').innerHTML, 'Dépôt gone absent de la liste de l’organisation');
  assert.match(p.one('#broken').innerHTML, /sorti de l’accès/);
  // Never a bare name, never half a clause: at worst whose problem it is, and where to read it.
  const long = 'a-repository-with-a-long-name', why = (what, repo) => { p.render(state({ broken: [{ what, detail: '', repo }] })); return p.one('#why').innerHTML; };
  assert.equal(why(`${long} : privé au passage du contrôle précédent, maintenant public`, long), `${long} : alerte, voir les problèmes`);
  assert.equal(why('L’exigence de double authentification de l’organisation est passée de active à inactive', 'organisation'), 'Alerte, voir les problèmes');
  assert.equal(why('gone : alerte n°12 de classification malware : @scope/some-package-with-a-long-name', 'gone'), 'gone : alerte n°12 de classification malware');
  assert.equal(why('Liste des noms (names.txt) absente ou vide : le contrôle et la fusion sont aveugles', 'organisation'), 'Alerte, voir les problèmes');
  assert.equal(why('gone : maintenant public', 'gone'), 'gone : maintenant public');
});
