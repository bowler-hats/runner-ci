// What reaches a log line, a ping body or a page: the clock's redaction (keys, tokens, JWTs, ping key in URLs), then the
// secrets of this stack by value (restic password, cloud keys), the credentials of a URL (`rest:https://user:pass@host`), and the
// names of repositories, which stand for a short hash: the repository is public, logs may be shared, and a private
// repository's name must not leave the host.
import { createHash } from 'node:crypto';
import { redact, createLogger } from '../clock/redact.mjs';

export const shortHash = (name) => createHash('sha256').update(String(name)).digest('hex').slice(0, 6);
export const tag = (name) => `repo-${shortHash(name)}`;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function createScrubber({ secrets = [], names = () => [] } = {}) {
  return (text) => {
    let out = redact(String(text));
    for (const s of secrets) if (s.length >= 4) out = out.split(s).join('[secret]');
    out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s@/]+@/gi, '$1[secret]@');
    // Longest names first (`org/name` before `name`); a name only where it is a whole word (not inside another word or path part).
    for (const n of [...names()].sort((a, b) => b.length - a.length)) {
      out = out.replace(new RegExp(`(?<![\\w.-])${escapeRe(n)}(?![\\w-])`, 'g'), tag(n));
    }
    return out;
  };
}

// The pinger of the stack: every body scrubbed like a log line, except the attachments alert (`names: true`), which keeps the
// repository names (a private e-mail, by decision) and loses only the secrets.
export function namedPinger(pinger, scrub, scrubSecrets) {
  return { ...pinger, ping: (slug, ok, body = '', { names = false } = {}) => pinger.ping(slug, ok, names ? scrubSecrets(body) : scrub(body)) };
}

export function createBackupLogger(scrub, write = (line) => process.stdout.write(line + '\n')) {
  return createLogger((line) => write(scrub(line)));
}
