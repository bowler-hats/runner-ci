// Clock: the App's JWT, the REST client (retries, rate limits, no secret in an error) and the redaction. Fetch is simulated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify } from 'node:crypto';
import { appJwt, createClient, createTokens, HttpError, RateLimited, rateLimitWait, CACHE_LIMIT } from '../images/clock/github.mjs';
import { mentionsSchedule } from '../images/clock/workflow-yaml.mjs';
import v8 from 'node:v8';
import vm from 'node:vm';
import { redact, createLogger } from '../images/clock/redact.mjs';
import { KEYS } from './clock-fake.mjs';

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());
const res = (status, body = {}, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

test('JWT: RS256 signed with the key of the App, issued 60 s ago, valid under 10 minutes', () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  const jwt = appJwt({ id: 42, pem: KEYS.privateKey }, now);
  const [head, body, sig] = jwt.split('.');
  assert.deepEqual(decode(head), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(decode(body), { iat: now / 1000 - 60, exp: now / 1000 + 540, iss: '42' });
  assert.ok(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(KEYS.publicKey, Buffer.from(sig, 'base64url')));
});

test('JWT: an unreadable key fails without a trace of it in the message', () => {
  const secret = '-----BEGIN PRIVATE ' + 'KEY-----\nTOPSECRETTOPSECRET\n-----END PRIVATE KEY-----';
  assert.throws(() => appJwt({ id: 1, pem: secret }), (e) => /cannot sign/.test(e.message) && !e.message.includes('TOPSECRET'));
});

test('client: network errors and 5xx are retried with a growing wait, then reported without the token', async () => {
  const waits = [];
  let n = 0;
  const fetch = async () => { n++; if (n === 1) throw new TypeError('fetch failed'); if (n < 4) return res(502, 'bad gateway'); return res(200, { ok: true }); };
  const c = createClient({ fetch, sleep: async (ms) => waits.push(ms) });
  assert.deepEqual((await c.request('GET', '/x', { token: 'ghs_SECRETSECRETSECRET1' })).data, { ok: true });
  assert.deepEqual(waits, [1000, 2000, 4000]);
  const down = createClient({ fetch: async () => res(503, ''), sleep: async () => {} });
  await assert.rejects(down.request('GET', '/x', { token: 'ghs_SECRETSECRETSECRET1' }), (e) => e instanceof HttpError && e.status === 503 && !e.message.includes('ghs_'));
  const broken = createClient({ fetch: async () => { throw new Error('boom ghs_SECRETSECRETSECRET1'); }, sleep: async () => {} });
  await assert.rejects(broken.request('GET', '/x', { token: 't' }), (e) => /network error/.test(e.message) && !e.message.includes('ghs_'));
});

test('client: rate limits are waited out by retry-after, by x-ratelimit-reset, or given up when too long', async () => {
  const now = () => Date.parse('2026-12-11T10:00:00Z');
  const waits = [];
  let n = 0;
  const limited = (headers, text = '{"message":"API rate limit exceeded"}') => () => { n++; return n === 1 ? res(403, text, headers) : res(200, {}); };
  for (const [headers, expected] of [[{ 'retry-after': '7' }, 7000], [{ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now() / 1000 + 30) }, 31_000]]) {
    n = 0; waits.length = 0;
    const c = createClient({ fetch: limited(headers), sleep: async (ms) => waits.push(ms), now });
    await c.request('GET', '/x', { token: 't' });
    assert.deepEqual(waits, [expected], JSON.stringify(headers));
  }
  n = 0; waits.length = 0;
  await createClient({ fetch: async () => (n++ ? res(200, {}) : res(429, '{"message":"You have exceeded a secondary rate limit"}')), sleep: async (ms) => waits.push(ms), now }).request('GET', '/x', { token: 't' });
  assert.deepEqual(waits, [60_000], '429 without header, secondary limit named in the message');
  const far = createClient({ fetch: async () => res(403, '{}', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now() / 1000 + 3000) }), sleep: async () => assert.fail('no inline wait'), now });
  await assert.rejects(far.request('GET', '/x', { token: 't' }), (e) => e instanceof RateLimited && e.until === now() + 3_001_000);
  // A plain 403 (permission) is not a rate limit: no retry.
  let calls = 0;
  const invalid = createClient({ fetch: async () => res(422, JSON.stringify({ message: 'Validation Failed', errors: ['plain', { field: 'name', code: 'taken' }, { message: 'Path is required ghs_SECRETSECRETSECRET1' }, null, 3] })), sleep: async () => {} });
  await assert.rejects(invalid.request('POST', '/z', { token: 't' }), (e) => /422 Validation Failed; plain; name taken; Path is required/.test(e.message) && !e.message.includes('ghs_'));
  const said = async (body) => createClient({ fetch: async () => res(422, JSON.stringify(body)), sleep: async () => {} }).request('POST', '/z', { token: 't' }).then(() => assert.fail(), (e) => e.message.replace('POST /z: HTTP 422', '').trim());
  assert.equal(await said({ message: 'No', errors: 'a sentence' }), 'No; a sentence', 'errors as a text');
  assert.equal(await said({ message: 'No', errors: { field: 'f', message: '', code: 'invalid' } }), 'No; f invalid', 'errors as an object, the code when the message is empty');
  assert.equal(await said({ errors: [{ message: { a: 1 }, code: 'only' }] }), 'only', 'no empty part');
  assert.equal(await said({ message: 'a\n2026-12-31T00:00:00Z info forged\u001b[31m' }), 'a 2026-12-31T00:00:00Z info forged [31m', 'one line, no control character');
  assert.equal(await said({ message: 'm', errors: ['1', '2', '3', '4', '5', '6'] }), 'm; 1; 2; 3; 4; 5');
  assert.equal((await said({ message: 'x '.repeat(900) })).length, 399, 'cut at 400');
  assert.ok(!(await said({ message: `${'x'.repeat(389)} ghp_${'S'.repeat(36)}` })).includes('ghp_'), 'masked before the cut');
  const before = performance.now(); await said({ message: '-eyJ'.repeat(20_000) }); assert.ok(performance.now() - before < 1000, 'a hostile text does not hold the clock');
  assert.equal(redact('POST /app-manifests/ONETIMECODE1/conversions: HTTP 503'), 'POST /app-manifests/[code]/conversions: HTTP 503');
  const denied = createClient({ fetch: async () => { calls++; return res(403, '{"message":"Resource not accessible by integration"}'); }, sleep: async () => assert.fail('no wait') });
  await assert.rejects(denied.request('POST', '/y', { token: 't' }), (e) => e instanceof HttpError && e.status === 403 && /not accessible/.test(e.message));
  assert.equal(calls, 1);
  assert.equal(rateLimitWait(new Headers(), 'nope', 0), null);
});

test('client: pagination follows pages of 100, conditional requests reuse the body on 304', async () => {
  const pages = [];
  const fetch = async (url) => {
    const p = Number(new URL(url).searchParams.get('page'));
    pages.push(p);
    return res(200, { items: Array.from({ length: p < 3 ? 100 : 5 }, (_, i) => ({ p, i })) });
  };
  const items = await createClient({ fetch, sleep: async () => {} }).paginate('/list', { token: 't' }, 'items');
  assert.equal(items.length, 205);
  assert.deepEqual(pages, [1, 2, 3]);
  let seen;
  const cached = createClient({ sleep: async () => {}, fetch: async (url, init) => { seen = init.headers['if-none-match']; return seen ? new Response(null, { status: 304 }) : res(200, { a: 1 }, { etag: '"e1"' }); } });
  await cached.request('GET', '/c', { token: 't', cache: true });
  assert.deepEqual((await cached.request('GET', '/c', { token: 't', cache: true })).data, { a: 1 });
  assert.equal(seen, '"e1"');
});

test('installation tokens: kept in memory, renewed five minutes before they expire', async () => {
  let now = Date.parse('2026-12-11T10:00:00Z');
  let issued = 0;
  const client = createClient({ sleep: async () => {}, fetch: async (url, init) => {
    assert.match(init.headers.authorization, /^Bearer eyJ/, 'the App JWT asks for a token');
    return res(201, { token: `ghs_token${++issued}`, expires_at: new Date(now + 3_600_000).toISOString() });
  } });
  const tokens = createTokens({ client, app: { id: 1, pem: KEYS.privateKey }, now: () => now });
  assert.equal(await tokens.get(7), 'ghs_token1');
  now += 54 * 60_000;
  assert.equal(await tokens.get(7), 'ghs_token1', 'still valid for more than 5 minutes');
  now += 2 * 60_000;
  assert.equal(await tokens.get(7), 'ghs_token2', 'renewed before the hour is up');
  assert.equal(await tokens.get(8), 'ghs_token3', 'one token per installation');
});

test('redaction: keys, tokens, JWTs and the Healthchecks key never reach a log', () => {
  const lines = [];
  const log = createLogger((l) => lines.push(l));
  const jwt = appJwt({ id: 1, pem: KEYS.privateKey });
  log.info('key', KEYS.privateKey, 'token ghs_abcdefghijklmnopqrstuv', 'jwt', jwt, 'url https://hc-ping.com/SECRETKEY123/clock?create=1', 'Authorization: Bearer abc.def', new Error('github_pat_11AAAAAAAAAAAAAAAAAAAA'));
  const text = lines.join('\n');
  for (const secret of ['BEGIN PRIVATE KEY', 'ghs_abcdef', jwt.slice(0, 30), 'SECRETKEY123', 'github_pat_11', 'abc.def']) assert.ok(!text.includes(secret), secret);
  assert.equal(redact('plain text'), 'plain text');
});

test('etag cache (C4): keyed by the url, the entry replaced when the token changes, the size bounded', async () => {
  let token = 0;
  const fetch = async (url, init) => (init.headers['if-none-match'] ? new Response(null, { status: 304 }) : res(200, { url, payload: 'x'.repeat(1000) }, { etag: '"e"' }));
  const c = createClient({ fetch, sleep: async () => {} });
  const urls = ['/repos/a/b/actions/workflows', '/repos/a/b/contents/w1.yml', '/repos/a/c/actions/workflows'];
  // Twenty renewals of the installation token (one per hour: a day): each discovery reads the same urls with a new token.
  for (let hour = 0; hour < 20; hour++) {
    token++;
    for (const u of urls) await c.request('GET', u, { token: `ghs_token${token}`, cache: true });
  }
  assert.equal(c.cacheStats().entries, urls.length, 'one entry per url, not one per token');
  assert.ok(c.cacheStats().size < 4000, 'and not a copy of each body per token');
  // The same url with a raw body is another entry.
  await c.request('GET', urls[1], { token: 't', cache: true, raw: true });
  assert.equal(c.cacheStats().entries, urls.length + 1);
  // The total size is bounded: the least recently used entries give way.
  const small = createClient({ fetch, sleep: async () => {}, cacheLimit: 3500 });
  for (let i = 0; i < 20; i++) await small.request('GET', `/repos/a/r${i}/actions/workflows`, { token: 't', cache: true });
  assert.ok(small.cacheStats().size <= 3500 && small.cacheStats().entries <= 3, JSON.stringify(small.cacheStats()));
  // A changed list (200 although a validator was sent) replaces the entry in place: its size is not counted twice.
  let version = 0;
  const changing = createClient({ fetch: async () => res(200, { v: ++version, payload: 'y'.repeat(500) }, { etag: `"v${version}"` }), sleep: async () => {} });
  for (let i = 0; i < 30; i++) await changing.request('GET', '/repos/a/b/actions/workflows', { token: `t${i}`, cache: true });
  assert.equal(changing.cacheStats().entries, 1);
  assert.ok(changing.cacheStats().size < 600, `size ${changing.cacheStats().size}: the replaced bodies are not counted any more`);
  // A 304 answers from the cache with the token of that moment (the entry is the url's, whoever asks).
  const r = await c.request('GET', urls[0], { token: 'ghs_other', cache: true });
  assert.equal(r.data.url, `https://api.github.com${urls[0]}`);
});

test('etag cache (N1): raw text only, counted with its key and validator, and only what is read again', async () => {
  const text = JSON.stringify({ total_count: 1, workflows: [{ id: 1, path: '.github/workflows/a.yml' }] });
  const c = createClient({ fetch: async (url, init) => (init.headers['if-none-match'] ? new Response(null, { status: 304 }) : res(200, text, { etag: '"abc"' })), sleep: async () => {} });
  const path = '/repos/a/b/actions/workflows';
  const first = await c.request('GET', path, { token: 't', cache: true });
  const second = await c.request('GET', path, { token: 't', cache: true });
  assert.deepEqual(second.data, first.data, 'a hit gives the same parsed answer');
  assert.notEqual(second.data, first.data, 'each answer is parsed again: no object is kept');
  assert.equal(c.cacheStats().size, `https://api.github.com${path}|false`.length + '"abc"'.length + text.length, 'size = key + validator + text, no second copy');

  // A file is kept only when the caller says so for its text: an unscheduled workflow is never read from the cache.
  let sent = [];
  const files = { 'scheduled.yml': 'on:\n  schedule:\n    - cron: "0 1 * * *"\n', 'plain.yml': 'on: push\n' };
  const f = createClient({ sleep: async () => {}, fetch: async (url, init) => { sent.push(init.headers['if-none-match']); return init.headers['if-none-match'] ? new Response(null, { status: 304 }) : res(200, files[url.split('/').pop()], { etag: '"f"' }); } });
  for (const name of Object.keys(files)) for (let i = 0; i < 2; i++) await f.request('GET', `/repos/a/b/contents/${name}`, { token: 't', raw: true, cache: mentionsSchedule });
  assert.equal(f.cacheStats().entries, 1, 'only the scheduled file is kept');
  assert.deepEqual(sent, [undefined, '"f"', undefined, undefined], 'the plain file is fetched in full each time');
  // A file that is no longer scheduled leaves the cache at once.
  files['scheduled.yml'] = 'on: push\n';
  sent = [];
  const g = createClient({ sleep: async () => {}, fetch: async (url, init) => { const etag = init.headers['if-none-match']; return etag === '"1"' ? res(200, files['scheduled.yml'], { etag: '"2"' }) : res(200, 'on:\n  schedule:\n', { etag: '"1"' }); } });
  await g.request('GET', '/repos/a/b/contents/x.yml', { token: 't', raw: true, cache: mentionsSchedule });
  assert.equal(g.cacheStats().entries, 1);
  await g.request('GET', '/repos/a/b/contents/x.yml', { token: 't', raw: true, cache: mentionsSchedule });
  assert.deepEqual(g.cacheStats(), { entries: 0, size: 0 });
  // An entry bigger than the whole cache is not kept (it would empty it for nothing).
  const tiny = createClient({ sleep: async () => {}, cacheLimit: 100, fetch: async () => res(200, 'z'.repeat(500), { etag: '"z"' }) });
  await tiny.request('GET', '/big', { token: 't', raw: true, cache: true });
  assert.deepEqual(tiny.cacheStats(), { entries: 0, size: 0 });
});

test('etag cache (N1): full, at its limit, it holds under 20 MB of heap in the worst case (measured, see CACHE_LIMIT)', () => {
  assert.ok(CACHE_LIMIT <= 6_000_000, `CACHE_LIMIT ${CACHE_LIMIT}: measured at 11.5 MB for 6 M characters in the worst case, 20 M would not fit`);
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const stub = AbortSignal.timeout; // the 30 s signals of the requests pile up in a tight loop and are not the cache
  AbortSignal.timeout = () => undefined;
  const fill = async (limit) => {
    let n = 0;
    // The worst case: files with a character outside Latin 1 (V8 stores such a string on two bytes), each of its own text.
    const fetch = async (url) => res(200, `# \u4e2d \u0153 ${n}\non:\n  schedule:\n${'    - cron: "0 1 * * *"\n'.repeat(80)}`, { etag: `"${n++}"` });
    const c = createClient({ fetch, sleep: async () => {}, cacheLimit: limit });
    for (let i = 0; i < 6000; i++) await c.request('GET', `/repos/o/r${i}/contents/w.yml`, { token: 't', raw: true, cache: mentionsSchedule });
    gc();
    return { c, heap: process.memoryUsage().heapUsed };
  };
  return (async () => {
    try {
      const empty = await fill(1);
      const full = await fill(CACHE_LIMIT);
      const stats = full.c.cacheStats();
      assert.ok(stats.size <= CACHE_LIMIT && stats.size > CACHE_LIMIT * 0.95, `the cache is full: ${JSON.stringify(stats)}`);
      const mb = (full.heap - empty.heap) / 1e6;
      assert.ok(mb < 20, `${mb.toFixed(1)} MB of heap for the full cache`);
    } finally {
      AbortSignal.timeout = stub;
    }
  })();
});

test('workflow-yaml (N1): mentionsSchedule is a superset of what readTriggers calls a schedule', () => {
  for (const yaml of ['on:\n  schedule:\n    - cron: "0 0 * * *"\n', 'on: {"schedule": [{cron: "0 0 * * *"}]}\n', "on:\n  'schedule':\n    - cron: '0 0 * * *'\n", 'on: [schedule]\n']) {
    assert.equal(mentionsSchedule(yaml), true, yaml);
  }
  for (const yaml of ['on: push\n', 'on:\n  push:\n  workflow_dispatch:\n', 'name: scheduled\non: push\n']) assert.equal(mentionsSchedule(yaml), false, yaml);
});

test('client (M1): a request that must not be repeated is not retried on a network error, a timeout or a 5xx; a rate limit still waits', async () => {
  for (const failure of [() => { throw new TypeError('fetch failed'); }, () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; }, () => res(502, 'bad gateway'), () => res(503, '{}')]) {
    let calls = 0;
    const waits = [];
    const c = createClient({ fetch: async () => { calls++; return failure(); }, sleep: async (ms) => waits.push(ms) });
    await assert.rejects(c.request('POST', '/repos/o/r/actions/workflows/1/dispatches', { token: 't', body: { ref: 'main' }, retry: false }), /dispatches/);
    assert.equal(calls, 1, 'one request');
    assert.deepEqual(waits, [], 'no backoff');
  }
  let n = 0;
  const waits = [];
  const c = createClient({ fetch: async () => (++n === 1 ? res(403, '{"message":"API rate limit exceeded"}', { 'retry-after': '2' }) : new Response(null, { status: 204 })), sleep: async (ms) => waits.push(ms) });
  await c.request('POST', '/x', { token: 't', body: {}, retry: false });
  assert.deepEqual([n, waits], [2, [2000]], 'a rate limit answer means nothing was done: waited and repeated');
  // Reads keep their retries.
  let m = 0;
  const reader = createClient({ fetch: async () => (++m < 3 ? res(502, 'x') : res(200, {})), sleep: async () => {} });
  await reader.request('GET', '/x', { token: 't' });
  assert.equal(m, 3);
});
