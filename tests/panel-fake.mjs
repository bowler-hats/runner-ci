// A fake GitHub behind a `fetch` function, for the panel's tests: no network, invented names. Not a test file.
export { KEYS } from './clock-fake.mjs';

const json = (status, body, headers = {}) => new Response(status === 304 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
export const THREAD = 'https://claude.ai/code/project/chan_01Abc?thread=cmsg_01Def';

export const REGISTER = `# Register
## Items
| ID | Line | P | Qui | Lot | Statut |
|---|---|---|---|---|---|
| AB-1 | **First** thing to do : with a long tail that is cut | P1 | C | L1 | en cours |
| AB-2 | Choose a colour | P2 | R | — | à choisir |
| AB-3 | One day | V | C | — | veille |
| AB-4 | Closed but kept | P2 | C | L1 | fait v1.0.0 |
## Batches
| Lot | Items | Statut |
|---|---|---|
| L1 | AB-1, AB-4 | en cours (01/01 10:00) |
| L2 | AB-2 | fait v1.0.0 |
`;
export const ARCHIVE = '| ID | Ligne | P | Qui | Coût | Lot | Statut |\n|---|---|---|---|---|---|---|\n| AB-5 | Old | P1 | C | — | L0 | fait #3 |\n| AB-4 | Twice | P1 | C | — | L0 | fait #3 |\n';
export const REPORT = `Passage du 2026-01-05 09:00 UTC : 2 écart(s) (dont 1 urgent(s)).

| Gravité | Cas | Dépôt | Détail | Lien |
|---|---|---|---|---|
| urgent | R1 | (org) | setting \`x\` off \\| on | [lien](https://github.com/acme) |
| écart | R2 | widget | label missing |  |

<!-- etat: {"sites":{"rdap":{"example.org":{"e":1800000000000}}},"perissables":{"TOKEN_A":{"e":1770000000000}}} -->`;
export const WANTED = JSON.stringify({ perissables: { domaines: { 'example.org': { page: 'https://registrar.example/', geste: 'Renew it.' } }, acces: { TOKEN_A: { page: 'javascript:alert(1)' }, TOKEN_B: { date: '2027-01-01', geste: 'Make a new one.' }, TOKEN_C: {} } } });

const T = '2026-01-05T09:59:00Z';
const pull = (number, extra = {}) => ({ number, title: `Change ${number}`, body: '', draft: false, user: { login: 'someone', type: 'User' }, head: { sha: String(number).repeat(40).slice(0, 40) }, base: { ref: 'main' }, updated_at: T, merged_at: null, html_url: `https://github.com/acme/widget/pull/${number}`, ...extra });
const run = (id, extra = {}) => ({ id, name: 'check', event: 'pull_request', status: 'in_progress', conclusion: null, run_attempt: 1, workflow_id: 7, head_sha: 'f'.repeat(40), head_branch: 'work', display_title: 'A run', updated_at: T, html_url: `https://github.com/acme/widget/actions/runs/${id}`, pull_requests: [], ...extra });
const check = (id, name, conclusion, extra = {}) => ({ id, name, status: 'completed', conclusion, completed_at: T, app: { slug: 'github-actions' }, output: { annotations_count: 0 }, ...extra });

export function world() {
  return {
    now: Date.parse('2026-01-05T10:00:00Z'),
    calls: [],
    limits: { remaining: 4900 },
    files: { 'widget/dev/AVANCEMENT.md': REGISTER, 'widget/dev/AVANCEMENT-clos.md': ARCHIVE, 'tower/etat-voulu.json': WANTED },
    repos: ['widget', 'tower'].map((name, i) => ({ id: 11 + i, name, full_name: `acme/${name}`, private: i === 1, archived: false, default_branch: 'main', html_url: `https://github.com/acme/${name}` })),
    runners: [{ name: 'docker-home-aaaaaaaaaaaa-x1', status: 'online' }, { name: 'docker-home-bbbbbbbbbbbb-x2', status: 'online' }, { name: 'builder-home-cccccccccccc-x3', status: 'online' }, { name: 'docker-home-dddddddddddd-x4', status: 'offline' }],
    pulls: {
      widget: [pull(1, { body: `Made in ${THREAD}\n\nÀ valider par Alice : adds a secret` }), pull(2, { draft: true }), pull(3, { user: { login: 'renovate[bot]', type: 'Bot' } })],
      tower: [],
    },
    closed: {
      widget: [pull(9, { body: THREAD, merged_at: '2026-01-05T08:00:00Z', merge_commit_sha: '9'.repeat(40) }), pull(8, { merged_at: '2025-12-20T08:00:00Z', merge_commit_sha: '8'.repeat(40) })],
      tower: [],
    },
    files_of: { 9: [{ status: 'added', filename: '.changes/v1.2.3.md' }] },
    checks: {
      1: [check(100, 'juge', 'failure', { output: { annotations_count: 1 } }), check(99, 'juge', 'success')],
      2: [check(101, 'version / verify', 'failure'), check(102, 'check', 'failure')],
      3: [check(103, 'tests', 'failure')],
    },
    annotations: { 100: [{ title: 'garde juge', message: "This change needs the owner's approval of its head commit" }] },
    runs: { widget: [run(501, { head_sha: '1'.repeat(40) }), run(502, { event: 'dynamic' })], tower: [] },
    main: { widget: [run(400, { event: 'push', status: 'completed', conclusion: 'failure', name: 'nightly' }), run(399, { event: 'push', status: 'completed', conclusion: 'success' })], tower: [] },
    jobs: { 501: [
      { id: 1, name: 'image / build', status: 'in_progress', runner_name: 'builder-home-cccccccccccc-x3', labels: ['self-hosted', 'docker-vm'], created_at: T, started_at: T, html_url: 'https://github.com/acme/widget/actions/runs/501/job/1', steps: [{ name: 'Set up job', started_at: T, completed_at: T }, { name: 'Build every platform', started_at: T, completed_at: null }] },
      { id: 2, name: 'tests', status: 'queued', runner_name: null, labels: ['self-hosted'], created_at: T, started_at: T, html_url: 'https://github.com/acme/widget/actions/runs/501/job/2', steps: [] },
      { id: 3, name: 'done', status: 'completed', runner_name: 'x', labels: [], created_at: T, started_at: T, steps: [] },
    ] },
    issues: { widget: [], tower: [{ title: 'Écarts', body: REPORT, html_url: 'https://github.com/acme/tower/issues/1', updated_at: T }, { title: 'Urgent : a kind of trouble', body: '| urgent | LIST | (org) | repository `gone` is missing : deleted or moved | [x](https://github.com/acme) |', html_url: 'https://github.com/acme/tower/issues/2' }] },
    clock: { problems: 0 },
    fail: () => undefined,
  };
}

export function fakeFetch(w) {
  return async (url, init = {}) => {
    const u = new URL(url), path = u.pathname, method = init.method ?? 'GET', auth = init.headers?.authorization ?? '';
    w.calls.push({ method, path, query: u.search, auth });
    if (u.host === 'clock:8787') return w.clock ? (path === '/healthz' ? new Response('ok') : json(200, w.clock)) : Promise.reject(new TypeError('fetch failed'));
    const forced = await w.fail(path, u);
    if (forced) return forced;
    if (path === '/app/installations') return json(200, w.missing ? [] : [{ id: 5, account: { login: 'Acme' }, repository_selection: w.partial ? 'selected' : 'all', suspended_at: null }]);
    if (/access_tokens$/.test(path)) return json(201, { token: `ghs_FAKE${'a'.repeat(20)}`, expires_at: new Date(w.now + 3_600_000).toISOString() });
    if (/^\/app-manifests\//.test(path)) return json(201, w.conversion);
    if (!auth.startsWith('Bearer ghs_FAKE')) return json(401, { message: 'Bad credentials' });
    const ok = (body) => {
      const text = typeof body === 'string' ? body : JSON.stringify(body), etag = `"${Buffer.from(text).toString('base64').length}-${text.length}-${text.slice(-20).replace(/[^\w]/g, '')}"`;
      const headers = { etag, 'x-ratelimit-resource': 'core', 'x-ratelimit-reset': String(Math.floor(w.now / 1000) + 1800) };
      if (init.headers['if-none-match'] === etag) return json(304, null, { ...headers, 'x-ratelimit-remaining': String(w.limits.remaining) });
      return new Response(text, { status: 200, headers: { ...headers, 'x-ratelimit-remaining': String(--w.limits.remaining) } });
    };
    if (path === '/installation/repositories') return ok({ repositories: w.repos });
    if (path === '/orgs/acme/actions/runners') return ok({ runners: w.runners });
    const m = /^\/repos\/acme\/([^/]+)\/(.+)$/.exec(path);
    if (!m) return json(404, { message: `unrouted ${path}` });
    const [, name, rest] = m;
    let x;
    if (rest === 'actions/runs') return ok({ workflow_runs: u.searchParams.has('branch') ? w.main[name] : w.runs[name] });
    if ((x = /^actions\/runs\/(\d+)\/jobs$/.exec(rest))) return ok({ jobs: w.jobs[x[1]] });
    if (rest === 'pulls') return ok(u.searchParams.get('state') === 'open' ? w.pulls[name] : w.closed[name]);
    if ((x = /^pulls\/(\d+)\/files$/.exec(rest))) return ok(w.files_of[x[1]] ?? []);
    if ((x = /^commits\/(\d)\d+\/check-runs$/.exec(rest))) return ok({ check_runs: w.checks[x[1]] ?? [] });
    if ((x = /^check-runs\/(\d+)\/annotations$/.exec(rest))) return ok(w.annotations[x[1]] ?? []);
    if (rest === 'issues') return ok(w.issues[name]);
    if (rest.startsWith('contents/')) { const f = w.files[`${name}/${rest.slice(9)}`]; return f === undefined ? json(404, { message: 'Not Found' }) : u.searchParams.has('ref') && w.before ? ok(w.before[rest.slice(9)] ?? '') : ok(f); }
    return json(404, { message: `unrouted ${path}` });
  };
}
