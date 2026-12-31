// The organization's report: an issue rewritten every three hours. Its table gives the gaps, its last comment (JSON) the
// expiry dates read at their source; the file it is made from gives, for each, the page and the gesture that renews it.
const ROW = /^\| (écart|urgent) \| \w+ \| (\S+) \| (.*?) \| (?:\[[^\]]*\]\((https:\/\/[^\s)]+)\))?\s*\|$/gm;

const rowsOf = (body) => [...body.matchAll(ROW)].map(([, grade, repo, text, url]) => ({ urgent: grade === 'urgent', repo: repo === '(org)' ? 'organisation' : repo, text: text.replace(/\\\|/g, '|').replace(/`/g, ''), url: url ?? null }));

export function readReport(issue) {
  const body = issue?.body ?? '', total = /(\d+) écart\(s\) \(dont (\d+) urgent\(s\)\)/.exec(body);
  if (!total) return null;
  const at = /Passage du (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/.exec(body);
  return { at: at ? `${at[1]}T${at[2]}:00Z` : issue.updated_at, url: issue.html_url, total: Number(total[1]), list: rowsOf(body) };
}

// An urgent issue of the same check: its title names a kind of trouble, each row of its table one case of it.
export function readAlert(issue) {
  const kind = issue.title.replace(/^Urgent\s*:\s*/, ''), rows = rowsOf(issue.body ?? '');
  return (rows.length ? rows : [{ repo: null, text: kind }]).map(({ repo, text }) => ({ repo, text, kind, url: issue.html_url }));
}

const PRODUCTS = new Map([['actions', 'Actions'], ['packages', 'paquets'], ['git_lfs', 'gros fichiers'], ['codespaces', 'Codespaces'], ['copilot', 'Copilot']]);
// What the month has cost, kept in the same comment: numbers and dates only, each reading with its own date. A part that is
// missing or has another shape is null: never shown as zero. null as a whole when the report keeps nothing of it.
export function readSpending(issue) {
  let kept;
  try { kept = JSON.parse(/<!-- etat: (\{.*\}) -->/s.exec(issue?.body ?? '')?.[1] ?? '{}').depenses; } catch { return null; }
  if (!kept || typeof kept !== 'object') return null;
  const sum = (v) => Number.isFinite(v) && v >= 0;
  const part = (x) => (sum(x?.t) && iso(x.t) && /^\d{4}-\d\d$/.test(x.m) && sum(x.u) && sum(x.l) ? { at: iso(x.t), month: x.m, used: x.u, limit: x.l } : null);
  const day = (d) => (/^\d{4}-\d\d-\d\d$/.test(d ?? '') ? d : null);
  const github = part(kept.github), judge = part(kept.juge), threads = part(kept.fils), paused = threads ? null : day(kept.fils?.d);
  if (github) Object.assign(github, { product: PRODUCTS.get(kept.github.p) ?? (/^\w{1,40}$/.test(kept.github.p) ? kept.github.p.replaceAll('_', ' ') : null), extra: sum(kept.github.h) ? kept.github.h : 0 });
  if (judge) Object.assign(judge, { since: day(kept.juge.d), partial: kept.juge.i > 0, full: sum(kept.juge.x) });
  if (threads) Object.assign(threads, { partial: kept.fils.i > 0, full: sum(kept.fils.x) });
  return github || judge || threads || paused ? { github, judge, threads, paused } : null;
}

// The use of the Claude plan, which a computer signed in to it writes in an issue of its own beside the report; the panel
// itself has no access to the plan. Numbers and dates only; another shape is null: not connected. When
// the computer's clock runs ahead, the time GitHub gives the issue stands for the reading's.
export function readPlan(issues, now) {
  for (const i of issues) {
    if (i.pull_request || i.title !== 'Forfait Claude') continue;
    let x;
    try { x = JSON.parse(/<!-- forfait: (\{.*\}) -->/.exec(i.body ?? '')?.[1] ?? 'null'); } catch { continue; }
    const share = (v) => Number.isFinite(v) && v >= 0 && v <= 100, end = (r) => (Number.isFinite(r) && r > x.t && r - x.t <= 8 * 864e5 ? iso(r) : null);
    if (!x || !share(x.p) || !Number.isFinite(x.t) || x.t <= 0) continue;
    const at = x.t > now + 6e5 ? Date.parse(i.updated_at) : x.t;
    if (!(at <= now + 6e5)) continue;
    const session = share(x.s?.p) && end(x.s.r) ? { used: x.s.p, resets: end(x.s.r) } : null;
    const models = (Array.isArray(x.m) ? x.m.slice(0, 5) : []).filter((m) => share(m?.p) && typeof m.n === 'string' && /^[\w .-]{1,20}$/.test(m.n)).map((m) => ({ name: m.n, used: m.p, resets: end(m.r) }));
    return { at: iso(at), used: x.p, resets: end(x.r), session, models };
  }
  return null;
}

const iso = (t) => (Number.isFinite(t) && Math.abs(t) <= 864e13 ? new Date(t).toISOString() : null); // beyond, a date throws
// file: the text of the wanted state, or null when the App may not read it (names and dates only, then).
export function readDue(issue, file) {
  let kept = {}, wanted = {};
  try { kept = JSON.parse(/<!-- etat: (\{.*\}) -->/s.exec(issue?.body ?? '')?.[1] ?? '{}'); } catch { /* cut or changed: no date */ }
  try { wanted = JSON.parse(file ?? '{}').perissables ?? {}; } catch { /* idem */ }
  const page = (x) => (/^https:\/\//.test(x?.page ?? '') ? x.page : null);
  const out = [];
  const domains = kept.sites?.rdap ?? {}, tokens = kept.perissables ?? {};
  for (const name of new Set([...Object.keys(domains), ...Object.keys(wanted.domaines ?? {})])) { const w = wanted.domaines?.[name]; out.push({ name, kind: 'domain', at: iso(domains[name]?.e), page: page(w), todo: w?.geste ?? null }); }
  for (const name of new Set([...Object.keys(tokens), ...Object.keys(wanted.acces ?? {})])) { const w = wanted.acces?.[name]; out.push({ name, kind: 'token', at: iso(tokens[name]?.e) ?? iso(Date.parse(w?.date ?? '')), page: page(w), todo: w?.geste ?? null }); }
  return out.sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity) || a.name.localeCompare(b.name));
}
