// Handover notes follow the published version, the one CHANGELOG.md opens on (written by changie): every pull request that
// brings a new version must also bring the maintainers' notes (dev/CONTEXTE.md, dev/AVANCEMENT.md, kept in French) to it,
// no backlog item may still be "in progress" for a version already set (nor "done" in a version not set yet), closed lines
// live only in the archive (dev/AVANCEMENT-clos.md: moved there by the pull request that closes them), and every tracked
// file has a role in the backlog's file map. While a changie fragment is pending (.changes/unreleased/, before the release
// commit of tools/pret.sh), the notes may already name the next version. tools/check-version.sh adds that a new version
// changes at least one backlog line. These are the mechanical
// floor of the handover; the line-by-line review of the backlog is done by the session before each merge (see CLAUDE.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { version as releaseVersion } from '../tools/render-version.mjs';
import { execFileSync } from 'node:child_process';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const version = releaseVersion();
const pending = readdirSync(new URL('.changes/unreleased/', root)).some((f) => f.endsWith('.yaml'));
const parts = (v) => { const p = v.split('.').map(Number); while (p.length < 3) p.push(0); return p; };
const cmp = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
// A version the notes may name as theirs: the current one, or a later one while a fragment is pending.
const allowed = (v) => cmp(v, version) === 0 || (pending && cmp(v, version) > 0);
const versionsIn = (text) => [...text.matchAll(/\bv(\d+\.\d+(?:\.\d+)?)\b/g)].map(([, v]) => v);

// Backlog rows: the status is the last cell; its head (before " : ") holds the state, the rest is free detail.
const parse = (path) => read(path).split('\n')
  .filter((line) => /^\|\s*[A-Z]+-\d+\s*\|/.test(line))
  .map((line) => {
    const cells = line.replace(/\\\|/g, '\u0000').replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim());
    const status = cells.at(-1).replace(/\u0000/g, '|');
    return { id: cells[0], status, head: status.split(' : ')[0] };
  });
const open = parse('dev/AVANCEMENT.md');
const closed = parse('dev/AVANCEMENT-clos.md');
const rows = [...open, ...closed];
const isClosed = ({ head }) => /^(fait|abandonné|fusionné)(\s|$)/i.test(head);

for (const path of ['dev/CONTEXTE.md', 'dev/AVANCEMENT.md']) {
  test(`${path} is up to date with version ${version}`, () => {
    const header = read(path).split('\n').find((line) => line.startsWith('À jour de l'));
    assert.ok(header, `${path}: no "À jour de l'étiquette **vX.Y.Z**" header line`);
    const named = header.match(/étiquette \*\*v(\d+\.\d+\.\d+)\*\*/)?.[1];
    assert.ok(named && allowed(named), `${path}: header "${header}" must name étiquette **v${version}**: `
      + 'review every backlog line and the context for this version, then update the header (handover, CLAUDE.md)');
  });
}

test('backlog rows are parsed', () => {
  assert.ok(closed.length >= 10, `only ${closed.length} rows found in dev/AVANCEMENT-clos.md`);
  assert.ok(open.length >= 1, 'no row found in dev/AVANCEMENT.md (table not parsed?)');
});

test('the backlog holds open lines only, the archive closed lines only', () => {
  assert.deepEqual(open.filter(isClosed).map(({ id }) => id), [],
    'closed lines left in dev/AVANCEMENT.md: move them to the top of dev/AVANCEMENT-clos.md');
  assert.deepEqual(closed.filter((row) => !isClosed(row)).map(({ id }) => id), [],
    'lines of dev/AVANCEMENT-clos.md not closed (fait, abandonné or fusionné): back to dev/AVANCEMENT.md');
});

test('each backlog id exists once across the backlog and its archive', () => {
  const ids = rows.map(({ id }) => id);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'duplicate backlog ids');
});

test('no backlog item is still in progress for a version already set', () => {
  const stale = rows.filter(({ head }) => /^en cours\b/i.test(head))
    .filter(({ head }) => versionsIn(head).some((v) => cmp(v, version) <= 0));
  assert.deepEqual(stale, [], `items still "en cours" for a version <= ${version}: close them (fait, abandonné or fusionné)`);
});

test('no backlog item is done in a version not set yet', () => {
  const ahead = rows.filter(({ head }) => /^fait\b/i.test(head))
    .filter(({ head }) => versionsIn(head).some((v) => !allowed(v) && cmp(v, version) > 0));
  assert.deepEqual(ahead, [], `items "fait" in a version above ${version}`);
});

test('every tracked file has a role in the backlog file map', () => {
  const backlog = read('dev/AVANCEMENT.md');
  const map = backlog.slice(backlog.indexOf('## Carte des fichiers'), backlog.indexOf('## Lignes'));
  assert.ok(map.startsWith('## Carte des fichiers'), 'dev/AVANCEMENT.md: no "## Carte des fichiers" section before "## Lignes"');
  const entries = [...map.matchAll(/`([^`]+)`/g)].map(([, e]) => e);
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const missing = files.filter((f) => !entries.some((e) => (e.endsWith('/') ? f.startsWith(e) : f === e)));
  assert.deepEqual(missing, [], 'tracked files without a role in the file map of dev/AVANCEMENT.md');
});
