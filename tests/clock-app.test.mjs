// Clock: creation of the GitHub App from a manifest (page, state, callback, saved file) and the status page. Real HTTP
// server on a local port, GitHub simulated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHttpServer } from '../images/clock/server.mjs';
import { createClient } from '../images/clock/github.mjs';
import { createLogger } from '../images/clock/redact.mjs';
import { loadApp, manifest, PERMISSIONS, hostBase, statusPage, createStates, MAX_STATES } from '../images/clock/app.mjs';
import { readConfig } from '../images/clock/config.mjs';
import { KEYS } from './clock-fake.mjs';

async function start(env = {}, conversion, { gate } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-app-'));
  const config = readConfig({ CLOCK_ORG: 'acme', CLOCK_DATA_DIR: dir, ...env });
  const logs = [];
  const log = createLogger((l) => logs.push(l));
  const github = [];
  const client = createClient({ sleep: async () => {}, fetch: async (url, init) => {
    github.push({ url, method: init.method, auth: init.headers.authorization });
    if (gate) await gate;
    return conversion ? new Response(JSON.stringify(conversion), { status: 201 }) : new Response('{"message":"Not Found"}', { status: 404 });
  } });
  let clock = null;
  let started = null;
  let startCount = 0;
  const server = createHttpServer({ config, log, now: Date.now, client, healthy: () => true, getClock: () => clock,
    startClock: (app) => { started = app; startCount++; clock = { status: () => ({ app: { id: app.id, slug: app.slug }, served: ['acme'], ignored: [], covered: 0, uncovered: 0, problems: 0, discoveredAt: null, lastTour: null }) }; } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const port = server.address().port;
  return { base, port, dir, config, logs, github, started: () => started, startCount: () => startCount, close: () => { server.closeAllConnections(); server.close(); } };
}
// A request with a chosen Host header (fetch cannot set it).
const withHost = (s, host, pathAndQuery = '/') => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: s.port, path: pathAndQuery, headers: { host } }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});
const redirectOf = (html) => JSON.parse(html.match(/name="manifest" value="([^"]+)"/)[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')).redirect_url;
const stateOf = (html) => html.match(/state=([0-9a-f]+)"/)[1];
const GOOD = { id: 77, slug: 'acme-clock', pem: KEYS.privateKey, client_secret: 'CLIENTSECRET', webhook_secret: 'HOOKSECRET', client_id: 'Iv1.x' };

test('manifest: private App of the organization, the three permissions, no event, inactive webhook', () => {
  const config = readConfig({ CLOCK_ORG: 'acme', CLOCK_PUBLIC_URL: 'http://192.0.2.10:8787' });
  const m = manifest(config);
  assert.equal(manifest(config, 'http://nas:8787').redirect_url, 'http://nas:8787/callback', 'the address of the request, when given');
  assert.equal(manifest(config, 'http://nas:8787').hook_attributes.url, 'http://nas:8787/unused');
  assert.equal(m.name, 'acme-clock');
  assert.equal(m.public, false);
  assert.equal(m.redirect_url, 'http://192.0.2.10:8787/callback');
  assert.deepEqual(m.default_permissions, { actions: 'write', contents: 'read', metadata: 'read' });
  assert.deepEqual(PERMISSIONS, m.default_permissions);
  assert.deepEqual(m.default_events, []);
  assert.equal(m.hook_attributes.active, false);
  assert.equal(manifest(readConfig({ CLOCK_ORG: 'acme', CLOCK_APP_NAME: 'my-clock', CLOCK_PUBLIC_URL: 'http://h:1' })).name, 'my-clock');
});

test('setup page: a button that posts the manifest to the organization with an unguessable state; nothing else', async () => {
  const s = await start();
  try {
    const res = await fetch(`${s.base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
    const html = await res.text();
    const form = html.match(/<form action="([^"]+)" method="post">/);
    assert.match(form[1], /^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?state=[0-9a-f]{48}$/);
    const field = html.match(/name="manifest" value="([^"]+)"/)[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&');
    assert.deepEqual(JSON.parse(field), manifest(s.config, `http://127.0.0.1:${s.port}`), 'redirect_url built from the Host header of the request');
    assert.equal(JSON.parse(field).redirect_url, `http://127.0.0.1:${s.port}/callback`);
    assert.ok(html.includes(`http://127.0.0.1:${s.port}/callback</code>`), 'the page names the address GitHub returns to');
    assert.doesNotMatch(html, /<script/i, 'no script: the form posts as it is');
    const second = (await (await fetch(`${s.base}/`)).text()).match(/state=([0-9a-f]+)"/)[1];
    assert.notEqual(second, form[1].split('state=')[1], 'a new state each time');
    assert.equal((await fetch(`${s.base}/status.json`)).status, 404, 'no status before the App exists');
  } finally { s.close(); }
});

test('callback: state checked, code exchanged, only id, slug and key saved (mode 600), redirect to the installation page', async () => {
  const s = await start({}, GOOD);
  try {
    const bad = await fetch(`${s.base}/callback?code=abcdef123456&state=nope`, { redirect: 'manual' });
    assert.equal(bad.status, 400);
    assert.equal(s.github.length, 0, 'no call to GitHub with a wrong state');
    const state = (await (await fetch(`${s.base}/`)).text()).match(/state=([0-9a-f]+)"/)[1];
    const res = await fetch(`${s.base}/callback?code=a180b1a3d263c81bc6441d7b990bae27d4c10679&state=${state}`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), 'https://github.com/apps/acme-clock/installations/new');
    assert.deepEqual(s.github.map((g) => [g.method, g.url, g.auth]), [['POST', 'https://api.github.com/app-manifests/a180b1a3d263c81bc6441d7b990bae27d4c10679/conversions', undefined]]);
    const file = path.join(s.dir, 'app.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['id', 'pem', 'slug']);
    assert.equal(saved.id, 77);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('CLIENTSECRET') && !fs.readFileSync(file, 'utf8').includes('HOOKSECRET'));
    assert.equal(s.started().slug, 'acme-clock', 'the clock starts without a restart');
    assert.deepEqual(loadApp(s.config).slug, 'acme-clock');
    // The state is single-use, and once the App exists the creation is closed.
    assert.equal((await fetch(`${s.base}/callback?code=a180b1a3d263c81bc6441d7b990bae27d4c10679&state=${state}`, { redirect: 'manual' })).status, 409);
    const everything = s.logs.join('\n');
    assert.ok(!/PRIVATE KEY|CLIENTSECRET|HOOKSECRET/.test(everything), 'nothing secret in the log');
  } finally { s.close(); }
});

test('callback: a refused code or an answer without a usable App saves nothing and shows no secret', async () => {
  for (const conversion of [undefined, { id: 1, slug: 'x/../y', pem: KEYS.privateKey }, { id: 1, slug: 'ok', pem: 'not a key' }]) {
    const s = await start({}, conversion);
    try {
      const state = (await (await fetch(`${s.base}/`)).text()).match(/state=([0-9a-f]+)"/)[1];
      const res = await fetch(`${s.base}/callback?code=abcdef123456&state=${state}`, { redirect: 'manual' });
      assert.equal(res.status, 502);
      assert.ok(!(await res.text()).includes('PRIVATE'));
      assert.ok(!fs.existsSync(path.join(s.dir, 'app.json')));
      assert.equal(s.started(), null);
    } finally { s.close(); }
  }
  const s = await start({}, GOOD);
  try {
    const state = (await (await fetch(`${s.base}/`)).text()).match(/state=([0-9a-f]+)"/)[1];
    assert.equal((await fetch(`${s.base}/callback?code=../../x&state=${state}`, { redirect: 'manual' })).status, 400, 'a code that is not a code never reaches GitHub');
    assert.equal(s.github.length, 0);
  } finally { s.close(); }
});

test('status page: once the App exists, no secret and no form; healthz answers; only GET', async () => {
  const s = await start({}, GOOD);
  try {
    const state = (await (await fetch(`${s.base}/`)).text()).match(/state=([0-9a-f]+)"/)[1];
    await fetch(`${s.base}/callback?code=abcdef123456&state=${state}`, { redirect: 'manual' });
    const html = await (await fetch(`${s.base}/`)).text();
    assert.match(html, /acme-clock/);
    assert.doesNotMatch(html, /<form|PRIVATE KEY|manifest|CLIENTSECRET/);
    assert.equal((await fetch(`${s.base}/healthz`)).status, 200);
    assert.equal((await fetch(`${s.base}/`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${s.base}/nothing`)).status, 404);
    assert.ok(!(await (await fetch(`${s.base}/status.json`)).text()).includes('PRIVATE'));
  } finally { s.close(); }
});

test('fallback: CLOCK_APP_ID with app.pem in the data folder; no App at all gives null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-fallback-'));
  const config = readConfig({ CLOCK_ORG: 'acme', CLOCK_APP_ID: '123', CLOCK_DATA_DIR: dir });
  assert.equal(loadApp(config), null);
  fs.writeFileSync(path.join(dir, 'app.pem'), KEYS.privateKey);
  assert.deepEqual([loadApp(config).id, loadApp(config).slug], [123, null]);
  assert.equal(loadApp({ ...config, appId: undefined }), null, 'the key alone is not enough: the App ID is needed');
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ id: 9, slug: 'made-by-flow', pem: KEYS.privateKey }));
  assert.equal(loadApp(config).id, 123, 'CLOCK_APP_ID with app.pem is the explicit choice and wins');
  assert.equal(loadApp({ ...config, appId: undefined }).slug, 'made-by-flow', 'without CLOCK_APP_ID, the file of the flow');
  fs.writeFileSync(path.join(dir, 'app.pem'), 'garbage');
  assert.throws(() => loadApp(config), /not a PEM/);
});

test('Host header: a host name, an IPv4 or a bracketed IPv6 address with an optional port; anything else is refused and nothing is sent', async () => {
  for (const [host, ok] of [['192.0.2.10:8787', true], ['nas.home', true], ['NAS', true], ['[fe80::1]:8787', true], ['[::1]', true], ['nas:99999', false], ['nas:0', false],
    ['nas/x', false], ['nas@evil', false], ['nas evil', false], ['-nas', false], ['a..b', false], ['[zz]', false], ['::1', false], ['nas:', false], ['', false]]) {
    assert.equal(hostBase(host) !== null, ok, `"${host}"`);
  }
  assert.equal(hostBase('NAS:8787'), 'http://nas:8787');
  assert.equal(hostBase(undefined), null);
  const s = await start();
  try {
    const good = await withHost(s, '192.0.2.10:8787');
    assert.equal(good.status, 200);
    assert.equal(redirectOf(good.body), 'http://192.0.2.10:8787/callback');
    assert.ok(good.body.includes('http://192.0.2.10:8787/callback</code>'));
    assert.equal(redirectOf((await withHost(s, '[fe80::1]:8787')).body), 'http://[fe80::1]:8787/callback');
    for (const bad of ['evil.example/x', 'a b', 'nas:99999', '"><script>', '[zz]']) {
      const r = await withHost(s, bad);
      assert.equal(r.status, 400, bad);
      assert.doesNotMatch(r.body, /<form|state=|manifest/, 'nothing is sent for an invalid Host');
    }
  } finally { s.close(); }
});

test('CLOCK_PUBLIC_URL stays an override of the Host header', async () => {
  const s = await start({ CLOCK_PUBLIC_URL: 'https://clock.example.org' }, GOOD);
  try {
    const html = (await withHost(s, 'something-else:1')).body;
    assert.equal(redirectOf(html), 'https://clock.example.org/callback');
    assert.equal(JSON.parse(html.match(/name="manifest" value="([^"]+)"/)[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')).hook_attributes.url, 'https://clock.example.org/unused');
    const res = await withHost(s, 'clock.example.org', `/callback?code=abcdef123456&state=${stateOf(html)}`);
    assert.equal(res.status, 302, 'the callback is accepted whatever Host a proxy gives');
  } finally { s.close(); }
});

test('state bound to the served redirect_url: a callback on another address is refused before anything is sent, and the state is spent', async () => {
  const s = await start({}, GOOD);
  try {
    const state = stateOf((await withHost(s, '192.0.2.10:8787')).body);
    const other = await withHost(s, 'evil.example:8787', `/callback?code=abcdef123456&state=${state}`);
    assert.equal(other.status, 400);
    assert.equal(s.github.length, 0, 'no call to GitHub');
    const same = await withHost(s, '192.0.2.10:8787', `/callback?code=abcdef123456&state=${state}`);
    assert.equal(same.status, 400, 'the state was spent by the refused callback');
    const again = stateOf((await withHost(s, '192.0.2.10:8787')).body);
    const bad = await withHost(s, 'bad/host', `/callback?code=abcdef123456&state=${again}`);
    assert.equal(bad.status, 400, 'an invalid Host on the callback');
    assert.equal(s.github.length, 0);
    const ok = stateOf((await withHost(s, '192.0.2.10:8787')).body);
    assert.equal((await withHost(s, '192.0.2.10:8787', `/callback?code=abcdef123456&state=${ok}`)).status, 302, 'same address: accepted');
    assert.equal(s.github.length, 1);
  } finally { s.close(); }
});

test('status page and status.json: counts and account names only, never a repository or workflow name', async () => {
  const html = statusPage({ app: { id: 77, slug: 'acme-clock' }, installUrl: null, served: ['acme'], ignored: [{ login: 'stranger', reason: 'account not listed in CLOCK_ACCOUNTS' }],
    covered: 3, uncovered: 2, problems: 4, discoveredAt: '2026-12-11T05:00:00.000Z', lastTour: { at: '2026-12-11T05:01:00.000Z', dispatched: 1, cancelled: 0 } });
  assert.match(html, /3 covered, 2 not covered/);
  assert.match(html, /Problems<\/h2><p>4 /);
  assert.match(html, /acme<\/li>/);
  assert.match(html, /Started 2026-12-11T05:01:00\.000Z: 1 dispatched, 0 cancelled/);
});

test('callback (M3): one callback at a time creates the App; a second one meanwhile is refused and nothing is started twice', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = await start({}, GOOD, { gate });
  try {
    const stateA = stateOf(await (await fetch(`${s.base}/`)).text());
    const stateB = stateOf(await (await fetch(`${s.base}/`)).text());
    const first = fetch(`${s.base}/callback?code=a180b1a3d263c81bc6441d7b990bae27d4c10679&state=${stateA}`, { redirect: 'manual' });
    while (!s.github.length) await new Promise((r) => setTimeout(r, 5)); // the first conversion is under way
    const second = await fetch(`${s.base}/callback?code=b180b1a3d263c81bc6441d7b990bae27d4c10679&state=${stateB}`, { redirect: 'manual', signal: AbortSignal.timeout(3000) }); // without the lock it would wait on the gate
    assert.equal(second.status, 409, 'refused while the first one converts');
    assert.equal(s.github.length, 1, 'only one manifest conversion was sent');
    release();
    assert.equal((await first).status, 302);
    assert.equal(s.startCount(), 1, 'one loop started');
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, 'app.json'), 'utf8')).id, 77);
  } finally { release(); s.close(); }
});

test('callback (M3): a refused conversion frees the lock, the creation can be tried again', async () => {
  const s = await start({}, null);
  try {
    for (let i = 0; i < 2; i++) {
      const state = stateOf(await (await fetch(`${s.base}/`)).text());
      assert.equal((await fetch(`${s.base}/callback?code=a180b1a3d263c81bc6441d7b990bae27d4c10679&state=${state}`, { redirect: 'manual' })).status, 502, `attempt ${i + 1}: refused by GitHub, not locked out`);
    }
  } finally { s.close(); }
});

test('state (M3): up to 100 creation states wait at the same time, then the oldest gives way', () => {
  assert.equal(MAX_STATES, 100);
  const states = createStates(() => 0);
  const issued = Array.from({ length: 101 }, (_, i) => states.issue(`http://h${i}/callback`));
  assert.equal(states.consume(issued[0]), null, 'the 101st evicts the first');
  assert.equal(states.consume(issued[1]), 'http://h1/callback', 'the second is still there (the old limit was 20)');
  assert.equal(states.consume(issued[100]), 'http://h100/callback');
  assert.equal(states.consume(issued[1]), null, 'single use');
});
