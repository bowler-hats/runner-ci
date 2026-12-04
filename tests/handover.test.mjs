// Handover notes follow the published version: every pull request that bumps VERSION must also bring the maintainers'
// notes (dev/CONTEXTE.md, dev/AVANCEMENT.md, kept in French) to that version, and no backlog item may still be "in
// progress" for a version that is already set. These are the mechanical floor of the handover; the line-by-line review of
// the backlog stays a maintainer's step (see CLAUDE.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const version = read('VERSION').trim();
const tag = `**v${version}**`;
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

for (const path of ['dev/CONTEXTE.md', 'dev/AVANCEMENT.md']) {
  test(`${path} is up to date with VERSION ${version}`, () => {
    const header = read(path).split('\n').find((line) => line.startsWith('À jour de l'));
    assert.ok(header, `${path}: no "À jour de l'étiquette **vX.Y.Z**" header line`);
    assert.ok(header.includes(`étiquette ${tag}`),
      `${path}: header "${header}" must name étiquette ${tag} (update the notes in the pull request that bumps VERSION)`);
  });
}

test('no backlog item is still in progress for a version already set', () => {
  const stale = read('dev/AVANCEMENT.md').split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| ID') && !line.startsWith('|---'))
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .map((cells) => ({ id: cells[1], status: cells.at(-2) }))
    .filter(({ status }) => /^en cours\b/.test(status))
    .filter(({ status }) => [...status.matchAll(/v(\d+\.\d+\.\d+)/g)].some(([, v]) => cmp(v, version) <= 0));
  assert.deepEqual(stale, [], 'items still "en cours" for a version <= VERSION: close them (fait, abandonné or fusionné)');
});
