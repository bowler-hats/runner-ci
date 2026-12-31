// What GitHub says about the installation's repositories: the list (a new repository enters by itself), and, for each one, the
// branches and tags and the items (issues, pull requests, releases and their files) that the copy is checked against.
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

// What GitHub holds of a repository's issues, pull requests and releases, as the copy names them: issue and pull request numbers,
// release tags with "/" written "__" (github-backup's file names), and each release asset with its size. A list GitHub turns off
// for the repository (issues or pull requests disabled: the listing's flag, or HTTP 410) has nothing, and github-backup skips it too:
// it is named in `off`, so that its items are not taken for deleted.
export async function apiItems({ client, token, repo }) {
  const off = [];
  const list = async (enabled, path) => {
    const none = () => { off.push(path.split('?')[0]); return []; };
    if (enabled === false) return none();
    try {
      return await client.paginate(`/repos/${repo.full_name}/${path}`, { token });
    } catch (e) {
      if (e instanceof HttpError && e.status === 410) return none();
      throw e;
    }
  };
  const [issues, pulls, releases] = await Promise.all([
    list(repo.has_issues, 'issues?state=all'), // holds the pull requests too: kept apart below
    list(repo.has_pull_requests, 'pulls?state=all'),
    list(true, 'releases'),
  ]);
  const tagFile = (r) => String(r.tag_name).replaceAll('/', '__');
  return {
    issues: new Set(issues.filter((i) => !i.pull_request).map((i) => String(i.number))),
    pulls: new Set(pulls.map((p) => String(p.number))),
    releases: new Set(releases.map(tagFile)),
    assets: releases.flatMap((r) => (r.assets ?? []).map((a) => ({ release: tagFile(r), name: String(a.name), size: a.size }))),
    off,
  };
}
