// Entry point of the panel container. Settings: GUIDE.md, section "Panel"; clock/.env.example.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createClient, createTokens } from '../github.mjs';
import { createLogger } from '../redact.mjs';
import { loadApp } from '../app.mjs';
import { readConfig } from './config.mjs';
import { createAuth, loadSalt } from './auth.mjs';
import { createMachines } from './machines.mjs';
import { createReader, IDLE } from './reader.mjs';
import { createPanelServer } from './server.mjs';

const log = createLogger();
const die = (e) => { log.error(e.message); process.exit(1); };
let config, auth, app, kept = {};
const file = () => join(config.dataDir, 'state.json');
try {
  config = readConfig();
  auth = config.password ? createAuth({ password: config.password, salt: loadSalt(config.dataDir) }) : null;
  app = loadApp(config);
} catch (e) { die(e); }
try { kept = JSON.parse(readFileSync(file(), 'utf8')); } catch { /* first start, or an unreadable file: found again */ }

const stop = new AbortController();
let wake = () => {};
const pause = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); wake = () => { clearTimeout(t); resolve(); }; });
// The board does not hold a round for a limit of GitHub: the round ends there and the next one comes when GitHub says.
const sleep = async (ms) => {
  if (ms > 5000 || stop.signal.aborted) throw Object.assign(new Error('GitHub asks to wait'), { until: Date.now() + ms });
  await new Promise((resolve) => setTimeout(resolve, ms));
};
const client = createClient({ sleep, log, userAgent: 'runner-ci-panel', cacheLimit: 20_000_000 });
const machines = createMachines({ kept: kept.machines });
let reader = null, stage = app ? 'start' : 'create', state = null, trouble = null, started = Date.now(), saved = '';

function startApp(created) {
  app = created;
  stage = stage === 'create' ? 'install' : 'start';
  reader = createReader({ config, client, tokens: createTokens({ client, app }), machines, log, versions: kept.versions });
  log.info(`panel started: App ${app.slug ?? app.id}, organization ${config.org}`);
  wake();
}
function save() {
  const text = JSON.stringify({ machines: machines.keep(), versions: { ...kept.versions, ...reader.keep() } });
  if (text === saved) return;
  try { writeFileSync(`${file()}.tmp`, text, { mode: 0o600 }); renameSync(`${file()}.tmp`, file()); saved = text; } catch (e) { log.warn(`state not saved: ${e.message}`); }
}

const server = createPanelServer({ config, auth, log, now: Date.now, client, getApp: () => app, startApp, stage: () => stage, state: () => state, trouble: () => trouble, healthy: () => !reader || Date.now() - started < 3 * IDLE, onScreen: () => wake() });
server.on('error', die);
server.listen(config.port, '0.0.0.0', () => log.info(`listening on port ${config.port}`));
if (!auth) log.warn('PANEL_PASSWORD is missing or shorter than 12 characters: nothing is shown until it is set');
if (app && auth) startApp(app);

async function loop() {
  while (!stop.signal.aborted) {
    if (!reader) { await pause(IDLE); continue; }
    started = Date.now();
    const r = await reader.round();
    if (r.missing) stage = 'install';
    trouble = r.trouble ?? null;
    if (r.ok) {
      stage = 'ready';
      state = { ...reader.state(), at: new Date(started).toISOString(), every: Math.round(r.wait / 1000) };
      server.publish();
      save();
      // Nobody looks: a round every five minutes keeps the board ready and the number of machines known.
      await pause(server.screens() ? Math.max(1000, r.wait - (Date.now() - started)) : IDLE);
    } else {
      server.publish();                    // the same state, with the reason why there is no newer one
      await pause(Math.min(IDLE, r.wait));
    }
  }
}
const running = loop().catch(die);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log.info(`${signal}: stopping`);
    stop.abort();
    wake();
    server.release();
    server.close();
    server.closeAllConnections();
    await Promise.race([running, new Promise((r) => setTimeout(r, 2000))]);
    process.exit(0);
  });
}
