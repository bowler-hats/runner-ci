// When the backup runs, in the time zone TZ (UTC by default): BACKUP_TIME and BACKUP_RESTORE_DAY are read on that zone's
// clock, summer time included. Decided from the clock and what was done (state), so that a restart changes nothing: a pass
// missed because the container was down runs as soon as it is up again the same day. "Once a day, from BACKUP_TIME on" also
// covers the changes of time: a BACKUP_TIME skipped in spring runs at the first minute after it, and one met twice in autumn
// runs once.
const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const pad = (n) => String(n).padStart(2, '0');

const formats = new Map();
// The wall clock of `d` in `tz`: year, month (1 to 12), day, hour, minute.
export function wallClock(d, tz = 'UTC') {
  if (!formats.has(tz)) {
    formats.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }));
  }
  const p = Object.fromEntries(formats.get(tz).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute) };
}
// The instant at which the wall clock of `tz` shows y-mo-d h:mi: the first one when autumn shows it twice, and the first
// minute after the gap when spring skips it.
const wallAsUtc = (t, tz) => { const w = wallClock(new Date(t), tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi); };
export function instantOf(y, mo, d, h, mi, tz = 'UTC') {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  const day = 86_400_000;
  // The zone's offsets the day before and the day after: one of them applies, unless the time falls in a spring gap.
  const tries = [...new Set([want - day, want + day].map((t) => wallAsUtc(t, tz) - t))].map((o) => want - o).sort((a, b) => a - b);
  const exact = tries.find((t) => wallAsUtc(t, tz) === want);
  if (exact !== undefined) return new Date(exact);
  let [lo, hi] = [tries[0], tries[tries.length - 1]];
  while (hi - lo > 60_000) {
    const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
    if (wallAsUtc(mid, tz) >= want) hi = mid; else lo = mid;
  }
  return new Date(hi);
}

export const dayOf = (d, tz = 'UTC') => { const w = wallClock(d, tz); return `${w.y}-${pad(w.mo)}-${pad(w.d)}`; };
export const monthOf = (d, tz = 'UTC') => dayOf(d, tz).slice(0, 7);
// `d` as the wall clock of `tz` shows it, with the zone: 2026-12-16 01:30 Europe/Paris.
export const localTime = (d, tz = 'UTC') => { const w = wallClock(d, tz); return `${dayOf(d, tz)} ${pad(w.h)}:${pad(w.mi)} ${tz}`; };
export const validZone = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

// A failed pass is tried again after RETRY_MS, ATTEMPTS times in all, before it is reported as failed: a short GitHub or
// network outage at night then raises no alarm.
export const ATTEMPTS = 3;
export const RETRY_MS = 30 * 60_000;

// The nightly pass is due once today's BACKUP_TIME is reached and no pass was attempted today, or when a retry is due.
export function nightlyDue(now, time, lastPassDay, retryAt = null, tz = 'UTC') {
  if (retryAt) return now >= new Date(retryAt);
  const w = wallClock(now, tz);
  return dayOf(now, tz) !== lastPassDay && w.h * 60 + w.mi >= minutes(time);
}

// The monthly restore test is due on BACKUP_RESTORE_DAY or later in a month where it was not done, once that night's pass was
// attempted (it tests the copy that pass just made) and no retry of it is pending. Read on the night of the last pass
// (lastPassDay), not on the day of the clock: a pass, or its retry, that ends after midnight is still followed by its test.
// A failed restore test runs again after the next pass, until one succeeds: a difference the next copy no longer has clears by
// itself, a real one keeps its alarm. lastRestore and lastPass: { at, ok } of the last restore test and the last pass, or null.
export function restoreDue(now, day, lastRestoreMonth, lastPassDay, retryAt = null, lastRestore = null, lastPass = null) {
  if (retryAt || !lastPassDay) return false;
  const monthly = Number(lastPassDay.slice(8, 10)) >= day && lastPassDay.slice(0, 7) !== lastRestoreMonth;
  const again = lastRestore?.ok === false && Boolean(lastPass) && new Date(lastPass.at) > new Date(lastRestore.at);
  return monthly || again;
}

// What the scheduler runs now, from the settings and the state: 'pass', 'restore' or null.
export function dueNow(now, config, state) {
  if (nightlyDue(now, config.time, state.lastPassDay, state.retryAt, config.tz)) return 'pass';
  if (restoreDue(now, config.restoreDay, state.lastRestoreMonth, state.lastPassDay, state.retryAt, state.lastRestore, state.lastPass)) return 'restore';
  return null;
}

export function nextNightly(now, time, tz = 'UTC') {
  const w = wallClock(now, tz);
  const [h, mi] = [Number(time.slice(0, 2)), Number(time.slice(3))];
  const today = instantOf(w.y, w.mo, w.d, h, mi, tz);
  if (today > now) return today;
  const t = new Date(Date.UTC(w.y, w.mo - 1, w.d + 1));
  return instantOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), h, mi, tz);
}

// The day (YYYY-MM-DD, in TZ) the next restore test falls on: this month's BACKUP_RESTORE_DAY if still ahead (or not done
// yet), else next month's.
export function nextRestore(now, day, lastRestoreMonth, tz = 'UTC') {
  const w = wallClock(now, tz);
  const here = `${w.y}-${pad(w.mo)}-${pad(day)}`;
  if (monthOf(now, tz) !== lastRestoreMonth || day > w.d) return here;
  const n = new Date(Date.UTC(w.y, w.mo, day));
  return `${n.getUTCFullYear()}-${pad(n.getUTCMonth() + 1)}-${pad(day)}`;
}
