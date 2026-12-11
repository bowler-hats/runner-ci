// Settings, read from the environment (compose of the clock stack, clock/.env.example). An empty variable counts as absent.
// A bad value stops the start and names the variable.
import { parseDuration, parseAccounts } from './decide.mjs';

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function readConfig(env = process.env) {
  const get = (name) => (env[name] ?? '').trim() || undefined;
  const fail = (name, why) => { throw new Error(`${name}: ${why}`); };
  const org = get('CLOCK_ORG') ?? fail('CLOCK_ORG', 'to set: the organization whose workflows the clock launches (and where its GitHub App is created)');
  if (!LOGIN.test(org)) fail('CLOCK_ORG', `"${org}" is not an organization login`);
  const accounts = parseAccounts(get('CLOCK_ACCOUNTS'), org);
  for (const a of accounts) if (!LOGIN.test(a)) fail('CLOCK_ACCOUNTS', `"${a}" is not an account login (comma-separated list)`);
  const port = Number(get('CLOCK_PORT') ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('CLOCK_PORT', 'a port number is expected');
  const appName = get('CLOCK_APP_NAME') ?? `${org}-clock`;
  if (appName.length > 34 || /[\r\n"<>]/.test(appName)) fail('CLOCK_APP_NAME', 'at most 34 characters, without quotes, angle brackets or line breaks (GitHub App name)');
  let publicUrl = get('CLOCK_PUBLIC_URL');
  if (publicUrl) {
    try {
      const u = new URL(publicUrl);
      if (!/^https?:$/.test(u.protocol) || u.search || u.hash || u.username || u.password) throw new Error();
      publicUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch { fail('CLOCK_PUBLIC_URL', 'an http(s) URL is expected, like http://192.0.2.10:8787 (optional: the address your browser reaches the clock at, instead of the Host header of its request)'); }
  }
  const appId = get('CLOCK_APP_ID');
  if (appId && !/^\d+$/.test(appId)) fail('CLOCK_APP_ID', 'the numeric App ID is expected');
  const slug = get('CLOCK_HC_SLUG') ?? 'clock';
  if (!/^[a-z0-9_-]{1,60}$/.test(slug)) fail('CLOCK_HC_SLUG', 'lowercase letters, digits, "_" and "-" only (Healthchecks slug)');
  return {
    org,
    accounts,
    port,
    appName,
    publicUrl,
    appId,
    grace: parseDuration(get('CLOCK_GRACE') ?? '2m', 'CLOCK_GRACE'),
    hcKey: get('CLOCK_HC_PING_KEY'),
    hcSlug: slug,
    dataDir: get('CLOCK_DATA_DIR') ?? '/data',
  };
}
