// The pages of the backup stack: the creation of the GitHub App (same flow as the clock's) and the status, which holds counts
// and short hashes only: it is served to anyone on the network, without authentication, so no repository name is on it.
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
const failures = (list) => (list.length ? `<ul>${list.map((f) => `<li>${esc(f.repo ?? 'pass')}: ${esc(f.text)}</li>`).join('')}</ul>` : '<p>none</p>');

export function statusPage(status) {
  const p = status.lastPass;
  const t = status.lastRestore;
  const offsite = status.offsite === 'external'
    ? 'The off-site copy is <b>external</b>: the host\'s own backup software carries the dump off-site, and this stack does not verify it.'
    : 'Off-site copy: restic repository (encrypted).';
  return `${HEAD('backup')}<h1>Backup</h1>
<p>App: <code>${esc(status.app.slug ?? status.app.id)}</code> (id ${esc(status.app.id)}).${status.installUrl ? ` <a href="${esc(status.installUrl)}">Install it on the organization</a>.` : ''} ${offsite}${status.running ? ` <b>Running now: ${esc(status.running)}.</b>` : ''}</p>
${status.dumpProblem ? `<p><b>Problem: ${esc(status.dumpProblem)}.</b></p>` : ''}
${status.next ? `<p>Next pass: ${esc(status.next.passLocal ?? status.next.pass)}; next restore test: ${esc(status.next.restoreTest)}.</p>\n` : ''}<h2>Last night's pass</h2><p>Started ${when(p?.at)}${p ? `: ${p.ok ? 'ok' : 'FAILED'}, ${esc(p.repositories)} repositories, ${esc(p.seconds)} s. ${esc(p.offsite)}. Attachments not fetched: ${esc(p.attachments.missed)} (${esc(p.attachments.newlyMissed)} new).${p.lfsMissing ? ` LFS objects GitHub no longer has: ${esc(p.lfsMissing)}.` : ''}${Object.keys(p.kept ?? {}).length ? ` Kept in the copy, no longer on GitHub: ${esc(Object.entries(p.kept).map(([k, n]) => `${n} ${k}`).join(', '))}.` : ''}` : ''}</p>${p ? failures(p.failures) : ''}
<h2>Last restore test</h2><p>Started ${when(t?.at)}${t ? `: ${t.ok ? 'ok' : 'FAILED'}, ${esc(t.checked)} repositories checked, from ${esc(t.source)}.` : ''}</p>${t ? failures(t.failures) : ''}
<p>Repositories appear as short hashes (<code>repo-xxxxxx</code>): the names are not shown here nor logged.</p>
</html>
`;
}
