#!/usr/bin/env node
// `.env` of the deploy branch, made from a release's env.example: every recommended value (a "# NAME=value" line) becomes
// an active line, so that Dockhand, which reads the `.env` next to the compose, offers each variable as a field (its
// Populate button) and keeps following the file for a value left unchanged. IMAGE_RUNNER and IMAGE_EGRESS stay commented:
// set, they would replace the images pinned by the compose (rollback only). No secret: PAT_1 stays empty. The clock stack's
// env.example ("# runner-ci clock stack:") is made the same way, with its own header (IMAGE_CLOCK stays commented too).
// Usage: node tools/dotenv.mjs <env.example> > .env
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const KEEP_COMMENTED = new Set(['IMAGE_RUNNER', 'IMAGE_EGRESS', 'IMAGE_CLOCK']);
export const HEADER =
  '# runner-ci stack, read by Dockhand next to the compose (deploy branch, written by the CI): each value is the recommended one.\n' +
  '# Set PAT_1 (as a secret) and ORG_1 or REPO_1; change another value only to depart from it. IMAGE_* stay commented: rollback only.';
export const CLOCK_HEADER =
  '# runner-ci clock stack, read by Dockhand next to the compose (deploy branch, folder clock/, written by the CI): each value is the recommended one.\n' +
  '# Set CLOCK_ORG, and CLOCK_HC_PING_KEY (a secret in Dockhand; optional: empty means no monitoring); change another value only to depart from it. IMAGE_* stay commented: rollback only.';

export function dotenv(text) {
  const lines = text.split('\n');
  const kind = /^# runner-ci (clock )?stack:/.exec(lines[0] ?? '');
  if (!kind) throw new Error('env.example: "# runner-ci stack:" (or "# runner-ci clock stack:") header expected on line 1');
  lines[0] = kind[1] ? CLOCK_HEADER : HEADER;
  return lines
    .map((l) => {
      const m = /^# ([A-Z][A-Z0-9_]*)=(.*)$/.exec(l);
      return m && !KEEP_COMMENTED.has(m[1]) ? `${m[1]}=${m[2]}` : l;
    })
    .join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node tools/dotenv.mjs <env.example> > .env');
    process.exit(2);
  }
  process.stdout.write(dotenv(readFileSync(file, 'utf8')));
}
