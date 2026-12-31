// The machines at home, told by the names of their runners: `docker-<...>-<container id>-<random>` for a runner of the stack,
// `builder-<...>-<container id>-<random>` for a builder. A runner registers for one job, then again under a new name: the
// container id is what stays, so it is the machine's place on the board.
const NAME = /^(docker|builder)-.*-([0-9a-f]{12})-[^-]+$/;
export const GRACE = 90_000;             // between two jobs a machine is not registered for a moment
const STEADY = 10 * 60_000;            // a redeployment shows the old and the new containers together for less than this
const DAY = 24;

export function machineOf(name) {
  const m = NAME.exec(name ?? '');
  return m ? { where: m[1] === 'builder' ? 'builder' : 'runner', slot: m[2] } : { where: 'github', slot: null };
}

// kept: what the data volume holds, so that a restart forgets neither the places nor the number of machines to expect.
export function createMachines({ now = Date.now, kept = {} } = {}) {
  const groups = { runner: { slots: [], peaks: {}, last: 0 }, builder: { slots: [], peaks: {}, last: 0 } };
  for (const k of Object.keys(groups)) {
    if (Array.isArray(kept[k]?.slots)) groups[k].slots = kept[k].slots.filter((s) => typeof s?.id === 'string' && Number.isFinite(s.seen));
    if (Number.isInteger(kept[k]?.last)) groups[k].last = kept[k].last;
    if (kept[k]?.peaks && typeof kept[k].peaks === 'object') groups[k].peaks = kept[k].peaks;
  }
  const counts = { runner: [], builder: [] };                    // [time, how many there], the last STEADY and one before
  return {
    // online: names of the runners GitHub reports online, and of those that run a job. whole: false when GitHub refuses the
    // list and only those that run a job are known: nothing is then learnt of how many there are.
    see(online, { whole = true } = {}) {
      const t = now();
      for (const name of online) {
        const { where, slot } = machineOf(name);
        if (where === 'github') continue;
        const g = groups[where], known = g.slots.find((s) => s.id === slot);
        if (known) known.seen = t;
        else {
          const free = g.slots.findIndex((s) => t - s.seen > GRACE); // a new container takes the place of one that left
          if (free >= 0) g.slots[free] = { id: slot, seen: t };
          else g.slots.push({ id: slot, seen: t });
        }
      }
      const hour = Math.floor(t / 3_600_000);
      if (!whole) return;
      for (const [k, g] of Object.entries(groups)) {
        // What counts is how many stay there together: a redeployment shows old and new containers for a while.
        const at = g.slots.filter((s) => t - s.seen <= GRACE).length, c = counts[k];
        c.push([t, at]);
        while (c.length > 1 && t - c[1][0] >= STEADY) c.shift();
        if (t - c[0][0] >= STEADY) g.peaks[hour] = Math.max(g.peaks[hour] ?? 0, Math.min(...c.map((x) => x[1])));
        for (const h of Object.keys(g.peaks)) if (Number(h) <= hour - DAY) delete g.peaks[h];
        // The number to expect is the most seen at once in a day (a smaller stack is taken as such the next day), and never
        // falls to none: machines that are all gone stay an alarm for as long as they are.
        g.last = Math.max(0, ...Object.values(g.peaks)) || g.last || at;
        // Places left behind by containers that are gone: only as many as machines expected, the longest gone dropped first.
        while (g.slots.length > g.last) {
          const gone = g.slots.filter((s) => t - s.seen > GRACE).sort((a, b) => a.seen - b.seen)[0];
          if (!gone) break;
          g.slots.splice(g.slots.indexOf(gone), 1);
        }
      }
    },
    // A place whose machine is gone is null: the others keep theirs.
    state() {
      const t = now(), list = (g) => g.slots.map((s) => (t - s.seen <= GRACE ? s.id : null));
      return { runners: list(groups.runner), builders: list(groups.builder), expected: { runners: groups.runner.last, builders: groups.builder.last } };
    },
    keep: () => groups,
  };
}
