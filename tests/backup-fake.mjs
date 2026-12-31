// A fake GitHub, Healthchecks and restic for the backup's tests: no network, no real github-backup. Not a test file.
// Real git is used for the mirrors (tests/backup-*.test.mjs build bare repositories in a temporary folder).
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KEYS } from './clock-fake.mjs';
import { createClient, createTokens } from '../images/clock/github.mjs';
import { createPinger } from '../images/clock/healthchecks.mjs';
import { createBackup } from '../images/backup/pass.mjs';
import { createOffsite } from '../images/backup/offsite.mjs';
import { readConfig } from '../images/backup/settings.mjs';
import { createScrubber, namedPinger } from '../images/backup/scrub.mjs';
import { loadState } from '../images/backup/store.mjs';

export { KEYS };
export const tmp = (p = 'backup-test-') => mkdtempSync(join(tmpdir(), p));
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

// A bare mirror with a branch, an annotated tag and a pull request ref (which the API does not list under heads or tags).
export function makeMirror(dir) {
  const work = tmp('backup-work-');
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'a.txt'), 'a');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'one');
  git(work, 'tag', '-a', 'v1', '-m', 'v1');
  git(work, 'update-ref', 'refs/pull/1/head', 'HEAD');
  git(work, 'clone', '-q', '--mirror', work, dir);
  return Object.fromEntries(git(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').map((l) => l.split(' ')));
}

// The items of a fake repository, numbered as GitHub does (pull requests and issues share one numbering) unless given:
// { issues, pulls, releases: counts } or { issueNumbers, pullNumbers, tags }; assets: [{ release, name, size, written? }].
export const itemsOf = (r) => ({
  pulls: r.pullNumbers ?? Array.from({ length: r.pulls ?? 0 }, (_, i) => i + 1),
  issues: r.issueNumbers ?? Array.from({ length: r.issues ?? 0 }, (_, i) => (r.pulls ?? 0) + i + 1),
  releases: r.tags ?? Array.from({ length: r.releases ?? 0 }, (_, i) => `v${i + 1}`),
});
const page = (u, list) => {
  const per = Number(u.searchParams.get('per_page') ?? 30);
  const n = Number(u.searchParams.get('page') ?? 1);
  return list.slice((n - 1) * per, n * per);
};

export const ORG_RULES = [{ id: 11, name: 'pr-required', target: 'branch', source_type: 'Organization', source: 'org', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [{ type: 'pull_request', parameters: { allowed_merge_methods: ['squash'] } }] }];
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

// world: { repos: [{ name, issues, pulls, releases, refs, has_issues?, assets? }], installed: true, fail?: (path) => Response|undefined,
// hcFail?: (path) => Response|undefined (a Healthchecks answer other than 200) }
// A repository's `settings` (its own fields over a plain answer), `merge` (its merge settings) and
// `rulesets` (ids of world.rulesets; every one of the organization's by default) feed the copy of the configuration.
// The repository list is paged by the page and per_page the caller asks for.
export function fakeFetch(world) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname;
    calls.push({ method: init.method ?? 'GET', host: u.host, path, query: u.search, body: init.body, auth: init.headers?.authorization ?? '' });
    if (u.host === 'hc-ping.com') return world.hcFail?.(path) ?? new Response('OK', { status: 200 });
    const forced = world.fail?.(path);
    if (forced) return forced;
    if (path === '/app/installations') return json(200, world.installed === false ? [] : [{ id: 7, account: { login: world.org ?? 'org' } }]);
    if (path === '/app/installations/7/access_tokens') return json(201, { token: `ghs_FAKE${'a'.repeat(30)}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    if (path === '/installation/repositories') {
      const per = Number(u.searchParams.get('per_page')); const page = Number(u.searchParams.get('page'));
      const list = world.repos.map((r) => ({ name: r.name, full_name: `org/${r.name}`, private: true, created_at: r.created_at ?? '2020-01-01T00:00:00Z', has_issues: r.has_issues ?? true, has_pull_requests: true }));
      return json(200, { total_count: list.length, repositories: list.slice((page - 1) * per, page * per) });
    }
    let m = path.match(/^\/repos\/org\/([^/]+)\/git\/matching-refs\/(heads|tags)$/);
    if (m) {
      const r = world.repos.find((x) => x.name === m[1]);
      return json(200, Object.entries(r.refs ?? {}).filter(([ref]) => ref.startsWith(`refs/${m[2]}/`)).map(([ref, sha]) => ({ ref, object: { sha } })));
    }
    m = path.match(/^\/repos\/org\/([^/]+)\/(issues|pulls|releases)$/);
    if (m) {
      const r = world.repos.find((x) => x.name === m[1]);
      const it = itemsOf(r);
      if (m[2] === 'issues' && r.has_issues === false) return json(410, { message: 'Issues are disabled for this repo' });
      if (m[2] === 'issues') return json(200, page(u, [...it.pulls.map((number) => ({ number, pull_request: {} })), ...it.issues.map((number) => ({ number }))])); // the issues list holds the pull requests too
      if (m[2] === 'pulls') return json(200, page(u, it.pulls.map((number) => ({ number }))));
      return json(200, page(u, it.releases.map((tag_name) => ({ tag_name, assets: (r.assets ?? []).filter((a) => a.release === tag_name).map(({ name, size }) => ({ name, size })) }))));
    }
    m = path.match(/^\/repos\/org\/([^/]+)$/);
    if (m) {
      const r = world.repos.find((x) => x.name === m[1]);
      return json(200, { id: 1, name: r.name, full_name: `org/${r.name}`, visibility: 'private', default_branch: 'main', topics: [], has_issues: r.has_issues ?? true, pushed_at: new Date().toISOString(), stargazers_count: 3, temp_clone_token: 'CLONETOKENCLONETOKEN', ...r.settings });
    }
    m = path.match(/^\/repos\/org\/([^/]+)\/rulesets(?:\/(\d+))?$/);
    if (m) {
      const r = world.repos.find((x) => x.name === m[1]);
      const all = (world.rulesets ?? ORG_RULES).filter((s) => (r.rulesets ? r.rulesets.includes(s.id) : s.source_type === 'Organization'));
      if (!m[2]) return json(200, page(u, all.map(({ id, name, source_type }) => ({ id, name, source_type }))));
      const one = all.find((s) => s.id === Number(m[2]));
      return one ? json(200, { ...one, _links: { self: { href: url } }, node_id: 'N', current_user_can_bypass: 'never' }) : json(404, { message: 'Not Found' });
    }
    if (path === '/graphql') {
      const r = world.repos.find((x) => x.name === JSON.parse(init.body).variables.name);
      return json(200, { data: { repository: { squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, autoMergeAllowed: false, allowUpdateBranch: true, deleteBranchOnMerge: true, squashMergeCommitTitle: 'PR_TITLE', squashMergeCommitMessage: 'BLANK', mergeCommitTitle: 'MERGE_MESSAGE', mergeCommitMessage: 'PR_TITLE', ...r.merge } } });
    }
    return json(404, { message: `unrouted ${path}` });
  };
  return { fetch, calls };
}

// A fake restic: records every command; `repo` says whether the repository exists; `snapshot` is the folder a restore copies.
export function fakeRestic(state) {
  const commands = [];
  const exec = async (cmd, args, opts) => {
    commands.push({ cmd, args, env: opts.env });
    const [sub] = args;
    if (sub === 'cat') return state.repo ? { code: 0, out: '' } : { code: state.catCode ?? 10, out: 'Fatal: repository does not exist' };
    if (sub === 'init') { state.repo = true; return { code: 0, out: '' }; }
    if (sub === 'backup') { state.backedUp = args[1]; state.recordAtBackup = existsSync(join(args[1], 'github', 'checked.json')); return { code: state.backupCode ?? 0, out: state.backupOut ?? '' }; }
    if (sub === 'snapshots') return { code: 0, out: JSON.stringify(state.repo && state.snapshot ? [{ short_id: 'abc12345', id: 'abc12345ffff', time: state.snapshotTime ?? '2026-12-11T02:40:00Z' }] : []) };
    if (sub === 'restore') { cpSync(state.snapshot, join(args[args.indexOf('--target') + 1], state.dumpDir, 'github'), { recursive: true }); return { code: 0, out: '' }; }
    return { code: 1, out: `unexpected restic ${sub}` };
  };
  return { exec, commands, state };
}

// Everything a test needs: a backup instance on temporary data and dump folders.
// attempts: 1 by default, so that a failing pass reports at once; the retry has its own test.
export function setup({ env = {}, repos, restic = {}, copy, installed = true, fail, hcFail, attempts = 1, clock, rulesets } = {}) {
  const data = tmp('backup-data-');
  const dump = tmp('backup-dump-');
  const config = readConfig({ BACKUP_ORG: 'org', RESTIC_REPOSITORY: '/restic', RESTIC_PASSWORD: 'correct horse battery', BACKUP_HC_PING_KEY: 'ping-ping-ping', ...env, BACKUP_DATA_DIR: data, BACKUP_DUMP_PATH: dump });
  const world = { repos, installed, fail, hcFail, rulesets };
  const net = fakeFetch(world);
  const sleep = async () => {};
  const lines = [];
  const log = { info: (...p) => lines.push(p.join(' ')), warn: (...p) => lines.push(p.join(' ')), error: (...p) => lines.push(p.join(' ')) };
  const client = createClient({ fetch: net.fetch, sleep, log, userAgent: 'test' });
  const app = { id: 42, slug: 'org-backup', pem: KEYS.privateKey };
  const fr = fakeRestic({ ...restic, dumpDir: dump });
  const offsite = createOffsite({ config, extraEnv: { RESTIC_REPOSITORY: config.resticRepository ?? '', RESTIC_PASSWORD: 'correct horse battery' }, exec: fr.exec });
  const state = { ...loadState(data), attachmentsAlerted: false }; // an earlier night left the check up
  const saved = []; // what a restart would find
  let backup;
  const scrub = createScrubber({ secrets: config.secrets, names: () => backup?.knownNames() ?? [] });
  const pinger = createPinger({ key: config.hcKey, fetch: net.fetch, sleep, log });
  const scrubbed = namedPinger(pinger, scrub, createScrubber({ secrets: config.secrets })); // the stack's own (entry.mjs)
  backup = createBackup({ config, app, client, tokens: createTokens({ client, app }), state, persist: (s) => saved.push(JSON.stringify(s)), pinger: scrubbed, log, scrub, offsite, copy, attempts, ...(clock ? { now: clock } : {}) });
  const pings = () => net.calls.filter((c) => c.host === 'hc-ping.com').map((c) => ({ slug: c.path.split('/')[2], kind: c.path.match(/\/(fail|start|log)$/)?.[1] ?? 'ok', body: c.body }));
  return { config, data, dump, state, backup, net, lines, pings, saved, restic: fr, outDir: join(dump, 'github') };
}

// The mirror a run leaves: the template, whatever an earlier night left (git writes its objects read-only: a copy over them fails
// for any user but root).
const putMirror = (template, dir) => { rmSync(dir, { recursive: true, force: true }); cpSync(template, dir, { recursive: true }); };

// A fake github-backup: writes the copy of a repository the way the tool lays it out (mirror, one file per issue, pull request and
// release, the release files). `out` and `gitFailures`: what the tool printed and the git commands the shim saw fail, per repository.
export function fakeCopy(template, world, { attachments = {}, exit = {}, out = {}, gitFailures = {} } = {}) {
  return async ({ name, outDir }) => {
    if (exit[name]) {
      mkdirSync(join(outDir, 'repositories', name), { recursive: true });
      putMirror(template, join(outDir, 'repositories', name, 'repository'));
      git(join(outDir, 'repositories', name, 'repository'), 'remote', 'set-url', 'origin', `https://x-access-token:ghs_${'T'.repeat(36)}@github.com/org/${name}.git`); // cloned, then failed
      return { code: exit[name], out: `boom: cannot read ${name}` };
    }
    const r = world.find((x) => x.name === name);
    const dir = join(outDir, 'repositories', name);
    mkdirSync(dir, { recursive: true });
    putMirror(template, join(dir, 'repository'));
    git(join(dir, 'repository'), 'remote', 'set-url', 'origin', `https://x-access-token:ghs_${'T'.repeat(36)}@github.com/org/${name}.git`); // as github-backup leaves it
    writeItems(dir, r);
    for (const url of attachments[name] ?? []) {
      mkdirSync(join(dir, 'issues', 'attachments', '1'), { recursive: true });
      writeFileSync(join(dir, 'issues', 'attachments', '1', 'manifest.json'), JSON.stringify({ attachments: attachments[name].map((u) => ({ url: u, success: false })) }));
      break;
    }
    return { code: 0, out: out[name] ?? '', gitFailures: gitFailures[name] ?? [] };
  };
}

// An item as github-backup writes it: GitHub's answer, with its number or its tag.
export const itemFile = (kind, x) => JSON.stringify(kind === 'releases' ? { tag_name: String(x) } : { number: Number(x) });

// The files of the items of a repository's copy (also used to build a restic snapshot).
export function writeItems(dir, r) {
  const it = itemsOf(r);
  for (const kind of ['issues', 'pulls', 'releases']) {
    mkdirSync(join(dir, kind), { recursive: true });
    for (const x of it[kind]) writeFileSync(join(dir, kind, `${String(x).replaceAll('/', '__')}.json`), itemFile(kind, x));
  }
  for (const a of r.assets ?? []) {
    mkdirSync(join(dir, 'releases', a.release), { recursive: true });
    writeFileSync(join(dir, 'releases', a.release, a.name), 'x'.repeat(a.written ?? a.size));
  }
}
