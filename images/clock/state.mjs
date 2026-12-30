// What the clock remembers across restarts, in /data/state.json (mode 600, written whole then renamed): for each workflow,
// the last slot it dispatched and when; for each served account, how many scheduled workflows the clock last saw there (`seen`,
// see discover() in clock.mjs). Nothing else: the rest is read from GitHub at every discovery.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function loadState(dir) {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    if (s && typeof s.launched === 'object' && s.launched) return { launched: s.launched, seen: s.seen && typeof s.seen === 'object' ? s.seen : {} };
  } catch { /* first start, or unreadable: start empty (a slot already launched is seen as served by its run) */ }
  return { launched: {}, seen: {} };
}

export function saveState(dir, state) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'state.json.tmp');
  writeFileSync(tmp, JSON.stringify({ launched: state.launched, seen: state.seen }, null, 2), { mode: 0o600 });
  renameSync(tmp, join(dir, 'state.json'));
}
