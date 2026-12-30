// The panel's program itself, in a process of its own: GitHub goes away when the token has to be made, and the open
// screen is told so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KEYS } from './panel-fake.mjs';

// In the process: GitHub is away once the test says so, and the client's waits between two tries are a hundred times shorter.
const PRELOAD = `const go = new Promise((r) => process.once('message', r)), real = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...x) => real(f, ms >= 1000 && ms < 10000 ? ms / 100 : ms, ...x);
globalThis.fetch = async (url) => { await go; return String(url).includes('/app/installations?') ? new Response('[{"id":5,"account":{"login":"acme"},"repository_selection":"all"}]') : new Response('{"message":"away"}', { status: 502 }); };`;
const free = () => new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

test('GitHub away when the token has to be made: the open screen gets the reason, and it is not a limit', { timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-')), port = await free(), password = 'correct horse battery';
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ id: 1, slug: 'acme-panel', pem: KEYS.privateKey }));
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(PRELOAD)}`, fileURLToPath(new URL('../images/clock/panel/main.mjs', import.meta.url))], {
    env: { PATH: process.env.PATH, PANEL_ORG: 'acme', PANEL_PASSWORD: password, PANEL_DATA_DIR: dir, PANEL_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  await new Promise((r) => child.stdout.on('data', (c) => { out += c; if (out.includes('listening')) r(); }));
  const ask = (p, opts, body) => new Promise((resolve, reject) => { const req = http.request({ host: '127.0.0.1', port, path: p, ...opts, headers: { host: 'panel.example', 'x-forwarded-proto': 'https', ...opts.headers } }, resolve); req.on('error', reject); req.end(body); });
  const entered = await ask('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } }, new URLSearchParams({ password }).toString());
  entered.resume();
  const screen = await ask('/events', { headers: { cookie: entered.headers['set-cookie'][0].split(';')[0] } }), seen = [];
  await new Promise((resolve) => {
    let text = '';
    screen.on('data', (c) => { text += c; for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) if (text.startsWith('data: ')) { seen.push(JSON.parse(text.slice(6, i)).trouble); if (seen.length === 1) child.send('away'); else resolve(); } });
  });
  assert.deepEqual(seen, [null, { text: 'GitHub ne répond pas' }]);
  screen.destroy();
});
