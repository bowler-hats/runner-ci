// When the backup runs, in UTC. Decided from the clock and what was done (state), so that a restart changes nothing: a pass
// missed because the container was down runs as soon as it is up again the same day.
const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
export const dayOf = (d) => d.toISOString().slice(0, 10);
export const monthOf = (d) => d.toISOString().slice(0, 7);

// A failed pass is tried again after RETRY_MS, ATTEMPTS times in all, before it is reported as failed: a short GitHub or
// network outage at night then raises no alarm.
export const ATTEMPTS = 3;
export const RETRY_MS = 30 * 60_000;

// The nightly pass is due once today's BACKUP_TIME is reached and no pass was attempted today, or when a retry is due.
export function nightlyDue(now, time, lastPassDay, retryAt = null) {
  if (retryAt) return now >= new Date(retryAt);
  return dayOf(now) !== lastPassDay && now.getUTCHours() * 60 + now.getUTCMinutes() >= minutes(time);
}

// The monthly restore test is due on BACKUP_RESTORE_DAY or later in a month where it was not done, once today's pass was
// attempted (it tests the copy that pass just made) and no retry of it is pending.
export function restoreDue(now, day, lastRestoreMonth, lastPassDay, retryAt = null) {
  return !retryAt && now.getUTCDate() >= day && monthOf(now) !== lastRestoreMonth && lastPassDay === dayOf(now);
}

export function nextNightly(now, time) {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(time.slice(0, 2)), Number(time.slice(3))));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

// The day the next restore test falls on: this month's BACKUP_RESTORE_DAY if still ahead (or not done yet), else next month's.
export function nextRestore(now, day, lastRestoreMonth) {
  const here = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day));
  return monthOf(now) !== lastRestoreMonth || here > now ? here : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, day));
}
