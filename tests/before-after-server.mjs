// Pages of the panel, of the clock, of the backup and of the guide, on made-up data and a fixed hour, for the before/after of a pull request
// (tests/before-after.mjs). The panel is the real one, its reader and its server, in front of the fake GitHub of its tests:
// no network, no password, nothing kept. Prints its address. Not a test file.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { installUrl, setupPage as clockSetupPage, statusPage as clockStatusPage } from '../images/clock/app.mjs';
import { readConfig as readClockConfig } from '../images/clock/config.mjs';
import { createClient, createTokens } from '../images/clock/github.mjs';
import { readConfig } from '../images/clock/panel/config.mjs';
import { createMachines } from '../images/clock/panel/machines.mjs';
import { createReader } from '../images/clock/panel/reader.mjs';
import { createPanelServer } from '../images/clock/panel/server.mjs';
import { setupPage, statusPage } from '../images/backup/pages.mjs';
import { readConfig as readBackupConfig } from '../images/backup/settings.mjs';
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

// The two pages of the backup: before its App exists, then after a night with failures, its own and two repositories'.
const failed = [{ repo: null, text: 'the disk is full' }, { repo: 'repo-abc123', text: 'counts differ' }, { repo: 'repo-def456', text: 'branches and tags differ: 0 missing, 1 extra, 3 moved' }];
const gone = [['branches', 'feature/example'], ['tags', 'v1.0.0'], ['issues', 7], ['repositories', 'old']]
  .map(([kind, name]) => ({ night: '2026-01-04', repo: 'acme/shop', kind, name, ...(['branches', 'tags'].includes(kind) && { sha: '0123456789abcdef' }) }));
const status = {
  app: { id: 1, slug: 'acme-backup' }, installUrl: 'https://github.com/apps/acme-backup/installations/new', offsite: 'restic', running: null,
  next: { passLocal: '2026-01-06 02:30 Europe/Paris', restoreTest: '2026-02-01' },
  lastPass: { at: '2026-01-05T01:30:00Z', ok: false, seconds: 95, repositories: 12, offsite: 'restic: snapshot 0a1b2c3d written', attachments: { missed: 3, newlyMissed: 1 }, unread: { rulesets: 2 }, kept: { branches: 4 }, failures: failed },
  lastRestore: { at: '2026-01-01T02:00:00Z', ok: true, checked: 12, source: 'restic', failures: [] },
};
const backup = {
  '/backup-create': setupPage(readBackupConfig({ BACKUP_ORG: 'acme' }), 'state', 'http://192.0.2.10:8788'),
  '/backup': statusPage(status, new Map([['repo-abc123', 'acme/shop'], ['repo-def456', 'acme/site']]), gone),
};
// The two pages of the clock, the same way.
const clock = {
  '/clock-create': clockSetupPage(readClockConfig({ CLOCK_ORG: 'acme' }), 'state', 'http://192.0.2.10:8787'),
  '/clock': clockStatusPage({
    app: { id: 1, slug: 'acme-clock' }, installUrl: installUrl('acme-clock'), served: ['acme'], ignored: [{ login: 'example', reason: 'account not listed in CLOCK_ACCOUNTS' }],
    covered: 12, uncovered: 1, problems: 2, discoveredAt: '2026-01-05T09:50:00.000Z', lastTour: { at: '2026-01-05T09:59:00.000Z', dispatched: 1, cancelled: 0 },
  }),
};
const plain = { '/guide': guide, ...clock, ...backup };

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://local');
  if (plain[pathname]) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(plain[pathname]); }
  req.headers['x-forwarded-proto'] = 'https'; // what the reverse proxy says in front of the real panel
  if (pages[pathname]) { req.url = '/'; return pages[pathname].emit('request', req, res); }
  return (pathname === '/stage' ? setup : board).emit('request', req, res); // only the pages before the board ask for the stage
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
