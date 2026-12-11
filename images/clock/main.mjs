// Entry point of the clock container. Settings: GUIDE.md, section "Clock"; clock/.env.example.
import { readConfig } from './config.mjs';
import { createLogger } from './redact.mjs';
import { loadApp } from './app.mjs';
import { createClient, createTokens } from './github.mjs';
import { createPinger } from './healthchecks.mjs';
import { loadState } from './state.mjs';
import { createClock } from './clock.mjs';
import { createHttpServer } from './server.mjs';

const log = createLogger();

// Sleeps `ms`, or less when the signal aborts (stop requested).
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});

let config;
try {
  config = readConfig();
} catch (e) {
  log.error(e.message);
  process.exit(1);
}
const stop = new AbortController();
// A wait cut short by the stop request ends the call that waited: no quick retries while stopping.
const wait = async (ms) => {
  await sleep(ms, stop.signal);
  if (stop.signal.aborted) throw new Error('stopping');
};
const client = createClient({ sleep: wait, log });
const pinger = createPinger({ key: config.hcKey, sleep: wait, log });
const state = loadState(config.dataDir);
let clock = null;
let running = null;

function start(app) {
  const tokens = createTokens({ client, app });
  clock = createClock({ config, app, client, tokens, state, pinger, log, sleep });
  running = clock.loop(stop.signal).catch((e) => { log.error(`loop stopped: ${e.message}`); process.exit(1); });
  log.info(`clock started: App ${app.slug ?? app.id}, accounts ${config.accounts.join(', ')}, grace ${config.grace / 1000} s`);
}

let app;
try {
  app = loadApp(config);
} catch (e) {
  log.error(e.message);
  process.exit(1);
}

// Healthy while it waits for the App, then while the clock lives and its last round started less than HEALTHY_MS ago.
const healthy = () => !clock || clock.healthy();
const server = createHttpServer({ config, log, now: Date.now, getClock: () => clock, startClock: start, client, healthy });
server.on('error', (e) => { log.error(`http: ${e.message}`); process.exit(1); });
server.listen(config.port, '0.0.0.0', () => log.info(`listening on port ${config.port}`));
if (app) start(app);
else log.info('no GitHub App yet: open the clock page to create it');

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log.info(`${signal}: stopping`);
    stop.abort();
    server.close();
    server.closeAllConnections?.();
    await running;
    process.exit(0);
  });
}
