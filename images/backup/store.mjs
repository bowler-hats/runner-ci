// What the backup remembers across restarts, in /data/state.json (mode 600, written whole then renamed): the last pass and
// restore test (summaries without any repository name), the attachments already reported (hashes only), whether an
// attachments alert was sent since the last success.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// attachmentsAlerted starts true: until a success is recorded, nothing says the check is up, and a failure on a check already down
// sends no e-mail. The first alert of a new stack comes one night later.
const EMPTY = () => ({ lastPassDay: null, lastPass: null, lastRestoreMonth: null, lastRestore: null, reported: [], attachmentsAlerted: true });

export function loadState(dir) {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    if (s && typeof s === 'object' && Array.isArray(s.reported)) return { ...EMPTY(), ...s };
  } catch { /* first start, or unreadable: start empty (an attachment already reported is reported once more at worst) */ }
  return EMPTY();
}

export function saveState(dir, state) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'state.json.tmp');
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, join(dir, 'state.json'));
}
