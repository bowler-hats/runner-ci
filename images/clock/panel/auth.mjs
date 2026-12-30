// One password, one signed cookie. The signing key is derived from the password and a salt kept in the data volume: a wall
// screen stays signed in across restarts and updates, and a new password signs every screen out.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const YEAR = 365 * 86_400;
export const COOKIE = '__Host-panel';
const TRIES = 10;
const WINDOW = 10 * 60_000;

export function loadSalt(dir) {
  const file = join(dir, 'salt');
  try {
    const kept = readFileSync(file);
    if (kept.length === 16) return kept;
  } catch { /* first start */ }
  const salt = randomBytes(16);
  writeFileSync(file, salt, { mode: 0o600 });
  return salt;
}

export function createAuth({ password, salt, now = Date.now }) {
  const derive = (p) => scryptSync(p, salt, 32);
  const key = derive(password);
  const sign = (exp) => createHmac('sha256', key).update(`panel ${exp}`).digest('base64url');
  let failures = [];
  return {
    // 'ok', 'no' or 'wait' (too many wrong passwords in the last ten minutes, whoever sent them: a signed-in screen is not concerned).
    login(candidate) {
      failures = failures.filter((t) => now() - t < WINDOW);
      if (failures.length >= TRIES) return 'wait';
      if (typeof candidate === 'string' && candidate.length <= 1024 && timingSafeEqual(derive(candidate), key)) return 'ok';
      failures.push(now());
      return 'no';
    },
    // SameSite=Lax: GitHub sends the browser back to the panel after the App is installed, and no GET changes anything here.
    cookie() {
      const exp = Math.floor(now() / 1000) + YEAR;
      return `${COOKIE}=${exp}.${sign(exp)}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`;
    },
    check(header) {
      const m = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{10})\\.([A-Za-z0-9_-]{43})(?:;|$)`).exec(header ?? '');
      if (!m || Number(m[1]) * 1000 < now()) return false;
      return timingSafeEqual(Buffer.from(m[2]), Buffer.from(sign(m[1])));
    },
  };
}
