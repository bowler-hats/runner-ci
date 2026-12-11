// Healthchecks.io signals by slug URL with auto-provisioning (https://healthchecks.io/docs/autoprovisioning/ and
// /docs/slug_urls/): https://hc-ping.com/<ping key>/<slug>[/fail]?create=1, the body (up to 100 kB) is kept with the ping.
// A ping never fails the clock: a monitoring outage must not stop the launches. The ping key is a secret: it is in every URL,
// so no message here names a URL.
export const HC = 'https://hc-ping.com';
const MAX_BODY = 90_000;

// `ok`: true (success), false (failure), 'start' (the run begins: Healthchecks times it) or 'log' (a message that does not
// change the check's status).
export function pingUrl(key, slug, ok) {
  return `${HC}/${encodeURIComponent(key)}/${encodeURIComponent(slug)}${ok === 'start' || ok === 'log' ? `/${ok}` : ok ? '' : '/fail'}?create=1`;
}

export function createPinger({ key, fetch: doFetch = globalThis.fetch, sleep, log }) {
  return {
    enabled: Boolean(key),
    // Returns true when the signal was recorded (HTTP 200 or 201).
    async ping(slug, ok, body = '') {
      if (!key) return false;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await doFetch(pingUrl(key, slug, ok), { method: 'POST', body: body.slice(0, MAX_BODY), headers: { 'content-type': 'text/plain; charset=utf-8' }, signal: AbortSignal.timeout(10_000) });
          await res.arrayBuffer?.();
          if (res.status === 200 || res.status === 201) return true;
          if (res.status < 500 && res.status !== 429) { log.warn(`Healthchecks refused the ${slug} signal (HTTP ${res.status})`); return false; }
        } catch { /* network error: retried */ }
        if (attempt < 3) {
          try { await sleep(2000 * attempt); } catch { return false; } // stopping
        }
      }
      log.warn(`Healthchecks signal ${slug} not delivered`);
      return false;
    },
  };
}
