// Nothing that works as a credential reaches a log, an HTTP response or an error message: private keys, GitHub tokens,
// JWTs, the Healthchecks ping key (in its URLs) and the one-time code of an App's creation, which gives its private key.
const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key]'],
  [/\bgh[pousr]_[A-Za-z0-9_]{16,}/g, '[token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{16,}/g, '[token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  [/(hc-ping\.com\/)[^/\s?]+/g, '$1[ping key]'],
  [/(Bearer\s+)\S+/gi, '$1[token]'],
  [/(app-manifests\/)[^/\s]+/g, '$1[code]'],
];

export function redact(text) {
  let out = String(text);
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

// Logger: one line per event, redacted, errors reduced to their message.
export function createLogger(write = (line) => process.stdout.write(line + '\n'), now = () => new Date()) {
  const line = (level, parts) =>
    write(redact(`${now().toISOString()} ${level} ${parts.map((p) => (p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`));
  return { info: (...p) => line('info', p), warn: (...p) => line('warn', p), error: (...p) => line('error', p) };
}
