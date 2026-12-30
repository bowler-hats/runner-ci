// The clock itself: discovery of the scheduled workflows of the served accounts (every 15 minutes), and a round every minute
// that launches the slot GitHub's scheduler missed, cancels duplicates, and signals Healthchecks.
import { selectInstallations, classifyWorkflow, slotAt, graceFor, decide, duplicates, isLate, dueForCheck, blindAccounts, SERVING_EVENTS } from './decide.mjs';
import { HttpError, RateLimited } from './github.mjs';
import { mentionsSchedule } from './workflow-yaml.mjs';
import { saveState } from './state.mjs';

export const ROUND_MS = 60_000;
export const DISCOVERY_MS = 15 * 60_000;
// After a discovery the API failed, the next one comes sooner: until it succeeds every round counts as failed, long after GitHub
// is back.
export const DISCOVERY_RETRY_MS = 5 * 60_000;
export const HEALTHY_MS = 5 * ROUND_MS + 120_000;
const MAX_DISPATCH_ATTEMPTS = 6;
const UNCERTAIN_MS = 2 * 60_000; // after a launch whose outcome is unknown, no new launch before the runs have been read again
// An error (a round that fails, a read or a cancel that fails on one workflow) is reported once it has lasted as long as two
// discoveries: a short GitHub outage mends itself and calls for nothing.
const HOLD_MS = 2 * DISCOVERY_MS;

export function createClock({ config, app, client, tokens, state, pinger, log, now = Date.now, sleep, persist = (s) => saveState(config.dataDir, s) }) {
  let catalog = []; // one entry per scheduled workflow of the served accounts
  let discoveredAt = 0;
  let served = [];
  let ignored = [];
  let discoveryErrors = []; // {where, text, since}: since = the first of the discoveries in a row where `where` was in error
  let discoveryApiFailure = false;
  let blind = []; // the accounts where nothing is left to watch, as sentences: every round fails until they are seen again
  let lastRound = null;
  let failingSince = null; // start of the first of the failed rounds in a row, null after a good one
  const createdAt = now();
  let roundStartedAt = 0;
  let pausedUntil = 0;
  let reported = ''; // the problems last written to the log
  let loggedIgnored = ''; // the ignored installations last written to the log
  let loggedOffDefault = new Set(); // the workflows left out as not on the default branch, last written to the log
  let appInfo = { id: app.id, slug: app.slug };

  // A call with the installation's token, retried once with a fresh token when GitHub says the token is no longer valid.
  async function withToken(installationId, call) {
    try {
      return await call(await tokens.get(installationId));
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 401) throw e;
      tokens.forget(installationId);
      return call(await tokens.get(installationId));
    }
  }

  async function discover() {
    const jwt = tokens.jwt();
    if (!appInfo.slug) {
      appInfo = { id: app.id, slug: (await client.request('GET', '/app', { jwt })).data.slug ?? null };
    }
    const installations = await client.paginate('/app/installations', { jwt });
    const selection = selectInstallations(installations, config.accounts);
    const previous = new Map(catalog.map((e) => [e.key, e]));
    const next = [];
    const counts = Object.fromEntries(config.accounts.map((a) => [a, 0])); // scheduled workflows per account; an account read in part is left out
    const offDefault = new Set(); // workflows GitHub knows whose file is not on the default branch: never scheduled
    const errors = [];
    let apiFailure = false;
    const note = (e, where) => {
      errors.push({ where, text: `${where}: ${e.message}`, since: discoveryErrors.find((x) => x.where === where)?.since ?? now() });
      if (!(e instanceof HttpError) || e.status >= 500 || e.status === 401) apiFailure = true; // not a refusal specific to that repository
    };
    for (const inst of selection.served) {
      const login = inst.account.login.toLowerCase();
      const before = errors.length;
      let repos;
      try {
        repos = await withToken(inst.id, (token) => client.paginate('/installation/repositories', { token }, 'repositories'));
      } catch (e) {
        if (e instanceof RateLimited) throw e;
        note(e, inst.account.login);
        next.push(...catalog.filter((x) => x.installationId === inst.id)); // keep what was known
        delete counts[login];
        continue;
      }
      for (const repo of repos.filter((r) => !r.archived && !r.disabled)) {
        try {
          const found = await withToken(inst.id, (token) => discoverRepo(inst.id, token, repo, previous, offDefault));
          next.push(...found);
        } catch (e) {
          if (e instanceof RateLimited) throw e;
          note(e, repo.full_name);
          next.push(...catalog.filter((x) => x.repo === repo.full_name));
        }
      }
      if (errors.length > before) delete counts[login];
      else counts[login] = next.filter((x) => x.installationId === inst.id).length;
    }
    catalog = next;
    served = selection.served.map((i) => i.account.login);
    ignored = selection.ignored;
    discoveryErrors = errors;
    discoveryApiFailure = apiFailure;
    discoveredAt = now();
    // An App that lost its installation or its repositories answers without an error: only what was seen before tells it from
    // an App with nothing to do. Remembered across restarts, or an update of the stack would clear the alarm.
    blind = blindAccounts(state.seen, counts);
    const seen = Object.fromEntries(config.accounts.map((a) => [a, counts[a] || state.seen[a]]).filter(([, n]) => n));
    let changed = JSON.stringify(seen) !== JSON.stringify(state.seen);
    state.seen = seen;
    // Written when they change only: with no account served, a discovery runs every round.
    const ignoredText = ignored.map((i) => `installation of ${i.login} ignored: ${i.reason}`).join('\n');
    if (ignoredText !== loggedIgnored) for (const l of ignoredText ? ignoredText.split('\n') : []) log.warn(l);
    loggedIgnored = ignoredText;
    for (const n of offDefault) if (!loggedOffDefault.has(n)) log.info(`${n}: not on the default branch, left out (GitHub never schedules it)`);
    loggedOffDefault = errors.length ? new Set([...loggedOffDefault, ...offDefault]) : offDefault;
    for (const e of errors) log.warn(`discovery: ${e.text}`);
    // The clock only remembers launches of workflows it still sees (a complete discovery only).
    if (!errors.length && !blind.length) {
      const keys = new Set(catalog.map((e) => e.key));
      for (const k of Object.keys(state.launched)) if (!keys.has(k)) { delete state.launched[k]; changed = true; }
    }
    if (changed) persist(state);
  }

  async function discoverRepo(installationId, token, repo, previous, offDefault) {
    const workflows = await client.paginate(`/repos/${repo.full_name}/actions/workflows`, { token, cache: true }, 'workflows');
    const out = [];
    for (const w of workflows) {
      if (!w.path.startsWith('.github/workflows/') || (w.state !== 'active' && w.state !== 'disabled_inactivity')) continue;
      let text = null;
      try {
        text = (await client.request('GET', `/repos/${repo.full_name}/contents/${w.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(repo.default_branch)}`, { token, raw: true, cache: mentionsSchedule })).data; // kept for the next 304 only when scheduled
      } catch (e) {
        if (!(e instanceof HttpError) || e.status !== 404) throw e;
      }
      const c = classifyWorkflow({ state: w.state, text });
      const key = `${repo.full_name}#${w.id}`;
      if (text == null) offDefault.add(`${repo.full_name} ${w.path.slice('.github/workflows/'.length)}`);
      if (c.status === 'ignored' || c.status === 'unscheduled') continue;
      out.push({
        ...(previous.get(key) ?? {}),
        key, installationId, repo: repo.full_name, branch: repo.default_branch, id: w.id, path: w.path,
        name: `${repo.full_name} ${w.path.slice('.github/workflows/'.length)}`,
        createdAt: w.created_at, status: c.status, crons: c.crons, reason: c.reason,
      });
    }
    return out;
  }

  // Remembers an error on one workflow under `field` ('problem': a read that fails, cleared by the next good read;
  // 'cancelProblem': a cancel that fails, cleared only by a cancel that works or by a read that shows nothing left to cancel).
  // It is reported (-late) once it has lasted HOLD_MS: each has its own `since`, a good read of the runs does not reset the other.
  function noteProblem(entry, text, field = 'problem') {
    if (!entry[field]) {
      entry[field] = { text, since: now() };
      log.warn(`${entry.name}: ${text}`);
    } else entry[field].text = text;
  }

  // One covered workflow: read its runs when due, cancel duplicates, dispatch the missed slot.
  async function serve(entry, report) {
    const t = now();
    const slot = slotAt(entry.crons, t);
    if (!slot || !dueForCheck({ now: t, slot, grace: graceFor(entry.crons, slot, config.grace), lastCheck: entry.lastCheck, checkedSlot: entry.checkedSlot })) return;
    const iso = slot.toISOString();
    // One event at a time, on the default branch: the runs of pull requests would otherwise fill the page. The launches are read
    // only when the slot is still empty: neither a run of GitHub's own schedule nor a launch by the clock.
    const launched = state.launched[entry.key];
    const runs = [];
    for (const event of SERVING_EVENTS) {
      runs.push(...await withToken(entry.installationId, async (token) => {
        const { data } = await client.request('GET', `/repos/${entry.repo}/actions/workflows/${entry.id}/runs?per_page=100&event=${event}&branch=${encodeURIComponent(entry.branch)}`, { token });
        return data.workflow_runs ?? [];
      }));
      if (launched?.slot === iso || runs.some((r) => Date.parse(r.created_at) >= slot.getTime())) break;
    }
    runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    entry.problem = null; // the read works again
    entry.lastCheck = t;
    entry.checkedSlot = iso;
    entry.lastRunAt = [runs[0]?.created_at, launched?.at].filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
    let cancelFailure = null;
    for (const id of duplicates({ crons: entry.crons, runs, launched })) {
      try {
        await withToken(entry.installationId, (token) => client.request('POST', `/repos/${entry.repo}/actions/runs/${id}/cancel`, { token }));
        report.cancelled++;
        log.info(`${entry.name}: duplicate schedule run ${id} of slot ${iso} cancelled`);
      } catch (e) {
        if (e instanceof RateLimited) throw e;
        if (!(e instanceof HttpError) || e.status !== 409) cancelFailure = `cancel of run ${id}: ${e.message}`; // 409: already finished
      }
    }
    if (cancelFailure) noteProblem(entry, cancelFailure, 'cancelProblem');
    else entry.cancelProblem = null; // nothing left to cancel, or every cancel worked
    const d = decide({ now: t, crons: entry.crons, grace: config.grace, runs, launched, createdAt: entry.createdAt });
    if (d.action !== 'dispatch') { entry.lastError = null; return; }
    const attempts = entry.attempt?.slot === iso ? entry.attempt.n : 0;
    if (attempts >= MAX_DISPATCH_ATTEMPTS) { // given up for this slot: reported in -late (lastError) until a run appears or the next slot is served
      if (entry.abandoned !== iso) { // the reason of a refusal, if there was one, stays in the text
        entry.abandoned = iso;
        entry.lastError = `${entry.lastError ? `${entry.lastError}; ` : ''}launch of slot ${iso} given up after ${attempts} attempts`;
        log.warn(`${entry.name}: ${entry.lastError}`);
      }
      return;
    }
    if (entry.uncertain?.slot === iso && t - entry.uncertain.at < UNCERTAIN_MS) return; // the last launch may have gone through: wait for the runs to show it
    entry.attempt = { slot: iso, n: attempts + 1 };
    const at = new Date(now()).toISOString();
    try {
      // Never retried by the client: a lost answer may hide a run that was created. The next round reads the runs again and
      // launches again only if none appeared.
      await withToken(entry.installationId, (token) => client.request('POST', `/repos/${entry.repo}/actions/workflows/${entry.id}/dispatches`, { token, body: { ref: entry.branch }, retry: false }));
    } catch (e) {
      if (e instanceof RateLimited) throw e;
      if (!(e instanceof HttpError) || e.status >= 500) entry.uncertain = { slot: iso, at: t };
      if (!(e instanceof HttpError) || e.status >= 500 || e.status === 401) throw e;
      entry.lastError = `dispatch of slot ${iso} refused: ${e.message}`;
      return;
    }
    entry.lastError = null;
    entry.lastRunAt = at;
    state.launched[entry.key] = { slot: iso, at };
    persist(state);
    report.dispatched++;
    log.info(`${entry.name}: slot ${iso} had no run, dispatched on ${entry.branch}`);
  }

  async function round(signal) {
    const t0 = now();
    roundStartedAt = t0;
    const report = { at: new Date(t0).toISOString(), dispatched: 0, cancelled: 0, late: [], uncovered: [], failure: null };
    const apiErrors = [];
    try {
      if (now() < pausedUntil) throw new RateLimited('API', 'calls', pausedUntil);
      // Until an account is served (the App just created, its installation not seen yet), every round looks again.
      if (!discoveredAt || !served.length || now() - discoveredAt >= (discoveryApiFailure ? DISCOVERY_RETRY_MS : DISCOVERY_MS)) await discover();
      for (const entry of catalog.filter((e) => e.status === 'covered')) {
        if (signal?.aborted) break;
        try {
          await serve(entry, report);
        } catch (e) {
          if (e instanceof RateLimited) throw e;
          // One workflow in error never stops the others; a failure of the API itself fails the round at the end.
          if (e instanceof HttpError && e.status < 500 && e.status !== 401) noteProblem(entry, e.message);
          else apiErrors.push(`${entry.name}: ${e.message}`);
        }
      }
      if (apiErrors.length) throw new Error(`${apiErrors.length} API error(s), first: ${apiErrors[0]}`);
      if (discoveryApiFailure) throw new Error(`discovery: ${discoveryErrors[0].text}`);
      if (blind.length) throw new Error(blind.join('; '));
    } catch (e) {
      if (e instanceof RateLimited) pausedUntil = e.until;
      report.failure = e.message;
      log.error(`round failed: ${e.message}`);
    }
    // Discovery errors are kept until the next discovery succeeds: the coverage of those repositories is unknown.
    const t = now();
    // -late: a workflow that is behind, a launch GitHub refused, an error that lasts. -uncovered: what the clock cannot launch.
    const behind = catalog.filter((e) => e.status === 'covered' && e.lastRunAt !== undefined &&
      isLate({ now: t, crons: e.crons, grace: config.grace, since: e.lastRunAt ?? e.createdAt })).map((e) => `${e.name}: two slots in a row without a run`);
    const stuck = catalog.filter((e) => e.lastError).map((e) => `${e.name}: ${e.lastError}`);
    const lasting = catalog.flatMap((e) => ['problem', 'cancelProblem'].filter((f) => e[f] && t - e[f].since >= HOLD_MS).map((f) => `${e.name}: ${e[f].text}`));
    const unknown = discoveryErrors.filter((e) => discoveredAt - e.since >= DISCOVERY_MS).map((e) => `coverage unknown, ${e.text}`);
    report.late = [...behind, ...stuck, ...lasting, ...unknown];
    report.uncovered = catalog.filter((e) => e.status === 'uncovered').map((e) => `${e.name}: ${e.reason}`);
    report.durationMs = now() - t0;
    if (signal?.aborted) return report; // stopping: no signal to Healthchecks for a round cut short
    lastRound = report;
    failingSince = report.failure ? failingSince ?? t0 : null;
    const list = [...report.late, ...report.uncovered.map((u) => `not covered, ${u}`)].join('\n');
    if (list !== reported) { // the names stay out of the status page: they are logged here, when the list changes
      for (const item of list.split('\n').filter(Boolean)) log.warn(`to report: ${item}`);
      if (!list) log.info('nothing to report any more');
      reported = list;
    }
    log.info(`round: ${report.dispatched} dispatched, ${report.cancelled} cancelled, ${report.late.length} late, ${report.uncovered.length} not covered${report.failure ? `, FAILED: ${report.failure}` : ''}`);
    if (pinger.enabled) {
      // A failed round is only logged at first ('log' leaves the check as it is): the check fails once the failures have lasted
      // HOLD_MS, or by its own silence when its period and grace time are shorter than that.
      if (report.failure) {
        const since = `rounds failing since ${new Date(failingSince).toISOString()}`;
        await pinger.ping(config.hcSlug, t - failingSince >= HOLD_MS ? false : 'log', `${since}\n${report.failure}`);
      } else {
        await pinger.ping(config.hcSlug, true, `${report.dispatched} dispatched, ${report.cancelled} cancelled`);
        await pinger.ping(`${config.hcSlug}-late`, report.late.length === 0, report.late.join('\n'));
        await pinger.ping(`${config.hcSlug}-uncovered`, report.uncovered.length === 0, report.uncovered.join('\n'));
      }
    }
    return report;
  }

  return {
    round,
    discover,
    // Runs rounds until the signal aborts; a round is never started late by more than its own duration.
    async loop(signal) {
      while (!signal.aborted) {
        const started = now();
        await round(signal);
        await sleep(Math.max(1000, ROUND_MS - (now() - started)), signal);
      }
    },
    lastRoundAt: () => lastRound && Date.parse(lastRound.at),
    // Alive: a round started less than HEALTHY_MS ago, or the clock itself did (the first round, the App just created).
    healthy: () => now() - Math.max(createdAt, roundStartedAt) < HEALTHY_MS,
    // Counts and account names only, never a repository or workflow name (those are in the log and in the -late and -uncovered checks).
    status() {
      return {
        app: appInfo,
        installUrl: null,
        served,
        ignored,
        covered: catalog.filter((e) => e.status === 'covered').length,
        uncovered: catalog.filter((e) => e.status === 'uncovered').length,
        problems: lastRound ? lastRound.late.length + (lastRound.failure ? 1 : 0) : discoveryErrors.length,
        discoveredAt: discoveredAt ? new Date(discoveredAt).toISOString() : null,
        lastTour: lastRound && { at: lastRound.at, dispatched: lastRound.dispatched, cancelled: lastRound.cancelled },
      };
    },
  };
}
