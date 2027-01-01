// GitHub App authentication and a small REST client: no dependency (node:crypto signs the App's JWT, fetch calls the API).
// Errors name the request (method, path) and GitHub's own message, never a header, a token or the key.
import { createSign } from 'node:crypto';
import { redact } from './redact.mjs';

export const API = 'https://api.github.com';
const b64url = (data) => Buffer.from(data).toString('base64url');

// The App's JWT (RS256, valid 9 minutes, issued 60 seconds in the past against clock drift), signed with its private key.
export function appJwt({ id, pem }, nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: String(id) }));
  try {
    const signature = createSign('RSA-SHA256').update(`${head}.${body}`).sign(pem);
    return `${head}.${body}.${b64url(signature)}`;
  } catch {
    // The message of the crypto library is dropped: it must never carry anything of the key.
    throw new Error('cannot sign the App JWT: the private key is unreadable or not an RSA key');
  }
}

export class HttpError extends Error {
  constructor(method, path, status, detail) {
    super(`${method} ${path}: HTTP ${status}${detail ? ` ${detail}` : ''}`);
    this.status = status;
  }
}
// The API asks to wait longer than the client is willing to, or the primary limit is used up: the caller stops and resumes
// at `until` (epoch milliseconds).
export class RateLimited extends Error {
  constructor(method, path, until) {
    super(`${method} ${path}: rate limited until ${new Date(until).toISOString()}`);
    this.until = until;
  }
}

const MAX_ATTEMPTS = 5;
const MAX_INLINE_WAIT = 120_000;
// Size of the ETag cache, counted in characters (url + etag + text of every entry). The container has 128 MB, shared with
// the `node` of the healthcheck, so the cache keeps the raw text of the answers only (no parsed object, no copy) and only
// what is read again (the lists of workflows, the files of the scheduled ones). Measured with Node 22 (`heapUsed` after a
// garbage collection, minus the same run with an empty cache), 6000 repositories of 10 workflows, every file scheduled, the
// cache full: 4 M characters 4.3 MB (plain ASCII text) and 7.7 MB (text with characters outside Latin 1, which V8 stores on
// two bytes); 6 M characters 6.6 MB and 11.5 MB; 8 M characters 8.7 MB and 15.4 MB. The previous design, parsed lists and
// 20 M characters, 25 MB in ASCII. 6 M characters (about 2000 entries) keep a margin under 20 MB of heap in the worst case
// (`tests/clock-github.test.mjs` measures it again: 13 MB there, with heavier entries).
export const CACHE_LIMIT = 6_000_000;

// deps: fetch, sleep(ms) (abortable by the caller), now() in milliseconds.
export function createClient({ fetch: doFetch = globalThis.fetch, sleep, now = Date.now, base = API, log = { warn() {} }, cacheLimit = CACHE_LIMIT, userAgent = 'runner-ci-clock' }) {
  // ETag cache: one entry per GET url (never per token: the url is enough), holding the raw text of the answer (parsed again
  // at each hit), replaced in place, the least recently used one dropped when the total size passes the limit.
  const etags = new Map(); // url + raw -> { etag, text, size }
  let cacheSize = 0;
  const forget = (key) => {
    const old = etags.get(key);
    if (old) { cacheSize -= old.size; etags.delete(key); }
  };
  const remember = (key, etag, text) => {
    forget(key);
    const size = key.length + etag.length + text.length;
    if (size > cacheLimit) return; // alone it would empty the cache
    etags.set(key, { etag, text, size });
    cacheSize += size;
    for (const [k, v] of etags) {
      if (cacheSize <= cacheLimit || k === key) break;
      cacheSize -= v.size;
      etags.delete(k);
    }
  };

  // `cache`: true keeps the answer of a GET for a conditional request next time; a function keeps it only when it returns true
  // for the text of the answer (what is never read again is not worth the memory).
  // `retry: false` (a request that is not idempotent, the launch of a workflow): a network error, a timeout or a 5xx is
  // never retried here, the caller looks at the result and decides; a rate limit answer (nothing was done) still is.
  async function request(method, path, { token, jwt, body, raw = false, cache = false, anonymous = false, retry = true } = {}) {
    const url = base + path;
    for (let attempt = 1; ; attempt++) {
      const headers = {
        accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': userAgent,
      };
      if (!anonymous) headers.authorization = `Bearer ${token ?? jwt}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const key = `${url}|${raw}`;
      const cached = cache && method === 'GET' ? etags.get(key) : undefined;
      if (cached) headers['if-none-match'] = cached.etag;
      let res;
      try {
        res = await doFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
      } catch (e) {
        if (!retry || attempt >= MAX_ATTEMPTS) throw new Error(`${method} ${path}: network error after ${attempt} attempt${attempt > 1 ? 's' : ''} (${redact(e.cause?.code ?? e.name)})`);
        await sleep(backoff(attempt));
        continue;
      }
      if (res.status === 304 && cached) {
        etags.delete(key); // most recently used: last in line
        etags.set(key, cached);
        return { status: 200, data: raw ? cached.text : JSON.parse(cached.text), headers: res.headers };
      }
      if (res.status >= 500) {
        if (!retry || attempt >= MAX_ATTEMPTS) throw new HttpError(method, path, res.status);
        await sleep(backoff(attempt));
        continue;
      }
      if (res.status === 403 || res.status === 429) {
        const text = await res.text();
        const wait = rateLimitWait(res.headers, text, now());
        if (wait === null) throw new HttpError(method, path, res.status, message(text)); // a permission, not a limit
        if (wait > MAX_INLINE_WAIT || attempt >= MAX_ATTEMPTS) throw new RateLimited(method, path, now() + wait);
        log.warn(`${method} ${path}: rate limited, waiting ${Math.ceil(wait / 1000)} s`);
        await sleep(wait);
        continue;
      }
      if (res.status >= 400) throw new HttpError(method, path, res.status, message(await res.text()));
      const text = res.status === 204 ? '' : await res.text();
      let data = text;
      if (!raw && text) {
        try { data = JSON.parse(text); } catch { throw new Error(`${method} ${path}: HTTP ${res.status} with a body that is not JSON`); }
      }
      const etag = res.headers.get('etag');
      if (cache && method === 'GET') {
        if (etag && (cache === true || cache(text))) remember(key, etag, text);
        else forget(key); // no longer worth keeping, or no etag any more
      }
      return { status: res.status, data, headers: res.headers };
    }
  }

  // Every page of a list (`key`: property holding the items when the answer is an object).
  async function paginate(path, opts, key) {
    const items = [];
    for (let page = 1; page <= 50; page++) {
      const { data } = await request('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, opts);
      const list = key ? data[key] : data;
      items.push(...list);
      if (list.length < 100) break;
    }
    return items;
  }

  return { request, paginate, cacheStats: () => ({ entries: etags.size, size: cacheSize }) };
}

const backoff = (attempt) => Math.min(30_000, 1000 * 2 ** (attempt - 1));
const words = (...values) => values.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.slice(0, 2000)); // bounded before the patterns run
const message = (text) => {
  try {
    const { message: main, errors } = JSON.parse(text);
    // "Validation Failed" alone says nothing: the reason is in `errors`, sentences or { field, code, message }.
    const why = [errors ?? []].flat().slice(0, 5).map((e) => (typeof e === 'string' ? words(e) : words(e?.field, words(e?.message)[0] ?? e?.code)).join(' '));
    // Masked, then put on one line, then cut: a secret cut in two would escape the masks.
    return redact(words(...words(main), ...why).join('; ')).replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 400);
  } catch { return ''; }
};

// Milliseconds to wait when a 403 or 429 is a rate limit (retry-after, else the reset time of an exhausted primary limit,
// else a secondary limit named in the message), null when it is something else (a missing permission).
export function rateLimitWait(headers, bodyText, nowMs) {
  const retryAfter = headers.get('retry-after');
  if (retryAfter && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  if (headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(headers.get('x-ratelimit-reset'));
    return Number.isFinite(reset) && reset > 0 ? Math.max(1000, reset * 1000 - nowMs + 1000) : 60_000;
  }
  if (/rate limit|abuse/i.test(bodyText)) return 60_000;
  return null;
}

// Installation tokens (1 hour), kept in memory only and renewed five minutes before they expire.
export function createTokens({ client, app, now = Date.now }) {
  const tokens = new Map(); // installation id -> { token, expiresAt }
  const jwt = () => appJwt(app, now());
  return {
    jwt,
    async get(installationId) {
      const kept = tokens.get(installationId);
      if (kept && kept.expiresAt - now() > 5 * 60_000) return kept.token;
      const { data } = await client.request('POST', `/app/installations/${installationId}/access_tokens`, { jwt: jwt() });
      if (typeof data?.token !== 'string' || !data.expires_at) throw new Error(`POST /app/installations/${installationId}/access_tokens: no token in the answer`);
      tokens.set(installationId, { token: data.token, expiresAt: Date.parse(data.expires_at) });
      return data.token;
    },
    forget: (installationId) => tokens.delete(installationId),
  };
}
