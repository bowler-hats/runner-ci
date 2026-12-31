// Pages of the panel and of the guide, on made-up data and a fixed hour, for the before/after of a pull request
// (tests/before-after.mjs). The panel is the real one, its reader and its server, in front of the fake GitHub of its tests:
// no network, no password, nothing kept. Prints its address. Not a test file.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createClient, createTokens } from '../images/clock/github.mjs';
import { readConfig } from '../images/clock/panel/config.mjs';
import { createMachines } from '../images/clock/panel/machines.mjs';
import { createReader } from '../images/clock/panel/reader.mjs';
import { createPanelServer } from '../images/clock/panel/server.mjs';
import { renderPage } from '../tools/site.mjs';
import { world, fakeFetch, KEYS } from './panel-fake.mjs';

const log = { info() {}, warn() {}, error: console.error };
const w = world(), now = () => w.now, fetch = fakeFetch(w);
const config = readConfig({ PANEL_ORG: 'acme', PANEL_CLOCK_URL: 'http://clock:8787', PANEL_SIGN_PAGE: 'https://sign.example/' });
const app = { id: 1, slug: 'acme-panel', pem: KEYS.privateKey };
const client = createClient({ fetch, sleep: async () => { throw new Error('the fake GitHub asks to wait'); }, now, cacheLimit: 1_000_000 });
const reader = createReader({ config, client, tokens: createTokens({ client, app, now }), machines: createMachines({ now }), log, now, fetch });
const round = await reader.round();
if (!round.ok) throw new Error(`the fake GitHub is not read: ${JSON.stringify(round)}`);
const state = { ...reader.state(), at: new Date(w.now).toISOString(), every: 5 };

// One panel per page, each at its own stage.
const panel = (stage, known = true) => createPanelServer({
  config, log, now, client, auth: { check: () => known, login: () => 'no', cookie: () => '' }, getApp: () => (stage === 'create' ? null : app), startApp() {},
  stage: () => stage, state: () => (stage === 'ready' ? state : null), trouble: () => null, healthy: () => true, onScreen() {},
});
const board = panel('ready'), setup = panel('start');
const pages = { '/board': board, '/password': panel('ready', false), '/create': panel('create'), '/install': panel('install'), '/start': setup };

// The version and the digests are made up: a release alone changes nothing on the page.
const digest = `sha256:${'0'.repeat(64)}`;
const images = ['runner-ci', 'runner-ci-egress'].map((name) => ({ name: `ghcr.io/bowler-hats/${name}`, version: '1.0.0', digest }));
const guide = renderPage(readFileSync(new URL('../GUIDE.md', import.meta.url), 'utf8'), { version: '1.0.0', images });

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://local');
  if (pathname === '/guide') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(guide); }
  req.headers['x-forwarded-proto'] = 'https'; // what the reverse proxy says in front of the real panel
  if (pages[pathname]) { req.url = '/'; return pages[pathname].emit('request', req, res); }
  return (pathname === '/stage' ? setup : board).emit('request', req, res); // only the pages before the board ask for the stage
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
