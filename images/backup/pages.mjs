// The pages of the backup stack: the creation of the GitHub App (same flow as the clock's) and the status. The status page names
// the repositories, with a link to each one on GitHub (decision of the maintainer, 15/12/2026: it is served on the home network,
// where the names are wanted); the log, /status.json and the Healthchecks signals keep the short hashes (repo-xxxxxx).
import { esc, manifest } from '../clock/app.mjs';
import { PERMISSIONS } from './settings.mjs';

const STYLE = '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:50rem;margin:2rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem}code{background:#8882;padding:0 .25rem}</style>';
const HEAD = (title) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n${STYLE}\n`;

export function setupPage(config, state, base = config.publicUrl) {
  const form = `https://github.com/organizations/${encodeURIComponent(config.org)}/settings/apps/new?state=${state}`;
  const rights = Object.entries(PERMISSIONS).map(([k, v]) => `${k.replace('_', ' ')}: ${v}`).join(', ');
  return `${HEAD('backup: create the GitHub App')}<h1>Backup: create the GitHub App</h1>
<p>The backup has no GitHub App yet. One click sends the App's definition to GitHub, for the organization <code>${esc(config.org)}</code>
(name <code>${esc(config.appName)}</code>; read-only permissions ${esc(rights)}; no webhook, no event, no write permission).
GitHub then asks you to confirm, comes back to <code>${esc(base)}/callback</code>, and you install the App on <b>all repositories</b> of the organization (a repository created later is then copied by itself).
Check that this address is the one you opened.</p>
<form action="${esc(form)}" method="post">
<input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest(config, base)))}">
<button type="submit">Create the GitHub App</button>
</form>
<p>You must be an owner of the organization. The whole flow takes under an hour. Nothing else of the backup is shown until the App exists.</p>
</html>
`;
}

const when = (t) => (t ? esc(t) : 'not yet');
// A short hash, named when its repository is known: link to the repository, or to its branches for a difference of branches.
const who = (repo, text, names) => {
  const full = repo && names.get(repo);
  if (!full) return esc(repo ?? 'pass');
  const page = /^branches and tags differ/.test(text) ? '/branches/all' : '';
  return `<a href="https://github.com/${esc(full)}${page}" rel="noreferrer">${esc(full)}</a> (<code>${esc(repo)}</code>)`;
};
const failures = (list, names) => (list.length ? `<ul>${list.map((f) => `<li>${who(f.repo, f.text, names)}: ${esc(f.text)}</li>`).join('')}</ul>` : '<p>none</p>');

// What disappeared (gone.mjs), one line each. `sha`: the commit to bring back.
const GONE = { branches: 'branch', tags: 'tag', issues: 'issue', pulls: 'pull request', releases: 'release', repositories: 'repository' };
const goneItem = (g) => {
  const what = g.kind === 'repositories' ? 'the whole repository, no longer listed (deleted, renamed or taken away from the App)'
    : `${GONE[g.kind]} <code>${g.kind === 'issues' || g.kind === 'pulls' ? '#' : ''}${esc(g.name)}</code>${g.moved ? ' (rewritten)' : ''}${g.sha ? `, was at <code>${esc(g.sha.slice(0, 12))}</code>` : ''}`;
  return `<li>${esc(g.night)}, <a href="https://github.com/${esc(g.repo)}" rel="noreferrer">${esc(g.repo)}</a>: ${what}</li>`;
};
const PAGE = 50;
const goneList = (list) => (list.length ? `<ul>${list.slice(0, PAGE).map(goneItem).join('')}</ul>${list.length > PAGE ? `<p>and ${list.length - PAGE} earlier ones, in <code>seen.json</code> of the data folder.</p>` : ''}` : '<p>nothing</p>');

// names: Map short hash -> owner/name, of the repositories the stack knows (listed, or in the copy). gone: latest first.
export function statusPage(status, names = new Map(), gone = []) {
  const p = status.lastPass;
  const t = status.lastRestore;
  const offsite = status.offsite === 'external'
    ? 'The off-site copy is <b>external</b>: the host\'s own backup software carries the dump off-site, and this stack does not verify it.'
    : 'Off-site copy: restic repository (encrypted).';
  return `${HEAD('backup')}<h1>Backup</h1>
<p>App: <code>${esc(status.app.slug ?? status.app.id)}</code> (id ${esc(status.app.id)}).${status.installUrl ? ` <a href="${esc(status.installUrl)}">Install it on the organization</a>.` : ''} ${offsite}${status.running ? ` <b>Running now: ${esc(status.running)}.</b>` : ''}</p>
${status.dumpProblem ? `<p><b>Problem: ${esc(status.dumpProblem)}.</b></p>` : ''}
${status.next ? `<p>Next pass: ${esc(status.next.passLocal ?? status.next.pass)}; next restore test: ${esc(status.next.restoreTest)}.</p>\n` : ''}<h2>Last night's pass</h2><p>Started ${when(p?.at)}${p ? `: ${p.ok ? 'ok' : 'FAILED'}, ${esc(p.repositories)} repositories, ${esc(p.seconds)} s. ${esc(p.offsite)}. Attachments not fetched: ${esc(p.attachments.missed)} (${esc(p.attachments.newlyMissed)} new).${p.lfsMissing ? ` LFS objects GitHub no longer has: ${esc(p.lfsMissing)}.` : ''}${Object.keys(p.unread ?? {}).length ? ` Settings GitHub does not show to the App: ${esc(Object.entries(p.unread).map(([k, n]) => `${k} (${n} repositories)`).join(', '))}.` : ''}${Object.keys(p.kept ?? {}).length ? ` Kept in the copy, no longer on GitHub: ${esc(Object.entries(p.kept).map(([k, n]) => `${n} ${k}`).join(', '))}.` : ''}` : ''}</p>${p ? failures(p.failures, names) : ''}
<h2>Disappeared from GitHub</h2><p>Seen by one pass and gone at a later one (a deletion is usually wanted; bringing one back: GUIDE.md, section Backup, Outage procedure). A branch whose last commits the copy still holds, as after a merge, is not listed.</p>${goneList(gone)}
<h2>Last restore test</h2><p>Started ${when(t?.at)}${t ? `: ${t.ok ? 'ok' : 'FAILED'}, ${esc(t.checked)} repositories checked${t.fsckOnly ? `, ${esc(t.fsckOnly)} by git fsck alone` : ''}, from ${esc(t.source)}.` : ''}</p>${t ? failures(t.failures, names) : ''}
<p>Repositories are named on this page; the log, <code>/status.json</code> and the <code>backup</code> and <code>backup-restore</code> signals give their short hash (<code>repo-xxxxxx</code>), shown here in brackets.</p>
</html>
`;
}
