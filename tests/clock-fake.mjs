// A fake GitHub and a fake Healthchecks behind a `fetch` function, for the clock's tests: no network. Not a test file.
import { generateKeyPairSync } from 'node:crypto';

export const KEYS = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

// world: { now: () => ms, installations: [{id, account: {login}, suspended_at}], repos: { id: [{full_name, default_branch, archived,
//   workflows: [{id, path, state, created_at, updated_at, file, runs: [{id, event, status, created_at}]}]}] },
//   fail: (method, path) => Response | undefined }
export function fakeFetch(world) {
  const calls = [];
  let nextRun = 9000;
  const repoOf = (name) => Object.values(world.repos).flat().find((r) => r.full_name === name);
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname;
    const method = init.method ?? 'GET';
    const auth = init.headers?.authorization ?? '';
    calls.push({ method, path, query: u.search, auth, body: init.body });
    if (u.host === 'hc-ping.com') return new Response('OK', { status: 200 });
    const forced = world.fail?.(method, path, u);
    if (forced) return forced;
    if (path === '/app' && method === 'GET') return json(200, { slug: 'org-clock', id: 42 });
    if (path === '/app/installations') return json(200, world.installations);
    let m = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (m) return json(201, { token: `ghs_FAKE${m[1]}x${calls.length}aaaaaaaaaaaaaaaa`, expires_at: new Date(world.now() + 3_600_000).toISOString() });
    // Installation endpoints need an installation token (not the App's JWT).
    if (!auth.startsWith('Bearer ghs_FAKE')) return json(401, { message: 'Bad credentials' });
    const installation = Number(auth.match(/ghs_FAKE(\d+)x/)[1]);
    if (path === '/installation/repositories') return json(200, { total_count: 0, repositories: world.repos[installation] ?? [] });
    m = path.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/workflows$/);
    if (m) return json(200, { workflows: repoOf(m[1]).workflows.map(({ id, path: p, state, created_at, updated_at }) => ({ id, path: p, state, created_at, updated_at })) });
    m = path.match(/^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/);
    if (m) {
      const w = repoOf(m[1]).workflows.find((x) => x.path === decodeURIComponent(m[2]));
      return w && w.file != null ? new Response(w.file, { status: 200 }) : json(404, { message: 'Not Found' });
    }
    m = path.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/workflows\/(\d+)\/runs$/);
    if (m) return json(200, { workflow_runs: repoOf(m[1]).workflows.find((x) => x.id === Number(m[2])).runs.filter((r) => ['event', 'branch'].every((k) => !u.searchParams.has(k) || u.searchParams.get(k) === (k === 'event' ? r.event : r.head_branch ?? 'main'))).sort((a, b) => b.created_at.localeCompare(a.created_at)) });
    m = path.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/workflows\/(\d+)\/dispatches$/);
    if (m && method === 'POST') {
      const w = repoOf(m[1]).workflows.find((x) => x.id === Number(m[2]));
      w.runs.push({ id: nextRun++, event: 'workflow_dispatch', status: 'queued', created_at: new Date(world.now()).toISOString(), ref: JSON.parse(init.body).ref });
      return new Response(null, { status: 204 });
    }
    m = path.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/cancel$/);
    if (m && method === 'POST') {
      const run = repoOf(m[1]).workflows.flatMap((w) => w.runs).find((r) => r.id === Number(m[2]));
      if (run.status === 'completed') return json(409, { message: 'Cannot cancel a workflow run that is completed.' });
      run.status = 'completed';
      run.conclusion = 'cancelled';
      return json(202, {});
    }
    return json(404, { message: `unrouted ${method} ${path}` });
  };
  return { fetch, calls };
}

export const DAILY = 'name: nightly\non:\n  schedule:\n    - cron: "23 5 * * *"\n  workflow_dispatch:\njobs: {}\n';
export const wf = (id, extra = {}) => ({
  id, path: `.github/workflows/w${id}.yml`, state: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  file: DAILY, runs: [], ...extra,
});
export const repo = (full_name, workflows, extra = {}) => ({ full_name, default_branch: 'main', archived: false, workflows, ...extra });
