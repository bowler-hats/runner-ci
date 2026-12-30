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
  return { one, lists, column, run: (x) => vm.runInContext(x, c), render: (s) => { c.state = s; vm.runInContext('render(state)', c); } };
}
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
  assert.deepEqual([when(days(-3)), when(days(0)), when(days(1)), when(days(30))], ['expiré depuis 3 jours', 'aujourd’hui', 'dans 1 jour', 'dans 30 jours']);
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
  p.column.clientHeight = 1000;
  p.render(state());
  assert.deepEqual(Object.keys(items).map(shown), [8, 5, 5, 8], 'everything comes back when there is room');
});
