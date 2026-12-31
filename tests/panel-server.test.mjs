// The panel's pages: nothing without the password and HTTPS, the creation of the App, the live stream, no script inline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createPanelServer } from '../images/clock/panel/server.mjs';
import { createAuth, loadSalt } from '../images/clock/panel/auth.mjs';
import { readConfig } from '../images/clock/panel/config.mjs';
import { KEYS } from './panel-fake.mjs';

const PASSWORD = 'correct horse battery';
const opened = [];
after(() => { for (const s of opened) { s.closeAllConnections(); s.close(); } }); // a failed test does not hold the run
async function start({ stage = 'ready', auth = true, conversion } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-')), config = { ...readConfig({ PANEL_ORG: 'acme' }), dataDir: dir };
  const ctx = {
    config, log: { info() {}, warn() {}, error() {} }, now: Date.now, app: stage === 'create' ? null : { id: 1, slug: 'acme-panel' }, seen: 0, board: { org: 'acme', repos: [] },
    auth: auth ? createAuth({ password: PASSWORD, salt: loadSalt(dir) }) : null,
    client: { request: async () => { if (!conversion) throw new Error('refused'); return { data: conversion }; } },
    getApp: () => ctx.app, startApp: (a) => { ctx.app = a; }, stage: () => stage, state: () => ctx.board, trouble: () => ctx.why ?? null, healthy: () => true, onScreen: () => { ctx.seen++; },
  };
  const server = createPanelServer(ctx);
  opened.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const ask = (p, { method = 'GET', headers = {}, body, https = true, first = false } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: p, method, headers: { host: 'panel.example', ...(https && { 'x-forwarded-proto': 'https' }), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; if (first && text.includes('data:')) { resolve({ status: res.statusCode, headers: res.headers, text }); req.destroy(); } });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    setTimeout(() => { reject(new Error(`no answer: ${p}`)); req.destroy(); }, 5000).unref();
    req.end(body);
  });
  const login = (password, headers = {}) => ask('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ password }).toString() });
  const cookie = async () => (await login(PASSWORD)).headers['set-cookie'][0].split(';')[0];
  return { ask, login, cookie, ctx, server, close: () => { server.closeAllConnections(); server.close(); } };
}

test('nothing of the board without the password; the cookie is bound, secure and not forgeable', async () => {
  const p = await start();
  for (const u of ['/events', '/panel.js', '/live.js', '/panel.css', '/stage', '/callback?code=abcdefgh']) assert.equal((await p.ask(u)).status, 401, u);
  assert.match((await p.ask('/')).text, /name="password"/);
  assert.equal((await p.login('wrong password')).status, 401);
  const ok = await p.login(PASSWORD);
  assert.equal(ok.status, 303);
  assert.match(ok.headers['set-cookie'][0], /^__Host-panel=[^;]+; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
  const cookie = ok.headers['set-cookie'][0].split(';')[0];
  assert.match((await p.ask('/', { headers: { cookie } })).text, /id="verdict"/);
  // The first, then the last character of the signature changed: never the true cookie by chance.
  const other = (c) => (c === 'A' ? 'B' : 'A');
  for (const forged of [cookie.replace(/\.(.)/, (_, c) => `.${other(c)}`), cookie.slice(0, -1) + other(cookie.at(-1))]) assert.equal((await p.ask('/events', { headers: { cookie: forged } })).status, 401, forged);
  assert.equal((await p.ask('/events', { headers: { cookie: cookie.replace(/=\d/, '=9') } })).status, 401, 'a later expiry is not signed');
  p.close();
});

test('HTTPS only, a sane Host, GET only, a login from another site refused, too many tries stopped', async () => {
  const p = await start(), cookie = await p.cookie();
  assert.equal((await p.ask('/', { https: false, headers: { cookie } })).status, 403);
  assert.equal((await p.ask('/healthz', { https: false })).status, 200);
  assert.equal((await p.ask('/', { headers: { host: 'a"b' } })).status, 400);
  assert.equal((await p.ask('/', { method: 'POST' })).status, 405);
  assert.equal((await p.login(PASSWORD, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await p.login(PASSWORD, { origin: 'https://panel.example' })).status, 303);
  for (let i = 0; i < 10; i++) assert.equal((await p.login('no')).status, 401);
  assert.equal((await p.login(PASSWORD)).status, 429);
  assert.equal((await p.ask('/stage', { headers: { cookie } })).status, 200, 'a signed-in screen goes on');
  p.close();
});

test('headers: no inline script, no frame, no index; only the listed files are served', async () => {
  const p = await start(), cookie = await p.cookie(), r = await p.ask('/', { headers: { cookie } });
  assert.match(r.headers['content-security-policy'], /default-src 'none'; script-src 'self';.*frame-ancestors 'none'/);
  assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow');
  assert.doesNotMatch(r.text, /<script(?![^>]*src=)|\son\w+=/i);
  for (const u of ['/server.mjs', '/../main.mjs', '/%2e%2e/main.mjs', '/salt', '/app.json']) assert.equal((await p.ask(u, { headers: { cookie } })).status, 404, u);
  p.close();
});

test('live stream: the state at once, with the server time and the build; the reader is told a screen is there', async () => {
  const p = await start(), r = await p.ask('/events', { headers: { cookie: await p.cookie() }, first: true });
  assert.equal(r.headers['content-type'], 'text/event-stream');
  const s = JSON.parse(/^data: (.+)$/m.exec(r.text)[1]);
  assert.equal(s.org, 'acme'); assert.ok(Date.parse(s.now)); assert.match(s.build, /^[0-9a-f]{12}$/);
  assert.equal(p.ctx.seen, 1);
  p.close();
});

test('without a usable password: only what to set', async () => {
  const p = await start({ auth: false }), r = await p.ask('/');
  assert.equal(r.status, 503); assert.match(r.text, /PANEL_PASSWORD/);
  assert.equal((await p.ask('/healthz')).status, 200, 'the container is healthy: nothing to restart');
  p.close();
});

test('creation of the App: read only, no file asked (GitHub refuses it here), a one-time code, credentials saved with mode 600', async () => {
  const p = await start({ stage: 'create', conversion: { id: 7, slug: 'acme-panel', pem: KEYS.privateKey, client_secret: 'CLIENTSECRET' } }), headers = { cookie: await p.cookie() };
  const { text } = await p.ask('/', { headers });
  const forms = [...text.matchAll(/name="manifest" value="([^"]+)"/g)].map((m) => JSON.parse(m[1].replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')));
  assert.equal(forms.length, 1);
  assert.ok(forms.every((f) => Object.values(f.default_permissions).every((v) => v === 'read') && !('contents' in f.default_permissions) && f.redirect_url === 'https://panel.example/callback' && f.public === false));
  assert.ok(!/single_file/.test(JSON.stringify(forms)) && /Single file.*dev\/AVANCEMENT\.md.*etat-voulu\.json/.test(text), 'said, to add afterwards');
  assert.match(text, /Accepter ensuite la demande sur l’installation/);
  assert.equal(forms[0].setup_url, 'https://panel.example/');
  const state = /state=([0-9a-f]{48})/.exec(text)[1];
  assert.equal((await p.ask('/callback?code=abcdefgh12&state=nope', { headers })).status, 400);
  const back = await p.ask(`/callback?code=abcdefgh12&state=${state}`, { headers });
  assert.deepEqual([back.status, back.headers.location], [303, 'https://github.com/apps/acme-panel/installations/new']);
  const file = path.join(p.ctx.config.dataDir, 'app.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /CLIENTSECRET/);
  assert.equal((await p.ask(`/callback?code=abcdefgh12&state=${state}`, { headers })).headers.location, '/', 'no second App');
  p.close();
});

test('creation refused by GitHub: the page leads back, the reason goes to the log', async () => {
  const p = await start({ stage: 'create' }), headers = { cookie: await p.cookie() }, logged = [];
  p.ctx.log.error = (m) => logged.push(m);
  const state = /state=([0-9a-f]{48})/.exec((await p.ask('/', { headers })).text)[1], back = await p.ask(`/callback?code=abcdefgh12&state=${state}`, { headers });
  assert.equal(back.status, 502);
  assert.match(back.text, /href="\/"/); assert.match(back.text, /journal du conteneur/);
  assert.deepEqual(logged, ['App creation: refused']);
  p.close();
});

test('waiting for the installation: the page, and the stage the browser asks for', async () => {
  const p = await start({ stage: 'install' }), headers = { cookie: await p.cookie() };
  assert.match((await p.ask('/', { headers })).text, /https:\/\/github\.com\/apps\/acme-panel\/installations\/new/);
  assert.equal(JSON.parse((await p.ask('/stage', { headers })).text).stage, 'install');
  p.close();
});

test('no news: the reason goes to the screens, to the start page, and to a screen that comes back before anything is read', async () => {
  const p = await start({ stage: 'start' }), headers = { cookie: await p.cookie() }, why = { text: 'limit', until: '2026-01-05T10:00:00Z' };
  const read = async () => JSON.parse((await p.ask('/events', { headers, first: true })).text.split('data: ')[1]);
  p.ctx.why = why;
  assert.deepEqual((await read()).trouble, why);
  assert.deepEqual(JSON.parse((await p.ask('/stage', { headers })).text).trouble, why);
  p.ctx.board = null;
  const s = await read();
  assert.deepEqual([s.trouble, s.repos], [why, undefined]);
  assert.match((await p.ask('/', { headers })).text, /id="why"/);
  p.close();
});
