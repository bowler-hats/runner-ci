// Settings of the backup stack, read from the environment (backup/docker-compose.yml, backup/.env.example). An empty variable
// counts as absent; a bad value stops the start and names the variable. Secrets (RESTIC_PASSWORD, the cloud keys, the
// Healthchecks ping key) only ever come from here and are never written to a file, a log or a page.
import { validZone } from './schedule.mjs';

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
// What the App may read (the manifest asks for exactly this; no webhook permission, no event).
export const PERMISSIONS = { contents: 'read', issues: 'read', pull_requests: 'read', discussions: 'read', metadata: 'read' };
// Variables whose values must never appear in a log line, a ping or a page.
export const SECRET_VARIABLES = ['RESTIC_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID', 'BACKUP_HC_PING_KEY'];

export function readConfig(env = process.env) {
  const get = (name) => (env[name] ?? '').trim() || undefined;
  const fail = (name, why) => { throw new Error(`${name}: ${why}`); };
  const org = get('BACKUP_ORG') ?? fail('BACKUP_ORG', 'to set: the organization whose repositories are backed up (and where the GitHub App is created)');
  if (!LOGIN.test(org)) fail('BACKUP_ORG', `"${org}" is not an organization login`);
  const port = Number(get('BACKUP_PORT') ?? 8788);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('BACKUP_PORT', 'a port number is expected');
  const appName = get('BACKUP_APP_NAME') ?? `${org}-backup`;
  if (appName.length > 34 || /[\r\n"<>]/.test(appName)) fail('BACKUP_APP_NAME', 'at most 34 characters, without quotes, angle brackets or line breaks (GitHub App name)');
  let publicUrl = get('BACKUP_PUBLIC_URL');
  if (publicUrl) {
    try {
      const u = new URL(publicUrl);
      if (!/^https?:$/.test(u.protocol) || u.search || u.hash || u.username || u.password) throw new Error();
      publicUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch { fail('BACKUP_PUBLIC_URL', 'an http(s) URL is expected, like http://192.0.2.10:8788 (optional: the address your browser reaches the page at, instead of its Host header)'); }
  }
  const appId = get('BACKUP_APP_ID');
  if (appId && !/^\d+$/.test(appId)) fail('BACKUP_APP_ID', 'the numeric App ID is expected');
  const tz = get('TZ') ?? 'UTC';
  if (!validZone(tz)) fail('TZ', `"${tz}" is not a time zone: a name such as Europe/Paris or UTC is expected`);
  const time = get('BACKUP_TIME') ?? '02:30';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('BACKUP_TIME', 'a time as HH:MM is expected, like 02:30, on the clock of TZ');
  const restoreDay = Number(get('BACKUP_RESTORE_DAY') ?? 1);
  if (!Number.isInteger(restoreDay) || restoreDay < 1 || restoreDay > 28) fail('BACKUP_RESTORE_DAY', 'a day of the month from 1 to 28 is expected');
  const offsite = get('BACKUP_OFFSITE');
  if (offsite !== undefined && offsite !== 'external') fail('BACKUP_OFFSITE', 'empty (restic) or "external" (the host\'s own backup software carries the dump off-site)');
  const slug = get('BACKUP_HC_SLUG') ?? 'backup';
  if (!/^[a-z0-9_-]{1,50}$/.test(slug)) fail('BACKUP_HC_SLUG', 'lowercase letters, digits, "_" and "-" only (Healthchecks slug)');
  const resticRepository = get('RESTIC_REPOSITORY');
  if (offsite === 'external' && resticRepository) fail('RESTIC_REPOSITORY', 'leave it empty when BACKUP_OFFSITE=external: one off-site copy, either restic or the host\'s own backup software (the restore test reads the one chosen)');
  if (resticRepository && !get('RESTIC_PASSWORD')) fail('RESTIC_PASSWORD', 'to set (as a secret) when RESTIC_REPOSITORY is set: it encrypts the off-site copy');
  return {
    org,
    port,
    appName,
    publicUrl,
    appId,
    permissions: PERMISSIONS,
    tz,
    time,
    restoreDay,
    offsite: offsite ?? 'restic',
    resticRepository,
    hcKey: get('BACKUP_HC_PING_KEY'),
    hcSlug: slug,
    dataDir: get('BACKUP_DATA_DIR') ?? '/data',
    dumpDir: get('BACKUP_DUMP_PATH') ?? '/dump', // fixed by the compose; the variable is for tests
    // Values to blank out of every line that is written.
    secrets: SECRET_VARIABLES.map((n) => get(n)).filter(Boolean),
  };
}
