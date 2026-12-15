// HTTP side of the clock: /healthz for the container's healthcheck, the creation of the GitHub App while there is none
// (page, /callback), then a status page without any secret. Nothing here reads a request body.
import { createServer } from 'node:http';
import { setupPage, statusPage, createStates, saveApp, installUrl, baseFor } from './app.mjs';

const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", // no script, no form but the one to GitHub
};

// ctx: { config, log, now, getClock() -> clock|null, startClock(app), client, healthy() -> bool, pages? -> { setupPage, statusPage } (the backup stack brings its own) }
export function createHttpServer(ctx) {
  const states = createStates(ctx.now);
  const pages = ctx.pages ?? { setupPage, statusPage };
  let creating = false; // one callback at a time may create the App
  const send = (res, status, body, type = 'text/html; charset=utf-8', extra = {}) => {
    res.writeHead(status, { ...HEADERS, 'content-type': type, ...extra });
    res.end(body);
  };

  async function callback(url, req, res) {
    const code = url.searchParams.get('code') ?? '';
    if (ctx.getClock()) return send(res, 409, 'The GitHub App already exists.\n', 'text/plain; charset=utf-8');
    // The state is bound to the redirect_url served with it: the browser comes back to the address it was sent to, so the
    // address of this request (or CLOCK_PUBLIC_URL) must give the same redirect_url.
    const base = baseFor(ctx.config, req.headers.host);
    const served = states.consume(url.searchParams.get('state'));
    if (!base || served !== `${base}/callback` || !/^[A-Za-z0-9_-]{8,128}$/.test(code)) {
      return send(res, 400, 'Unknown or expired request: open the clock page again and restart the creation.\n', 'text/plain; charset=utf-8');
    }
    // No await between the check and the lock: a second callback (another state, another code) arriving while the first one
    // converts its manifest is refused, so that two Apps are never created and two loops never started.
    if (creating) return send(res, 409, 'The GitHub App is being created.\n', 'text/plain; charset=utf-8');
    creating = true;
    try {
      let conversion;
      try {
        conversion = (await ctx.client.request('POST', `/app-manifests/${encodeURIComponent(code)}/conversions`, { anonymous: true })).data;
      } catch (e) {
        ctx.log.error(`manifest conversion failed: ${e.message}`);
        return send(res, 502, 'GitHub refused the conversion of the manifest; restart the creation from the clock page.\n', 'text/plain; charset=utf-8');
      }
      let app;
      try {
        app = saveApp(ctx.config, conversion);
      } catch (e) {
        ctx.log.error(e.message);
        return send(res, 502, 'The App could not be saved; see the clock log.\n', 'text/plain; charset=utf-8');
      }
      ctx.log.info(`GitHub App ${app.slug} (id ${app.id}) created and saved`);
      ctx.startClock(app);
      return send(res, 302, '', 'text/plain; charset=utf-8', { location: installUrl(app.slug) });
    } finally {
      creating = false;
    }
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://clock');
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'GET only\n', 'text/plain; charset=utf-8', { allow: 'GET, HEAD' });
      const clock = ctx.getClock();
      if (url.pathname === '/healthz') {
        const ok = ctx.healthy();
        return send(res, ok ? 200 : 503, ok ? 'ok\n' : 'no round for too long\n', 'text/plain; charset=utf-8');
      }
      if (url.pathname === '/callback') return await callback(url, req, res);
      if (url.pathname === '/status.json' && clock) return send(res, 200, JSON.stringify(clock.status()), 'application/json');
      if (url.pathname === '/') {
        if (!clock) {
          const base = baseFor(ctx.config, req.headers.host);
          if (!base) return send(res, 400, 'The Host header of the request is not a host name or an IP address with an optional port.\n', 'text/plain; charset=utf-8');
          return send(res, 200, pages.setupPage(ctx.config, states.issue(`${base}/callback`), base));
        }
        return send(res, 200, pages.statusPage({ ...clock.status(), installUrl: clock.status().app.slug ? installUrl(clock.status().app.slug) : null }));
      }
      return send(res, 404, 'not found\n', 'text/plain; charset=utf-8');
    } catch (e) {
      ctx.log.error(`http: ${e.message}`);
      if (!res.headersSent) send(res, 500, 'error\n', 'text/plain; charset=utf-8');
    }
  });
}
