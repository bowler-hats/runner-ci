// The off-site copy: a restic repository (any backend restic knows that needs no program this image lacks: a folder, rest:, s3:...).
// Encrypted with RESTIC_PASSWORD, which comes from the environment only. Never `forget` nor `prune`: an append-only or
// object-locked destination must work, and pruning is a rare gesture of the maintainer's (GUIDE.md, section Backup).
import { rmSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { run, tail } from './proc.mjs';

export const RESTIC = '/usr/local/bin/restic';
export const HOST = 'runner-ci-backup'; // fixed: the container's own host name changes with each container
// Exit codes of restic 0.17 and later: 10 no repository at that place, 11 cannot lock, 12 wrong password.
const NO_REPOSITORY = 10;

export function createOffsite({ config, extraEnv = process.env, exec = run }) {
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: config.dataDir,
    TMPDIR: '/tmp',
    RESTIC_CACHE_DIR: join(config.dataDir, '.cache', 'restic'),
    ...Object.fromEntries(Object.entries(extraEnv).filter(([k]) => /^(RESTIC_|AWS_)/.test(k))), // repository, password, cloud keys
  };
  const restic = (args, signal) => exec(RESTIC, args, { env, signal, timeoutMs: 12 * 3_600_000 });
  const tags = ['--host', HOST, '--tag', config.org];
  return {
    // Creates the repository when there is none (exit 10 of `cat config`); anything else wrong (password, network) is a failure.
    async ensure(signal) {
      const r = await restic(['cat', 'config', '--no-lock', '--quiet'], signal);
      if (r.code === 0) return { created: false };
      if (r.code !== NO_REPOSITORY) throw new Error(`cannot open the restic repository (exit ${r.code}: ${tail(r.out, 2)})`);
      const init = await restic(['init', '--quiet'], signal);
      if (init.code !== 0) throw new Error(`cannot create the restic repository (exit ${init.code}: ${tail(init.out, 2)})`);
      return { created: true };
    },
    async backup(dumpDir, signal) {
      const r = await restic(['backup', dumpDir, ...tags, '--quiet'], signal);
      if (r.code !== 0) throw new Error(`restic backup failed (exit ${r.code}: ${tail(r.out, 2)})`);
      return tail(r.out, 1);
    },
    // Latest snapshot of this host and organization: { id, time } or null.
    async latest(signal) {
      const r = await restic(['snapshots', '--latest', '1', '--json', '--no-lock', ...tags], signal);
      if (r.code !== 0) throw new Error(`restic snapshots failed (exit ${r.code}: ${tail(r.out, 2)})`);
      const list = JSON.parse(r.out.slice(r.out.indexOf('[')));
      const s = list.at(-1);
      return s ? { id: s.short_id ?? s.id.slice(0, 8), time: new Date(s.time) } : null;
    },
    // Restores the latest snapshot into `target` (emptied first). Read-only on the repository (no lock).
    async restore(target, signal) {
      emptyDir(target);
      const r = await restic(['restore', 'latest', '--target', target, '--no-lock', '--quiet', ...tags], signal);
      if (r.code !== 0) throw new Error(`restic restore failed (exit ${r.code}: ${tail(r.out, 2)})`);
    },
  };
}

// Empties a folder of the data volume (the folder stays: it may be a mount point).
export function emptyDir(dir) {
  mkdirSync(dir, { recursive: true });
  for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true });
}
