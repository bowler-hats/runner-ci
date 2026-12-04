// Handover notes follow the published version: every pull request that bumps VERSION must also bring the maintainers'
// notes (dev/CONTEXTE.md, dev/AVANCEMENT.md, kept in French) to that version, no backlog item may still be "in progress"
// for a version already set (nor "done" in a version not set yet), and every tracked file has a role in the backlog's
// file map. tools/check-version.sh adds that a VERSION bump changes at least one backlog line. These are the mechanical
// floor of the handover; the line-by-line review of the backlog stays a maintainer's step (see CLAUDE.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const version = read('VERSION').trim();
const tag = `**v${version}**`;
const parts = (v) => { const p = v.split('.').map(Number); while (p.length < 3) p.push(0); return p; };
const cmp = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
const versionsIn = (text) => [...text.matchAll(/\bv(\d+\.\d+(?:\.\d+)?)\b/g)].map(([, v]) => v);

// Backlog rows: the status is the last cell; its head (before " : ") holds the state, the rest is free detail.
const rows = read('dev/AVANCEMENT.md').split('\n')
  .filter((line) => /^\|\s*[A-Z]+-\d+\s*\|/.test(line))
  .map((line) => {
    const cells = line.replace(/\\\|/g, '\u0000').replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim());
    const status = cells.at(-1).replace(/\u0000/g, '|');
    return { id: cells[0], status, head: status.split(' : ')[0] };
  });

for (const path of ['dev/CONTEXTE.md', 'dev/AVANCEMENT.md']) {
  test(`${path} is up to date with VERSION ${version}`, () => {
    const header = read(path).split('\n').find((line) => line.startsWith('À jour de l'));
    assert.ok(header, `${path}: no "À jour de l'étiquette **vX.Y.Z**" header line`);
    assert.ok(header.includes(`étiquette ${tag}`), `${path}: header "${header}" must name étiquette ${tag}: `
      + 'review every backlog line and the context for this version, then update the header (handover, CLAUDE.md)');
  });
}

test('backlog rows are parsed', () => {
  assert.ok(rows.length >= 10, `only ${rows.length} backlog rows found in dev/AVANCEMENT.md`);
});

test('no backlog item is still in progress for a version already set', () => {
  const stale = rows.filter(({ head }) => /^en cours\b/i.test(head))
    .filter(({ head }) => versionsIn(head).some((v) => cmp(v, version) <= 0));
  assert.deepEqual(stale, [], 'items still "en cours" for a version <= VERSION: close them (fait, abandonné or fusionné)');
});

test('no backlog item is done in a version not set yet', () => {
  const ahead = rows.filter(({ head }) => /^fait\b/i.test(head))
    .filter(({ head }) => versionsIn(head).some((v) => cmp(v, version) > 0));
  assert.deepEqual(ahead, [], 'items "fait" in a version above VERSION');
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
