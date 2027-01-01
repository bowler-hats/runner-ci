// Reads the organization with the panel's App and makes the one state object the board draws. GitHub is the only source:
// nothing is typed by hand, nothing is written to GitHub.
// What is read, and when (all conditional requests: an answer that did not change costs nothing of the App's quota):
// - every round: the latest runs of each repository, the jobs of the runs that are not finished, the runners;
// - every 15 s: the open pull requests; their checks only when something ran on their head since, or after 5 minutes;
// - every minute: the runs of the default branch, the merged pull requests (version released), the report issue, the clock;
// - every 5 minutes: the list of repositories, the registers of the projects (the only files the App may read).
import { machineOf } from './machines.mjs';
import { readReport, readDue, readAlert, readSpending, readPlan } from './report.mjs';

// Said as the board says the urgent gaps of the report (panel.js): the repository, then the case in its own words.
const urgentOf = (repo, text) => (repo && repo !== 'organisation' ? `${repo} : ${text}` : text.charAt(0).toUpperCase() + text.slice(1));
import { readRegister } from './registers.mjs';

const MINUTE = 60_000;
const RUNS = 20;                         // runs read per repository: those still going, beyond it, are followed one by one
const PARALLEL = 10;
const RESERVE = 300;                     // requests of the hour's quota never spent
export const FAST = 5_000, IDLE = 5 * MINUTE, SLOWEST = MINUTE;
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const ALIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const SLOW = 10_000;                     // a request longer than this is given up: one repository must not hold the board
const WEEK = 7 * 24 * 60 * MINUTE;
const STALE = 7 * 60 * MINUTE; // two passes of the check missed (panel.js holds the same limit for the spending)

// Next round: at most ten requests a second on average (GitHub's secondary limit is 900 a minute), and never faster than
// what the rest of the hour's quota allows. spent: requests of the last round that GitHub counted.
export function pace({ calls, spent, remaining, resetIn }) {
  const quota = remaining === null || spent <= 0 ? 0 : remaining <= RESERVE ? SLOWEST : (spent * resetIn) / (remaining - RESERVE);
  return Math.min(SLOWEST, Math.max(FAST, calls * 100, quota));
}

// The client's waits. The board does not hold a round for a limit of GitHub of more than 10 s: the round ends there and the next one
// comes when GitHub says. The client also waits, 8 s at most, between two tries at a server that does not answer: that is no limit.
export const roundSleep = (stopped = () => false, now = Date.now) => async (ms) => {
  if (ms > 10_000 || stopped()) throw Object.assign(new Error('GitHub asks to wait'), { until: now() + ms });
  await new Promise((resolve) => setTimeout(resolve, ms));
};

// The guard's judge asks the owner to sign the head of a pull request in an annotation; on a draft it may not have judged yet.
const DRAFT = /^(judged|sensitive) draft: not asked yet/;
export function awaitsSignature(annotations) {
  const said = (re) => annotations.some((a) => a?.title === 'garde juge' && re.test(a.message ?? ''));
  return !said(DRAFT) && said(/needs the owner.s approval of its head commit$/);
}
// A draft that delivers has no version yet: its version check, and the check that sums them up, are red as expected.
export function hasFailed(checks, draft) {
  return checks.some((c) => FAILED.has(c.conclusion) && !(draft && (/^version\b/.test(c.name) || c.name === 'check')) && c.name !== 'juge' && c.name !== 'verrou');
}
// The reason a pull request gives for waiting for its owner: its first line for them, else its risk line.
const VALIDATE = /^À valider par [^:\n]{1,40}:[ \t]*(.+)$/m;
export const askOf = (body) => VALIDATE.exec(body ?? '')?.[1].trim() ?? null;
export const riskOf = (body) => /^Risk:[ \t]*(.+)$/m.exec(body ?? '')?.[1].trim() ?? null;

// What a pull request of a public repository does, in French: the first sentence of its French section, whose lines may be folded.
export function frenchOf(body) {
  const text = /^## Détail \(français\)[ \t]*\n([^]*)/m.exec((body ?? '').replace(/\r/g, ''))?.[1].split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.)\s)/).map((t) => t.trim()).find((t) => t && !/^(#|<!--|[|>]|[A-Z][a-zé]+:)/.test(t));
  const said = text?.split(/\n(?=[A-Z][a-zé]+:)/)[0].replace(/^([-*]|\d+\.)\s+/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').replace(/\s+/g, ' ').split(/(?<=[^.\s]{3}[.!?])\s/)[0].trim();
  return !said ? null : said.length > 200 ? `${said.slice(0, 199).replace(/\s\S*$/, '')}…` : said;
}

// Where a pull request was made: the thread and the project its body links to (written by the sessions that open them).
const THREAD = /https:\/\/claude\.ai\/code\/project\/(chan_[A-Za-z0-9]+)\?thread=(cmsg_[A-Za-z0-9]+)/;
export function madeIn(body) {
  const m = THREAD.exec(body ?? '');
  return m && { thread: m[0], project: `https://claude.ai/code/project/${m[1]}` };
}

const isBot = (u) => u?.type === 'Bot' || /\[bot\]$/.test(u?.login ?? '');
// An answer that concerns the App as a whole, whatever was asked.
const isGlobal = (e) => e.name === 'RateLimited' || !!e.until || e.status === 401;
const botName = (u) => (!isBot(u) ? null : /renovate/i.test(u.login) ? 'Renovate' : u.login.replace(/\[bot\]$/, ''));

export function createReader({ config, client, tokens, machines, log, versions = {}, now = Date.now, fetch: doFetch = globalThis.fetch }) {
  const repos = new Map();               // id -> what is known of a repository
  let lostReport = false, install = null, listAt = 0, runnersAt = 0, unheard = 0, runners = [], report = null, due = [], spending = null, plan = null, alerts = [], reportRepo = null, reportsAt = 0, clock = null, clockAt = 0;
  let calls = 0, quota = { remaining: null, reset: 0 }, until = 0, refused = false;

  async function get(path, opts = {}) {
    calls++;
    const token = opts.jwt ? undefined : await tokens.get(install.id);
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`GET ${path}: no answer in ${SLOW / 1000} s`)), SLOW); });
    const asked = client.request('GET', path, { ...opts, jwt: opts.jwt ? tokens.jwt() : undefined, token, cache: true, retry: false });
    const { data, headers } = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    if (!opts.jwt && headers.get('x-ratelimit-resource') === 'core') {
      const reset = Number(headers.get('x-ratelimit-reset')) * 1000, remaining = Number(headers.get('x-ratelimit-remaining'));
      quota = reset > quota.reset || quota.remaining === null ? { remaining, reset } : { remaining: Math.min(remaining, quota.remaining), reset: quota.reset };
    }
    return data;
  }
  // A file the App may read, as text; null when it does not exist or is out of its reach.
  async function fileOf(r, path, ref) {
    try { return await get(`/repos/${r.full}/contents/${path}${ref ? `?ref=${ref}` : ''}`, { raw: true }); } catch (e) { if (e.status === 403 || e.status === 404) return null; throw e; }
  }
  async function pages(path, key) {
    const items = [];
    for (let page = 1; page <= 10; page++) {
      const data = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`), list = key ? data[key] : data;
      items.push(...list);
      if (list.length < 100) break;
    }
    return items;
  }
  // A few requests at a time: GitHub refuses bursts.
  async function each(list, f) {
    const left = [...list], out = [];
    await Promise.all(Array.from({ length: Math.min(PARALLEL, left.length) }, async () => { while (left.length) { const x = left.shift(); out.push(await f(x)); } }));
    return out;
  }

  async function list() {
    const found = (await get('/app/installations?per_page=100', { jwt: true })).find((i) => i.account?.login?.toLowerCase() === config.org.toLowerCase() && !i.suspended_at);
    if (!found) { install = null; return; }
    install = { id: found.id, partial: found.repository_selection !== 'all' };
    const seen = new Set(), archived = new Set();
    for (const r of await pages('/installation/repositories', 'repositories')) {
      if (r.archived) { archived.add(r.id); continue; }
      seen.add(r.id);
      const kept = repos.get(r.id) ?? { runs: [], live: new Map(), pulls: [], checks: new Map(), mains: null, merged: [], version: versions[r.id] ?? null, tried: new Set(), register: null, misses: 0, pullsAt: 0, slowAt: 0, registerAt: 0 };
      repos.set(r.id, Object.assign(kept, { id: r.id, name: r.name, full: r.full_name, private: r.private, branch: r.default_branch, url: r.html_url, gone: null }));
    }
    // A repository that leaves the list (deleted, moved, or taken away from the App) is said for a day, never just absent.
    for (const [id, r] of repos) if (!seen.has(id)) { r.gone ??= now(); if (archived.has(id) || now() - r.gone > 24 * 60 * MINUTE) repos.delete(id); }
    listAt = now();
  }

  async function runsOf(r) {
    const { workflow_runs: latest } = await get(`/repos/${r.full}/actions/runs?per_page=${RUNS}`);
    const runs = new Map(latest.map((x) => [x.id, x]));
    // A run still going that newer ones pushed out of the page.
    await each([...r.live.keys()].filter((id) => !runs.has(id)), async (id) => { const x = await get(`/repos/${r.full}/actions/runs/${id}`); if (ALIVE.has(x.status)) runs.set(id, x); });
    r.runs = [...runs.values()];
    const alive = r.runs.filter((x) => ALIVE.has(x.status) && x.event !== 'dynamic'), live = new Map();
    await each(alive, async (x) => { live.set(x.id, { run: x, jobs: await pages(`/repos/${r.full}/actions/runs/${x.id}/jobs?filter=latest`, 'jobs') }); });
    r.live = live;
  }

  async function pullsOf(r) {
    r.pulls = await pages(`/repos/${r.full}/pulls?state=open`);
    const heads = new Set(r.pulls.map((p) => p.head.sha));
    for (const sha of r.checks.keys()) if (!heads.has(sha)) r.checks.delete(sha);
    await each(heads, async (sha) => {
      const mark = r.runs.filter((x) => x.head_sha === sha).map((x) => `${x.id} ${x.run_attempt} ${x.status} ${x.updated_at}`).sort().join();
      const kept = r.checks.get(sha);
      if (kept && kept.mark === mark && now() - kept.at < 5 * MINUTE) return;
      const latest = new Map();          // the last one of each name: a rerun replaces the one before
      for (const c of await pages(`/repos/${r.full}/commits/${sha}/check-runs?filter=latest`, 'check_runs')) {
        const id = `${c.app?.slug} ${c.name}`;
        if (!(latest.get(id)?.id > c.id)) latest.set(id, c);
      }
      const judge = latest.get('github-actions juge');
      let sign = null, refused = false;
      if (judge?.status === 'completed') {
        const notes = judge.output?.annotations_count > 0 ? await get(`/repos/${r.full}/check-runs/${judge.id}/annotations?per_page=50`) : [];
        if (awaitsSignature(notes)) sign = judge.completed_at;
        else refused = FAILED.has(judge.conclusion) && !notes.some((a) => a?.title === 'garde juge' && DRAFT.test(a.message ?? ''));
      }
      r.checks.set(sha, { mark, at: now(), sign, refused, judged: !!judge, list: [...latest.values()].map((c) => ({ name: c.name, conclusion: c.conclusion })) });
    });
    r.pullsAt = now();
  }

  async function slowOf(r) {
    const { workflow_runs: runs } = await get(`/repos/${r.full}/actions/runs?branch=${encodeURIComponent(r.branch)}&status=completed&per_page=${r.mains ? RUNS : 100}`);
    const mains = r.mains ?? new Map(), seen = new Set();
    // The last run of each workflow tells. The clock launches scheduled workflows by dispatch, as a bot: theirs count. A trial
    // that a person starts and that fails says nothing, neither of itself nor of the run before; one that passes clears it.
    for (const x of runs) {
      if (!['push', 'schedule', 'workflow_dispatch'].includes(x.event) || ['cancelled', 'skipped'].includes(x.conclusion) || seen.has(x.workflow_id)) continue;
      if (x.event === 'workflow_dispatch' && FAILED.has(x.conclusion) && !isBot(x.actor)) continue;
      seen.add(x.workflow_id);
      if (!(mains.get(x.workflow_id)?.id > x.id)) mains.set(x.workflow_id, x);
    }
    // A failure that newer runs pushed out of the page is asked for by itself: it may have been run again.
    const page = new Set(runs.map((x) => x.id));
    await each([...mains.values()].filter((x) => FAILED.has(x.conclusion) && !page.has(x.id)), async (x) => {
      if (now() - Date.parse(x.updated_at) >= WEEK) { mains.delete(x.workflow_id); return; }
      try { const y = await get(`/repos/${r.full}/actions/runs/${x.id}`); if (y.status === 'completed') mains.set(x.workflow_id, y); } catch (e) { if (e.status !== 404) throw e; mains.delete(x.workflow_id); }
    });
    r.mains = mains;
    // The version a merged pull request released is the file it added; no access to the code is needed.
    const closed = await get(`/repos/${r.full}/pulls?state=closed&sort=updated&direction=desc&per_page=30`);
    r.merged = closed.filter((x) => x.merged_at);
    for (const p of [...r.merged].sort((a, b) => Date.parse(b.merged_at) - Date.parse(a.merged_at))) {
      if (now() - Date.parse(p.merged_at) > 4 * WEEK) break;
      if (r.version && Date.parse(p.merged_at) <= Date.parse(r.version.at)) break;
      if (r.tried.has(p.number)) continue;
      const file = (await get(`/repos/${r.full}/pulls/${p.number}/files?per_page=100`)).find((f) => f.status !== 'removed' && /^\.changes\/v\d+\.\d+\.\d+\.md$/.test(f.filename));
      r.tried.add(p.number);
      if (file) { r.version = { tag: file.filename.slice(9, -3), at: p.merged_at }; break; }
    }
    r.slowAt = now();
  }

  // The register of a repository, and what it had closed a week ago (its state after the last pull request merged by then).
  async function registerOf(r) {
    const [file, archive] = config.registers, text = await fileOf(r, file);
    if (text === null) r.register = null;
    else {
      // A week ago, the archive may not have existed yet; today, its absence makes the count wrong.
      const read = async (ref) => { const kept = await fileOf(r, archive, ref); return readRegister(ref ? await fileOf(r, file, ref) : text, ref ? kept ?? undefined : kept); };
      const register = await read(), day = Math.floor(now() / (24 * 60 * MINUTE));
      if (r.register?.day === day) register.before = r.register.before;
      else {
        const old = [];
        for (let page = 1; page <= 3 && !old.length; page++) {
          const l = await get(`/repos/${r.full}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
          old.push(...l.filter((p) => p.merged_at && p.base.ref === r.branch && now() - Date.parse(p.merged_at) >= WEEK));
          if (l.length < 100) break;
        }
        const last = old.sort((a, b) => Date.parse(b.merged_at) - Date.parse(a.merged_at))[0];
        const then = last && await read(last.merge_commit_sha);
        register.before = then && !then.unread ? then.done : null;
      }
      r.register = { ...register, day };
    }
    r.registerAt = now();
  }

  // The report is the open issue that carries its title; found by itself once an hour, then read every minute.
  async function findReport() {
    const issues = (r) => get(`/repos/${r.full}/issues?state=open&per_page=50`);
    const pick = (l) => l.find((i) => !i.pull_request && i.title === config.reportTitle);
    if (reportRepo && !repos.has(reportRepo.id)) { reportRepo = null; report = null; due = []; spending = null; plan = null; alerts = []; lostReport = true; }
    if (!reportRepo && now() - reportsAt < (lostReport ? 5 : 60) * MINUTE) return;
    let missed = false;
    for (const r of reportRepo ? [reportRepo, ...repos.values()] : repos.values()) {
      let l;
      try { l = await issues(r); } catch (e) { if (isGlobal(e)) throw e; if (![403, 404, 410].includes(e.status)) { if (r === reportRepo) return; missed = true; } continue; } // away for a moment: what was read stays
      const found = pick(l);
      if (found) {
        reportRepo = r; report = readReport(found); lostReport = !report; spending = readSpending(found); plan = readPlan(l, now());
        due = readDue(found, config.dueFile ? await fileOf(r, config.dueFile) : null);
        alerts = l.filter((i) => !i.pull_request && /^Urgent\b/.test(i.title)).flatMap(readAlert);
        return;
      }
    }
    lostReport ||= !!reportRepo;           // it was there: closed or renamed, which is said, and looked for again soon
    reportRepo = null; report = null; due = []; spending = null; plan = null; alerts = [];
    reportsAt = missed ? now() - 59 * MINUTE : now(); // a repository that did not answer may hold it: again in a minute
  }

  async function readClock() {
    clockAt = now();
    if (!config.clockUrl) return;
    try {
      const signal = () => AbortSignal.timeout(4000);
      const ok = (await doFetch(`${config.clockUrl}/healthz`, { signal: signal() })).status === 200;
      const s = await doFetch(`${config.clockUrl}/status.json`, { signal: signal() });
      clock = { ok, misses: 0, ...(s.status === 200 ? { ready: true, ...(await s.json()) } : { ready: false }) };
    } catch { clock = { ...clock, misses: (clock?.misses ?? 0) + 1 }; if (clock.misses >= 3) clock.ok = false; }
  }

  // Why there is no news, for the board: GitHub's limit (and until when), the key refused, or GitHub away.
  const why = (e) => (e?.until || until > now() ? { text: 'limite de GitHub atteinte', until: new Date(e?.until ?? until).toISOString() } : e?.status === 401 ? { text: 'GitHub refuse la clé du panneau' } : { text: 'GitHub ne répond pas' });
  async function round() {
    calls = 0;
    if (until > now()) return { wait: until - now(), ok: false, trouble: why() };
    const before = quota;
    try {
      if (!install || now() - listAt > 5 * MINUTE) try { await list(); } catch (e) { if (!install || isGlobal(e)) throw e; log.warn(e.message); }
      if (!install) return { wait: 15_000, ok: false, missing: true, trouble: { text: 'l’appli du panneau n’est plus installée' } };
      await tokens.get(install.id);      // once, before the requests that go together ask for it
      const old = (t, every) => now() - t >= every - 500;
      // An answer that concerns GitHub as a whole ends the round; so does a trouble that most repositories have.
      let failure = null;
      const here = [...repos.values()].filter((r) => !r.gone), away = [];
      await each(here, async (r) => {
        try {
          await runsOf(r);
          if (old(r.pullsAt, 15_000) || r.runs.some((x) => r.checks.has(x.head_sha) && now() - Date.parse(x.updated_at) < 30_000)) await pullsOf(r);
          if (old(r.slowAt, MINUTE)) await slowOf(r);
          if (config.registers.length && old(r.registerAt, 5 * MINUTE)) await registerOf(r);
          r.misses = 0; r.read = true; r.refused = false;
        } catch (e) {
          if (isGlobal(e)) { failure ??= e; return; }
          r.refused = e.status < 500;
          if (!r.refused) away.push(e);
          r.misses++;
          if (r.misses === 3) log.warn(`${r.full}: ${e.message}`);
        }
      });
      if (failure ?? (away.length > here.length / 2)) throw failure ?? away[0];
      if (old(runnersAt, 10_000)) {
        try { runners = (await pages(`/orgs/${config.org}/actions/runners`, 'runners')).filter((x) => x.status === 'online').map((x) => x.name); refused = false; unheard = 0; }
        catch (e) {
          if (isGlobal(e)) throw e;
          if (![403, 404].includes(e.status) && ++unheard < 3) log.warn(e.message);
          else { if (!refused) log.warn(e.message); refused = true; runners = []; }
        }
        runnersAt = now();
      }
      if (old(clockAt, 30_000)) await readClock();
      if (old(reportsAt, MINUTE)) { const t = now(); await findReport(); if (reportRepo) reportsAt = t; }
    } catch (e) {
      if (e.until) until = e.until;
      if (e.status === 401 && install) { tokens.forget(install.id); install = null; }
      log.warn(`round: ${e.message}`);
      return { wait: 10_000, ok: false, trouble: why(e) };
    }
    machines.see([...runners, ...[...repos.values()].flatMap((r) => [...r.live.values()].flatMap((l) => l.jobs.filter((j) => j.status === 'in_progress').map((j) => j.runner_name)))], { whole: !refused });
    const spent = quota.reset === before.reset && before.remaining !== null ? Math.max(0, before.remaining - quota.remaining) : 0;
    return { ok: true, wait: pace({ calls, spent, remaining: quota.remaining, resetIn: Math.max(0, quota.reset - now()) }) };
  }

  function state() {
    const all = [...repos.values()].sort((a, b) => a.name.replace(/^\./, '').localeCompare(b.name.replace(/^\./, ''), 'en', { sensitivity: 'base' }));
    const jobs = [], signatures = [], broken = [];
    const out = all.map((r) => {
      const unread = r.gone ? 'disparu de la liste de l’organisation' : r.read && r.misses < 3 ? null : r.refused ? 'GitHub en refuse la lecture' : r.misses ? 'GitHub ne répond pas' : 'pas encore lu';
      for (const { run, jobs: list } of unread ? [] : r.live.values()) {  // its jobs may be long finished
        const pr = r.pulls.find((p) => p.head.sha === run.head_sha) ?? r.pulls.find((p) => p.number === run.pull_requests?.[0]?.number);
        for (const j of list) {
          if (j.status === 'completed') continue;
          const run_ = j.status === 'in_progress' && !!j.runner_name, m = machineOf(j.runner_name), labels = j.labels ?? [];
          jobs.push({
            id: j.id, repo: r.name, wf: run.name, name: j.name, title: pr?.title ?? run.display_title, branch: run.head_branch, pr: pr?.number ?? null,
            state: run_ ? 'run' : 'queue', created: j.created_at, started: run_ ? j.started_at : null,
            where: run_ ? m.where : labels.includes('docker-vm') ? 'builder' : labels.includes('self-hosted') ? 'runner' : 'github', slot: run_ ? m.slot : null,
            steps: (j.steps ?? []).map((s) => ({ name: s.name, start: s.started_at, end: s.completed_at })), url: j.html_url,
          });
        }
      }
      const prs = r.pulls.map((p) => {
        const c = r.checks.get(p.head.sha), ask = askOf(p.body);
        if (c?.sign) signatures.push({ repo: r.name, n: p.number, sha: p.head.sha, title: p.title, at: c.sign, why: ask ?? riskOf(p.body), says: ask ?? frenchOf(p.body), link: config.signPage ? `${config.signPage}/#v=1&repo=${encodeURIComponent(r.full)}&rid=${r.id}&pr=${p.number}&sha=${p.head.sha}` : p.html_url, act: config.signPage ? 'sign' : 'read' });
        else if (ask && c && !c.judged) signatures.push({ repo: r.name, n: p.number, sha: p.head.sha, title: p.title, at: p.updated_at, why: ask, says: ask, link: p.html_url, act: 'read' });
        return { n: p.number, title: p.title, thread: madeIn(p.body)?.thread ?? null, draft: p.draft, bot: botName(p.user), failed: !!c && !c.sign && (c.refused || hasFailed(c.list, p.draft)) };
      });
      for (const x of r.mains?.values() ?? []) if (FAILED.has(x.conclusion) && now() - Date.parse(x.updated_at) < WEEK) broken.push({ key: `main:${r.name}:${x.workflow_id}`, what: `${r.name} : échec sur la branche principale`, detail: x.name, at: x.updated_at, repo: r.name, url: x.html_url });
      return { name: r.name, id: r.id, private: r.private, url: r.url, prs, version: r.version, ...(unread && { unread }) };
    });
    // What could not be read is said: silence would pass for "all is well".
    const blind = out.filter((r) => r.unread);
    if (blind.length) broken.push({ key: 'unread', what: blind.length === 1 ? `${blind[0].name} : dépôt non lu` : `${blind.length} dépôts non lus`, detail: blind.length === 1 ? blind[0].unread : blind.map((r) => r.name).join(', '), stop: blind.length === out.length, todo: 'Sur GitHub, vérifier que l’appli du panneau a accès à tous les dépôts.', ...(blind.length === 1 && { repo: blind[0].name }) });
    if (install?.partial) broken.push({ what: 'Dépôts manquants', detail: 'l’appli du panneau ne voit qu’une partie de l’organisation', todo: 'Sur GitHub, donner à l’appli l’accès à tous les dépôts.' });
    if (refused) broken.push({ what: `Machines du ${config.server} illisibles`, detail: 'GitHub ne donne pas la liste des runners à l’appli du panneau', todo: 'Sur GitHub, vérifier les droits de l’appli.' });
    if (report && now() - Date.parse(report.at) > STALE) broken.push({ what: 'Contrôle à l’arrêt', detail: 'aucun passage depuis plus de 7 h', todo: 'Regarder le dernier passage du contrôle sur GitHub.', url: report.url });
    if (lostReport) broken.push({ what: 'Contrôle introuvable', detail: `le ticket « ${config.reportTitle} » est fermé, ou a changé de forme`, todo: 'Regarder le dernier passage du contrôle sur GitHub.' });
    // A limit reached this month, by a reading that is not old: GitHub refuses what is paid; the judge gives no opinion, and changes pass with a warning.
    const month = new Date(now()).toISOString().slice(0, 7), { github, judge, threads } = spending ?? {}, fresh = (x) => x?.month === month && now() - Date.parse(x.at) <= STALE;
    if (fresh(github) && github.used > 0 && github.used >= github.limit) broken.push({ key: 'spent:github', what: 'GitHub : limite de dépense atteinte', detail: /^actions/i.test(github.product) ? 'GitHub refuse les travaux payants' : `budget « ${github.product ?? 'inconnu'} » : GitHub refuse la suite`, stop: /^actions/i.test(github.product), todo: 'Relever le budget sur GitHub, ou attendre le mois prochain.', url: `https://github.com/organizations/${config.org}/settings/billing/budgets` });
    if (fresh(judge) && judge.full) broken.push({ key: 'spent:judge', what: 'Juge de la garde : limite atteinte', detail: 'les PR passent sans son avis, avec un avertissement', todo: 'Relever la limite dans la Console Claude, ou attendre le mois prochain.', url: 'https://platform.claude.com/cost' });
    if (fresh(threads) && threads.full) broken.push({ key: 'spent:threads', what: 'Crédit API des fils : limite atteinte', detail: 'les gros travaux confiés à l’API sont refusés', todo: 'Relever la limite dans la Console Claude, ou attendre le mois prochain.', url: 'https://platform.claude.com/cost' });
    // The share of a week only grows until its reset: a reading at the limit holds until then, however old; without a reset, three hours (panel.js: ASLEEP).
    if (plan?.used >= 100 && now() < (plan.resets ? Date.parse(plan.resets) : Date.parse(plan.at) + 180 * MINUTE)) broken.push({ key: 'spent:plan', what: 'Forfait Claude : limite de la semaine atteinte', detail: 'les sessions de Claude attendent la remise à zéro', todo: 'Attendre la remise à zéro, ou ajouter des crédits sur claude.ai.', url: 'https://claude.ai/settings/usage' });
    // An urgent gap is a line of the report, which the board shows by itself, and a line of an issue: said once.
    for (const { repo, text, kind, url } of alerts) if (!report?.list.some((g) => g.urgent && g.repo === repo && g.text === text)) broken.push({ what: urgentOf(repo, text), detail: kind === text ? 'alerte urgente du contrôle' : kind, alert: true, todo: 'Ouvrir le ticket : il dit quoi vérifier.', url, ...(repo && repo !== 'organisation' && { repo }) });
    signatures.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    jobs.sort((a, b) => Date.parse(a.started ?? a.created) - Date.parse(b.started ?? b.created) || a.id - b.id);
    return { org: config.org, server: config.server, repos: out, machines: { ...machines.state(), ...(refused && { unread: true }) }, jobs, signatures, broken, services: services(), gaps: report, due, spending, plan, topics: topics(all), projects: projects(all) };
  }
  // What the sessions are on: the threads named by the pull requests open or merged in the last 24 hours, newest first.
  function topics(all) {
    const by = new Map();
    for (const r of all) for (const p of [...r.pulls, ...r.merged]) {
      const url = madeIn(p.body)?.thread, open = !p.merged_at, at = p.merged_at ?? p.updated_at;
      if (!url || now() - Date.parse(at) > 24 * 60 * MINUTE) continue;
      const t = by.get(url) ?? by.set(url, { url, prs: [] }).get(url);
      if (!t.prs.some((x) => x.repo === r.name && x.n === p.number)) t.prs.push({ repo: r.name, n: p.number, title: p.title, open, at });
    }
    for (const t of by.values()) { t.prs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)); t.at = t.prs[0].at; }
    return [...by.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }
  // Where each project stands, from its register. A register kept beside a public product (`<product>-dev`) goes by the product's name.
  function projects(all) {
    const names = new Set(all.map((r) => r.name));
    return all.filter((r) => r.register).map((r) => {
      const { day, before, ...x } = r.register, base = r.name.replace(/-dev$/, ''), count = new Map();
      for (const p of [...r.pulls, ...r.merged]) { const u = madeIn(p.body)?.project; if (u) count.set(u, (count.get(u) ?? 0) + 1); }
      return { ...x, repo: r.name, name: names.has(base) ? base : names.has(`.${base}`) ? `.${base}` : r.name, url: `${r.url}/blob/${r.branch}/${config.registers[0]}`, claude: [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null, week: before === null || x.unread ? null : Math.max(0, x.done - before) };
    }).sort((a, b) => b.todo - a.todo || a.name.localeCompare(b.name));
  }
  function services() {
    if (!config.clockUrl || !clock) return [];
    return [{ name: 'Horloge', role: 'Lance à l’heure les tâches planifiées des dépôts.', ko: clock.ok === false, todo: 'Dans Dockhand, regarder la pile de l’horloge.', text: clock.ok === false ? 'ne répond plus' : clock.ok === undefined ? 'pas encore lue' : clock.ready === false ? 'pas encore réglée' : clock.problems ? `${clock.problems} en retard` : 'à l’heure' }];
  }
  return { round, state, keep: () => Object.fromEntries([...repos.values()].filter((r) => r.version).map((r) => [r.id, r.version])), stats: () => ({ calls, ...quota }) };
}
