// The clock's GitHub App: where its credentials live, how it is created from a manifest, and the pages of the setup flow
// (https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest).
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const HOMEPAGE = 'https://github.com/bowler-hats/runner-ci';
export const PERMISSIONS = { actions: 'write', contents: 'read', metadata: 'read' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Credentials: CLOCK_APP_ID with /data/app.pem (an App made by hand, key put there by hand: the explicit choice wins), else
// /data/app.json (id, slug, key; written by the manifest flow). null when neither exists yet.
export function loadApp(config) {
  const pem = join(config.dataDir, 'app.pem');
  if (config.appId && existsSync(pem)) {
    const key = readFileSync(pem, 'utf8');
    if (!key.includes('PRIVATE KEY')) throw new Error(`${pem}: not a PEM private key`);
    return { id: Number(config.appId), slug: null, pem: key };
  }
  const json = join(config.dataDir, 'app.json');
  if (existsSync(json)) {
    const a = JSON.parse(readFileSync(json, 'utf8'));
    if (!Number.isInteger(a.id) || typeof a.pem !== 'string' || !a.pem.includes('PRIVATE KEY')) throw new Error(`${json}: not an App file (id, slug, pem expected)`);
    return { id: a.id, slug: a.slug ?? null, pem: a.pem };
  }
  return null;
}

// The address the browser used, from the Host header of its request: `http://<host>`. A host name or an IPv4 address (labels of
// letters, digits and hyphens), or an IPv6 address in square brackets, then an optional port. Anything else: null.
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[(?=[0-9a-f:.]{2,45}\])[0-9a-f:.]*:[0-9a-f:.]*\])(?::(\d{1,5}))?$/;
export function hostBase(host) {
  if (typeof host !== 'string' || host.length > 260) return null;
  const h = host.toLowerCase();
  const m = HOST.exec(h);
  if (!m || (m[1] !== undefined && (Number(m[1]) < 1 || Number(m[1]) > 65535))) return null;
  return `http://${h}`;
}

// The base address the creation flow uses for a request: CLOCK_PUBLIC_URL when set (an override), else the Host header.
export const baseFor = (config, host) => config.publicUrl ?? hostBase(host);

// The manifest posted to GitHub: no webhook, no event, three permissions (`config.permissions` for another stack's App), private to the organization. `base` is the address
// GitHub sends the browser back to (and names in the unused webhook url).
export function manifest(config, base = config.publicUrl) {
  return {
    name: config.appName,
    url: HOMEPAGE,
    hook_attributes: { url: `${base}/unused`, active: false },
    redirect_url: `${base}/callback`,
    public: false,
    default_permissions: config.permissions ?? PERMISSIONS,
    default_events: [],
  };
}

// One-time `state` values of the creation flow (valid one hour, as GitHub's own limit for the flow), at most MAX_STATES pending.
export const MAX_STATES = 100;
export function createStates(now = Date.now) {
  const states = new Map();
  return {
    // A value bound to the redirect_url that is served with it.
    issue(redirectUrl) {
      for (const [s, v] of states) if (now() - v.at > 3_600_000) states.delete(s);
      const s = randomBytes(24).toString('hex');
      states.set(s, { at: now(), redirectUrl });
      if (states.size > MAX_STATES) states.delete(states.keys().next().value);
      return s;
    },
    // The redirect_url the value was issued for, once per issued value (null: unknown, used or expired).
    consume(candidate) {
      if (typeof candidate !== 'string') return null;
      for (const [s, v] of states) {
        const a = Buffer.from(s);
        const b = Buffer.from(candidate);
        if (a.length === b.length && timingSafeEqual(a, b) && now() - v.at <= 3_600_000) {
          states.delete(s);
          return v.redirectUrl;
        }
      }
      return null;
    },
  };
}

export function setupPage(config, state, base = config.publicUrl) {
  const form = `https://github.com/organizations/${encodeURIComponent(config.org)}/settings/apps/new?state=${state}`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>clock: create the GitHub App</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem}code{background:#8882;padding:0 .25rem}</style>
<h1>Clock: create the GitHub App</h1>
<p>The clock has no GitHub App yet. One click sends the App's definition to GitHub, for the organization <code>${esc(config.org)}</code>
(name <code>${esc(config.appName)}</code>; permissions Actions: write, Contents: read, Metadata: read; no webhook, no event).
GitHub then asks you to confirm, comes back to <code>${esc(base)}/callback</code>, and you install the App on the accounts to serve.
Check that this address is the one you opened.</p>
<form action="${esc(form)}" method="post">
<input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest(config, base)))}">
<button type="submit">Create the GitHub App</button>
</form>
<p>You must be an owner of the organization. The whole flow takes under an hour. Nothing else of the clock is shown until the App exists.</p>
</html>
`;
}

// Writes the App file (mode 600). Only what the clock uses is kept: the secret of the client and of the webhook are dropped.
export function saveApp(config, conversion) {
  const { id, slug, pem } = conversion ?? {};
  if (!Number.isInteger(id) || typeof slug !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(slug) || typeof pem !== 'string' || !pem.includes('PRIVATE KEY')) {
    throw new Error('GitHub answered the manifest conversion without a usable App (id, slug, pem)');
  }
  const tmp = join(config.dataDir, 'app.json.tmp');
  writeFileSync(tmp, JSON.stringify({ id, slug, pem }), { mode: 0o600 });
  renameSync(tmp, join(config.dataDir, 'app.json'));
  return { id, slug, pem };
}

export const installUrl = (slug) => `https://github.com/apps/${slug}/installations/new`;

// No repository or workflow name here: counts only (the names are in the container's log and in the bodies of the -late and -uncovered checks).
export function statusPage(status) {
  const li = (items, f) => (items.length ? `<ul>${items.map((i) => `<li>${f(i)}</li>`).join('')}</ul>` : '<p>none</p>');
  const when = (t) => (t ? esc(t) : 'not yet');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>clock</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:50rem;margin:2rem auto;padding:0 1rem}code{background:#8882;padding:0 .25rem}</style>
<h1>Clock</h1>
<p>App: <code>${esc(status.app.slug ?? status.app.id)}</code> (id ${esc(status.app.id)}).${status.installUrl ? ` <a href="${esc(status.installUrl)}">Install it on an account</a>.` : ''}</p>
<h2>Last round</h2><p>Started ${when(status.lastTour?.at)}${status.lastTour ? `: ${esc(status.lastTour.dispatched)} dispatched, ${esc(status.lastTour.cancelled)} cancelled` : ''}. Discovery: ${when(status.discoveredAt)}.</p>
<h2>Accounts served</h2>${li(status.served, (a) => esc(a))}
<h2>Accounts ignored</h2>${li(status.ignored, (a) => `${esc(a.login)}: ${esc(a.reason)}`)}
<h2>Workflows</h2><p>${esc(status.covered)} covered, ${esc(status.uncovered)} not covered.</p>
<h2>Problems</h2><p>${esc(status.problems)}${status.problems ? ' (the names are in the log of the clock container and in the bodies of the <code>-late</code> and <code>-uncovered</code> checks)' : ''}</p>
</html>
`;
}
