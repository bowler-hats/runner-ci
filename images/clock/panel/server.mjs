// HTTP side of the panel: /healthz, one password, the creation of the panel's GitHub App while there is none, then the
// board and its live stream. Pages are in French (the panel's users). Everything but /healthz and the login needs the
// cookie, and the cookie needs HTTPS: the panel is served behind a reverse proxy.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createStates, saveApp, installUrl, hostBase, manifest, esc } from '../app.mjs';
import { FILES } from './config.mjs';

const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  // style attributes are used by the board (a color, the width of a bar); no inline script, nothing from elsewhere.
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data:; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'",
};
const TEXT = 'text/plain; charset=utf-8';
const ASSETS = { '/': ['index.html', 'text/html; charset=utf-8'], '/panel.css': ['panel.css', 'text/css; charset=utf-8'], '/panel.js': ['panel.js', 'text/javascript; charset=utf-8'], '/live.js': ['live.js', 'text/javascript; charset=utf-8'] };
const SCREENS = 50;

const page = (title, body) => `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>:root{color-scheme:light dark}body{font:18px/1.5 system-ui,sans-serif;max-width:36rem;margin:12vh auto;padding:0 1.2rem;background:light-dark(#f3f7fb,#071b2f);color:light-dark(#0b2239,#e9f2fb)}h1{font-size:1.6rem}input,button{font:inherit;padding:.6rem .9rem;border-radius:.5rem;border:1px solid light-dark(#8aa0b6,#4d7294);background:light-dark(#fff,#0c2640);color:inherit}button{background:light-dark(#0a5a92,#7fd4ff);color:light-dark(#fff,#071b2f);border:0;cursor:pointer;font-weight:600}button.second{background:none;color:inherit;border:1px solid}form{margin:1.2rem 0;display:flex;gap:.7rem;flex-wrap:wrap}.bad{color:light-dark(#a8322a,#ff8f8f)}code{background:#8883;padding:0 .3rem;border-radius:.2rem}</style>
<h1>${esc(title)}</h1>${body}</html>
`;
const loginPage = (error) => page('Panneau de l’usine', `${error ? `<p class="bad" role="alert">${esc(error)}</p>` : ''}<form method="post" action="/login"><input type="password" name="password" aria-label="Mot de passe" autocomplete="current-password" autofocus required><button>Entrer</button></form>`);
function createPage(config, state, base) {
  const action = `https://github.com/organizations/${encodeURIComponent(config.org)}/settings/apps/new?state=${state}`;
  const plain = { ...manifest(config, base), setup_url: `${base}/` };
  const full = { ...plain, default_permissions: { ...plain.default_permissions, single_file: 'read' }, single_file_name: FILES[0], single_file_paths: FILES };
  const form = (m, label, cls = '') => `<form method="post" action="${esc(action)}"><input type="hidden" name="manifest" value="${esc(JSON.stringify(m))}"><button class="${cls}">${label}</button></form>`;
  return page('Créer l’appli GitHub du panneau', `<p>Le panneau lit l’organisation <code>${esc(config.org)}</code> avec sa propre appli, en lecture seule : travaux, contrôles, PR, tickets et runners. Parmi les fichiers des dépôts, elle ne lit que ceux-ci : ${FILES.map((f) => `<code>${esc(f)}</code>`).join(', ')}.</p>
${form(full, 'Créer l’appli')}<p>Si GitHub refuse à cause des fichiers, celle-ci marche aussi, sans la vue « Projets » :</p>${form(plain, 'Créer l’appli sans les fichiers', 'second')}`);
}
const installPage = (app) => page('Installer l’appli sur l’organisation', `<p>L’appli existe. Il reste à l’installer, sur tous les dépôts (« All repositories »).</p><form method="get" action="${esc(installUrl(app.slug))}"><button>Installer l’appli</button></form><p>Cette page passe au panneau dans la minute qui suit.</p><script src="/live.js"></script>`);

const startPage = () => page('Lecture de GitHub', '<p>Le panneau s’affiche dès que tout est lu, en moins d’une minute.</p><p id="why" class="bad" role="status"></p><script src="/live.js"></script>');

// ctx: { config, auth (null without a usable password), log, now, client, getApp(), startApp(app), stage() -> 'create' | 'install' | 'start' | 'ready', state() -> object | null, trouble() -> { text, until? } | null, healthy(), onScreen() }
export function createPanelServer(ctx) {
  const files = Object.fromEntries(Object.entries(ASSETS).map(([path, [name, type]]) => [path, { body: readFileSync(new URL(`./public/${name}`, import.meta.url)), type }]));
  const build = createHash('sha256').update(Object.values(files).map((f) => f.body.toString()).join('\0')).digest('hex').slice(0, 12);
  const states = createStates(ctx.now), screens = new Set();
  let creating = false;
  const send = (res, status, body, type = 'text/html; charset=utf-8', extra = {}) => { res.writeHead(status, { ...HEADERS, 'content-type': type, ...extra }); res.end(body); };
  const baseOf = (req) => hostBase(req.headers.host)?.replace(/^http:/, 'https:') ?? null;
  const frame = () => { const s = ctx.state(); return `data: ${JSON.stringify({ ...s, trouble: ctx.trouble(), now: new Date(ctx.now()).toISOString(), build })}\n\n`; };

  async function readBody(req) {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 4096) return null; }
    return new URLSearchParams(body);
  }
  async function login(req, res, base) {
    if (req.headers.origin && req.headers.origin !== 'null' && req.headers.origin !== base) return send(res, 403, 'origine refusée\n', TEXT);
    const form = await readBody(req);
    const answer = form ? ctx.auth.login(form.get('password') ?? '') : 'no';
    if (answer === 'ok') return send(res, 303, '', TEXT, { location: '/', 'set-cookie': ctx.auth.cookie() });
    if (answer === 'wait') return send(res, 429, loginPage('Trop d’essais. Réessayer dans dix minutes.'), undefined, { 'retry-after': '600' });
    return send(res, 401, loginPage('Mot de passe refusé.'));
  }
  // Comes back from GitHub with a one-time code. The state is bound to the address it was issued for.
  async function callback(url, res, base) {
    const code = url.searchParams.get('code') ?? '';
    if (ctx.getApp()) return send(res, 303, '', TEXT, { location: '/' });
    if (states.consume(url.searchParams.get('state')) !== `${base}/callback` || !/^[A-Za-z0-9_-]{8,128}$/.test(code)) return send(res, 400, page('Demande périmée', '<p>Rouvrir le panneau et recommencer la création.</p>'));
    if (creating) return send(res, 409, 'création en cours\n', TEXT);
    creating = true;
    try {
      const { data } = await ctx.client.request('POST', `/app-manifests/${encodeURIComponent(code)}/conversions`, { anonymous: true });
      const app = saveApp(ctx.config, data);
      ctx.log.info(`GitHub App ${app.slug} (id ${app.id}) created and saved`);
      ctx.startApp(app);
      return send(res, 303, '', TEXT, { location: installUrl(app.slug) });
    } catch (e) {
      ctx.log.error(`App creation: ${e.message}`);
      return send(res, 502, page('Création refusée', '<p>GitHub n’a pas créé l’appli ; sa raison est dans le journal du conteneur.</p><p>Revenir au <a href="/">panneau</a> et prendre <b>Créer l’appli sans les fichiers</b> : tout marche, sauf la vue « Projets ». Le droit de lire ces fichiers s’ajoute ensuite dans les réglages de l’appli.</p>'));
    } finally { creating = false; }
  }
  function events(req, res) {
    if (screens.size >= SCREENS) return send(res, 503, 'trop d’écrans\n', TEXT);
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n\n');
    res.write(frame());                  // without a state yet: only why there is none
    screens.add(res);
    res.on('close', () => screens.delete(res));
    res.on('error', () => screens.delete(res));
    ctx.onScreen();
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://panel'), read = req.method === 'GET' || req.method === 'HEAD';
      if (url.pathname === '/healthz' && read) return send(res, ctx.healthy() ? 200 : 503, ctx.healthy() ? 'ok\n' : 'no round for too long\n', TEXT);
      const base = baseOf(req);
      if (!base) return send(res, 400, 'bad Host header\n', TEXT);
      if (!read && !(req.method === 'POST' && url.pathname === '/login')) return send(res, 405, 'GET only\n', TEXT, { allow: 'GET, HEAD' });
      if (!ctx.auth) return send(res, 503, page('Mot de passe à définir', `<p>${ctx.config.passwordShort ? 'Le mot de passe est trop court : douze caractères au moins.' : 'Le panneau n’a pas encore de mot de passe.'} Dans Dockhand, remplir la variable <code>PANEL_PASSWORD</code> de la pile, puis la redéployer.</p>`));
      if (req.headers['x-forwarded-proto']?.split(',')[0].trim() !== 'https') return send(res, 403, page('Adresse à ouvrir en HTTPS', '<p>Le panneau s’ouvre par son adresse <code>https://</code>, derrière le proxy inverse.</p>'));
      if (url.pathname === '/login') return req.method === 'POST' ? await login(req, res, base) : send(res, 303, '', TEXT, { location: '/' });
      if (!ctx.auth.check(req.headers.cookie)) return url.pathname === '/' ? send(res, 200, loginPage()) : send(res, 401, 'mot de passe demandé\n', TEXT);
      if (url.pathname === '/callback') return await callback(url, res, base);
      if (url.pathname === '/events') return events(req, res);
      if (url.pathname === '/stage') return send(res, 200, JSON.stringify({ stage: ctx.stage(), build, trouble: ctx.trouble() }), 'application/json');
      if (url.pathname === '/' && ctx.stage() === 'create') return send(res, 200, createPage(ctx.config, states.issue(`${base}/callback`), base));
      if (url.pathname === '/' && ctx.stage() === 'install') return send(res, 200, installPage(ctx.getApp()));
      if (url.pathname === '/' && !ctx.state()) return send(res, 200, startPage());
      const f = files[url.pathname];
      return f ? send(res, 200, f.body, f.type) : send(res, 404, 'introuvable\n', TEXT);
    } catch (e) {
      ctx.log.error(`http: ${e.message}`);
      if (!res.headersSent) send(res, 500, 'erreur\n', TEXT); else res.end();
    }
  });
  return Object.assign(server, {
    screens: () => screens.size,
    // A screen too slow to take what it is sent is let go: it comes back by itself.
    publish() { const f = frame(); for (const s of screens) if (s.writableLength > 8_000_000) s.destroy(); else s.write(f); },
    release() { for (const s of screens) s.end(); },
  });
}
