// What GitHub says about the installation's repositories: the list (a new repository enters by itself), and, for each one, the
// branches and tags and the counts that the copy is checked against.
import { HttpError } from '../clock/github.mjs';

// Every repository the installation sees, all pages (the installation token is renewed by `tokens` when it is old).
export async function listRepositories({ client, tokens, org }) {
  const jwt = tokens.jwt();
  const installations = await client.paginate('/app/installations', { jwt });
  const mine = installations.find((i) => i.account?.login?.toLowerCase() === org.toLowerCase() && !i.suspended_at);
  if (!mine) throw new Error(`the GitHub App is not installed on the organization (or is suspended)`);
  const token = await tokens.get(mine.id);
  const repos = await client.paginate('/installation/repositories', { token }, 'repositories');
  return { installationId: mine.id, repos };
}

// `kind`: 'heads' or 'tags'. Without trailing slash: `matching-refs/heads/` is refused (400). An empty repository has none.
export async function apiRefs({ client, token, fullName, kind }) {
  try {
    const refs = await client.paginate(`/repos/${fullName}/git/matching-refs/${kind}`, { token });
    return new Map(refs.map((r) => [r.ref, r.object.sha]));
  } catch (e) {
    if (e instanceof HttpError && (e.status === 404 || e.status === 409)) return new Map(); // no commit yet
    throw e;
  }
}

// Number of items of a list: the last page number with one item per page (Link header), else the items of the only page.
export async function countOf({ client, token, path }) {
  const { data, headers } = await client.request('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=1`, { token });
  const last = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(headers.get('link') ?? '');
  return last ? Number(last[1]) : data.length;
}

// Issues without pull requests (the issues list holds both), pull requests, releases.
export async function apiCounts({ client, token, fullName }) {
  const count = (path) => countOf({ client, token, path: `/repos/${fullName}/${path}` });
  const [all, pulls, releases] = await Promise.all([count('issues?state=all'), count('pulls?state=all'), count('releases')]);
  return { issues: all - pulls, pulls, releases };
}
