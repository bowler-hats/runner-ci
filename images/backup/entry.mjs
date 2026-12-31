// Entry point of the backup container. Modes (first argument): `serve` (default: scheduler, status page, /healthz), `once` (one
// nightly pass, then exit 1 on failure), `restore-test` (one restore test, same). Settings: GUIDE.md, section "Backup"; backup/.env.example.
import { readConfig } from './settings.mjs';
import { createScrubber, createBackupLogger, namedPinger } from './scrub.mjs';
import { loadApp } from '../clock/app.mjs';
import { createClient, createTokens } from '../clock/github.mjs';
import { createPinger } from '../clock/healthchecks.mjs';
import { loadState, saveState } from './store.mjs';
import { createOffsite } from './offsite.mjs';
import { createBackup } from './pass.mjs';
import { dueNow, nextNightly, nextRestore, localTime, dayOf } from './schedule.mjs';
import { createHttpServer } from '../clock/server.mjs';
import { setupPage, statusPage } from './pages.mjs';
import { writableProblem } from './folders.mjs';

const mode = process.argv[2] ?? 'serve';
let names = () => [];
let scrub = createScrubber();
let log = createBackupLogger(scrub);
if (!['serve', 'once', 'restore-test'].includes(mode)) {
  log.error(`unknown mode "${mode}": serve, once or restore-test`);
  process.exit(2);
}

let config;
try {
  config = readConfig();
} catch (e) {
  log.error(e.message);
  process.exit(1);
}
scrub = createScrubber({ secrets: config.secrets, names: () => names() });
log = createBackupLogger(scrub);

const stop = new AbortController();
const sleep = (ms) => new Promise((resolve) => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); stop.signal.removeEventListener('abort', done); resolve(); }
  stop.signal.addEventListener('abort', done, { once: true });
});
const wait = async (ms) => {
  await sleep(ms);
  if (stop.signal.aborted) throw new Error('stopping');
};
const client = createClient({ sleep: wait, log, userAgent: 'runner-ci-backup' });
const rawPinger = createPinger({ key: config.hcKey, sleep: wait, log });
// Ping bodies are scrubbed like logs; the attachments alert alone keeps the repository names (a private e-mail, by decision).
const pinger = namedPinger(rawPinger, scrub, createScrubber({ secrets: config.secrets }));
const dumpProblem = writableProblem(config.dumpDir);
if (dumpProblem) log.error(dumpProblem);
const state = loadState(config.dataDir);
const persist = (s) => saveState(config.dataDir, s);

function build(app) {
  const tokens = createTokens({ client, app });
  const backup = createBackup({ config, app, client, tokens, state, persist, pinger, log, scrub, offsite: createOffsite({ config }) });
  names = backup.knownNames;
  return backup;
}

let app;
try {
  app = loadApp(config);
} catch (e) {
  log.error(e.message);
  process.exit(1);
}

if (mode !== 'serve') {
  if (!app) {
    log.error('no GitHub App: create it from the page of a `serve` container, or set BACKUP_APP_ID and put its key in /data/app.pem');
    process.exit(1);
  }
  process.on('SIGTERM', () => stop.abort());
  const backup = build(app);
  const summary = await (mode === 'once' ? backup.nightly(stop.signal) : backup.restoreTest(stop.signal));
  process.exit(summary?.ok ? 0 : 1);
}

// serve
let backup = null;
let lastTick = Date.now();
let loop = null;
const TICK_MS = 30_000;
const HEALTHY_MS = 5 * 60_000;
const MAX_RUN_MS = 24 * 3_600_000;
let runStarted = 0;

async function tick() {
  lastTick = Date.now();
  if (!backup || backup.running() || stop.signal.aborted) return;
  const now = new Date();
  try {
    runStarted = Date.now();
    const job = dueNow(now, config, state);
    if (job === 'pass') await backup.nightly(stop.signal);
    else if (job === 'restore') await backup.restoreTest(stop.signal);
  } catch (e) {
    log.error(`run stopped: ${e.message}`);
  }
}
function start(a) {
  backup = build(a);
  // A run stopped hard may have left a token in a remote or a lock: tidied before anything else, the loop only after (never
  // a pass on the same files at the same time).
  backup.tidy().finally(() => {
    if (stop.signal.aborted) return;
    loop = setInterval(tick, TICK_MS);
    tick();
  });
  log.info(`backup started: App ${a.slug ?? a.id}, nightly at ${config.time} ${config.tz}, restore test on day ${config.restoreDay}, off-site ${config.offsite}${config.resticRepository ? ' (restic)' : ''}`);
}
const healthy = () => !backup || (Date.now() - lastTick < HEALTHY_MS && !(backup.running() && Date.now() - runStarted > MAX_RUN_MS));
// A failed restore test runs again after the next pass (schedule.mjs, restoreDue).
const status = () => {
  const pass = nextNightly(new Date(), config.time, config.tz);
  const restoreTest = state.lastRestore?.ok === false ? dayOf(pass, config.tz) : nextRestore(new Date(), config.restoreDay, state.lastRestoreMonth, config.tz);
  return { ...backup.status(), next: { pass: pass.toISOString(), passLocal: localTime(pass, config.tz), restoreTest } };
};
const view = { status: () => status() };
const server = createHttpServer({
  config, log, now: Date.now, getClock: () => (backup ? view : null), startClock: start, client, healthy,
  pages: { setupPage, statusPage: (s) => statusPage(s, backup ? backup.nameMap() : new Map(), backup ? backup.gone() : []) },
});
server.on('error', (e) => { log.error(`http: ${e.message}`); process.exit(1); });
server.listen(config.port, '0.0.0.0', () => log.info(`listening on port ${config.port}`));
if (app) start(app);
else log.info('no GitHub App yet: open the backup page to create it');

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log.info(`${signal}: stopping`);
    stop.abort();
    clearInterval(loop);
    server.close();
    server.closeAllConnections?.();
    while (backup?.running()) await new Promise((r) => setTimeout(r, 100));
    process.exit(0);
  });
}
