// Settings, read from the environment (compose of the clock stack, clock/.env.example). An empty variable counts as absent.
// A bad value stops the start and names the variable, except the password: without a usable one the panel starts, shows
// nothing but what to set, and leaves the rest of the stack alone.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const MIN_PASSWORD = 12;

// The App of the panel: read only, and no Contents: of the files of a repository, it reads those named in FILES and nothing else.
export const PERMISSIONS = { actions: 'read', checks: 'read', issues: 'read', metadata: 'read', pull_requests: 'read', organization_self_hosted_runners: 'read' };
export const FILES = ['dev/AVANCEMENT.md', 'dev/AVANCEMENT-clos.md', 'etat-voulu.json']; // register, its archive, wanted state of the report

export function readConfig(env = process.env) {
  const get = (name) => (env[name] ?? '').trim() || undefined;
  const fail = (name, why) => { throw new Error(`${name}: ${why}`); };
  const url = (name) => {
    const v = get(name);
    if (!v) return undefined;
    try {
      const u = new URL(v);
      if (!/^https?:$/.test(u.protocol) || u.search || u.hash || u.username || u.password) throw new Error();
      return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    } catch { return fail(name, 'an http(s) URL is expected'); }
  };
  const org = get('PANEL_ORG') ?? fail('PANEL_ORG', 'to set: the organization the panel shows (and where its GitHub App is created)');
  if (!LOGIN.test(org)) fail('PANEL_ORG', `"${org}" is not an organization login`);
  const port = Number(get('PANEL_PORT') ?? 8789);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('PANEL_PORT', 'a port number is expected');
  const appName = get('PANEL_APP_NAME') ?? `${org}-panel`;
  if (appName.length > 34 || /[\r\n"<>]/.test(appName)) fail('PANEL_APP_NAME', 'at most 34 characters, without quotes, angle brackets or line breaks (GitHub App name)');
  const password = get('PANEL_PASSWORD');
  return {
    org,
    port,
    appName,
    permissions: PERMISSIONS,
    password: password && password.length >= MIN_PASSWORD ? password : undefined,
    passwordShort: !!password && password.length < MIN_PASSWORD,
    server: get('PANEL_SERVER') ?? 'serveur', // how the board names the machine at home: « Runners du serveur »
    signPage: url('PANEL_SIGN_PAGE'),
    reportTitle: get('PANEL_REPORT_TITLE') ?? 'Écarts',
    registers: FILES.slice(0, 2),
    dueFile: FILES[2],
    clockUrl: url('PANEL_CLOCK_URL'),
    dataDir: get('PANEL_DATA_DIR') ?? '/data',
  };
}
