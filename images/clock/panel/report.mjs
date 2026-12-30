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

// An urgent issue of the same check: its title names a kind of trouble, the first row of its table what is concerned.
export function readAlert(issue) {
  const [row, ...others] = rowsOf(issue.body ?? ''), title = issue.title.replace(/^Urgent\s*:\s*/, ''), what = row ? row.text.split(' : ')[0] : title;
  return { what: what.charAt(0).toUpperCase() + what.slice(1), detail: `alerte urgente du contrôle${others.length ? `, et ${others.length} de plus dans le ticket` : ''}`, why: row?.text ?? null, repo: row && row.repo !== 'organisation' ? row.repo : null, url: issue.html_url };
}

const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null);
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
