// The configuration of the repositories, copied beside their content: each repository's settings and rulesets, and the
// organization's rulesets with the repositories they apply to. Read with the permissions the App already has: what GitHub does not
// show to its token is written as such in the copy (`notReadable`), never left out in silence.
// A read GitHub refuses fails the pass, and the last good file stays; one exception, a private repository of a free plan (below).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HttpError } from '../clock/github.mjs';
import { repoDir } from './mirror.mjs';

export const SETTINGS = 'settings.json'; // in the folder of a repository's copy
export const ORG_RULESETS = 'organization-rulesets.json'; // at the top of the copy, beside checked.json

// The settings kept from GitHub's answer, named one by one: the rest is addresses, counters and dates that change every night, and
// `temp_clone_token`, a credential.
const FIELDS = ['id', 'full_name', 'description', 'homepage', 'visibility', 'default_branch', 'topics', 'custom_properties', 'archived', 'is_template',
  'has_issues', 'has_projects', 'has_wiki', 'has_discussions', 'has_pages', 'has_downloads', 'has_pull_requests', 'pull_request_creation_policy',
  'allow_forking', 'web_commit_signoff_required', 'security_and_analysis'];
// The merge settings, by their REST name (the one that sets them back), with their GraphQL name: REST shows them only to a token that
// can write the contents.
const MERGE = {
  allow_squash_merge: 'squashMergeAllowed', allow_merge_commit: 'mergeCommitAllowed', allow_rebase_merge: 'rebaseMergeAllowed',
  allow_auto_merge: 'autoMergeAllowed', allow_update_branch: 'allowUpdateBranch', delete_branch_on_merge: 'deleteBranchOnMerge',
  squash_merge_commit_title: 'squashMergeCommitTitle', squash_merge_commit_message: 'squashMergeCommitMessage',
  merge_commit_title: 'mergeCommitTitle', merge_commit_message: 'mergeCommitMessage',
};
const QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${Object.values(MERGE).join(' ')}}}`;
const pick = (from, keys) => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));

async function mergeSettings({ client, token, repo, data }) {
  if (typeof data.allow_squash_merge === 'boolean') return pick(data, Object.keys(MERGE));
  const [owner, name] = repo.full_name.split('/');
  const { data: answer } = await client.request('POST', '/graphql', { token, body: { query: QUERY, variables: { owner, name } } });
  const seen = answer?.data?.repository;
  if (seen && typeof seen.squashMergeAllowed === 'boolean') return Object.fromEntries(Object.entries(MERGE).map(([rest, graphql]) => [rest, seen[graphql]]));
  throw new Error(`POST /graphql: no merge settings in the answer${answer?.errors?.[0]?.type ? ` (${answer.errors[0].type})` : ''}`);
}

// A ruleset as GitHub gives it, without its addresses and what depends on who asks. Who may bypass it is shown only to who can edit
// it, and how one of the organization chooses its repositories (name, id or property) not at all here: the copy lists them instead.
function cleanRuleset({ _links, node_id, current_user_can_bypass, ...ruleset }) {
  const notReadable = [];
  if (ruleset.bypass_actors === undefined) notReadable.push('bypass_actors');
  if (ruleset.source_type !== 'Repository' && !Object.keys(ruleset.conditions ?? {}).some((k) => k.startsWith('repository_'))) notReadable.push('repository targeting');
  return notReadable.length ? { ...ruleset, notReadable } : ruleset;
}

// What the last copy of a repository's settings holds (null: none).
function lastSettings(outDir, name) {
  try { return JSON.parse(readFileSync(join(repoDir(outDir, name), SETTINGS), 'utf8')); } catch { return null; }
}

// The configuration of one repository: { settings (what its file holds), inherited (the rulesets of the organization that apply to
// it, null when GitHub does not show them) }. `known`: Map id -> ruleset, those of the organization already read in this pass (each one is read once).
export async function readConfiguration({ client, token, repo, known, outDir }) {
  const base = `/repos/${repo.full_name}`;
  const { data } = await client.request('GET', base, { token });
  const merge = await mergeSettings({ client, token, repo, data });
  const notReadable = data.security_and_analysis === undefined ? ['security_and_analysis'] : [];
  let list = [];
  try {
    list = await client.paginate(`${base}/rulesets?includes_parents=true`, { token });
  } catch (e) {
    // A private repository of a free plan has no rulesets: GitHub answers 403 "Upgrade to ...". Rulesets already copied (the plan
    // changed since) are never replaced by nothing: the pass fails until their file is moved away.
    if (!(e instanceof HttpError && e.status === 403 && /upgrade to/i.test(e.message))) throw e;
    const last = lastSettings(outDir, repo.name);
    if (last?.rulesets?.length || last?.organizationRulesets?.length) throw new Error(`rulesets no longer shown by GitHub, the last copy of them is kept (${SETTINGS}, to move away once the change is wanted): ${e.message}`);
    notReadable.push('rulesets');
  }
  const own = [];
  const inherited = [];
  for (const { id, source_type } of list) {
    const ofRepository = source_type === 'Repository';
    let ruleset = ofRepository ? undefined : known.get(id);
    if (!ruleset) {
      ruleset = cleanRuleset((await client.request('GET', `${base}/rulesets/${id}?includes_parents=true`, { token })).data);
      if (!ofRepository) known.set(id, ruleset);
    }
    (ofRepository ? own : inherited).push(ruleset);
  }
  for (const what of [...own, ...inherited].flatMap((r) => r.notReadable ?? [])) if (!notReadable.includes(what)) notReadable.push(what);
  return {
    settings: {
      repository: pick(data, FIELDS),
      merge,
      rulesets: own.sort((a, b) => a.id - b.id),
      organizationRulesets: inherited.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id - b.id),
      notReadable,
    },
    inherited: notReadable.includes('rulesets') ? null : inherited,
  };
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
// Written whole then renamed; returns its hash, which the record of the pass keeps (RECORD in pass.mjs).
function write(dir, name, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${name}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, join(dir, name));
  return sha256(text);
}
export const writeSettings = (outDir, name, settings) => write(repoDir(outDir, name), SETTINGS, settings);

// repositories: Map repository name -> the rulesets of the organization that apply to it (null: not shown, named in `notReadable`).
export function writeOrganizationRulesets(outDir, repositories) {
  const all = new Map();
  for (const [name, rulesets] of repositories) {
    for (const r of rulesets ?? []) {
      if (!all.has(r.id)) all.set(r.id, { ...r, repositories: [] });
      all.get(r.id).repositories.push(name);
    }
  }
  for (const r of all.values()) r.repositories.sort();
  return write(outDir, ORG_RULESETS, { rulesets: [...all.values()].sort((a, b) => a.id - b.id), notReadable: [...repositories].filter(([, r]) => !r).map(([name]) => name).sort() });
}

// A file of the configuration against the hash its pass recorded (none: a record made before the configuration was
// copied, or by a pass that could not read it and failed).
export function checkConfiguration(path, hash, what) {
  if (!hash) return [];
  let text;
  try { text = readFileSync(path); } catch { return [`${what} missing from the copy`]; }
  return sha256(text) === hash ? [] : [`${what} differ from what the pass wrote`];
}
