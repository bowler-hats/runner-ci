// The two jobs of the backup: the nightly pass (copy, check, off-site, signals) and the monthly restore test. Each returns a
// summary without any repository name (a short hash stands for one) and sends its signals to Healthchecks.
import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { listRepositories, apiRefs, apiCounts } from './repos.mjs';
import { backupRun, cleanRemotes, copiedNames, missedAttachments } from './mirror.mjs';
import { checkRepository } from './verify.mjs';
import { tail } from './proc.mjs';
import { tag } from './scrub.mjs';
import { dayOf, monthOf, ATTEMPTS, RETRY_MS } from './schedule.mjs';

export const NO_OFFSITE = 'no off-site repository set';
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

// deps: config, app, client, tokens, state, persist(state), pinger, log, scrub (applied to every failure text), offsite, now,
// attempts (of a failing pass in one day, ATTEMPTS by default),
// copy(a) -> {code, out} (the copy of one repository: github-backup; replaced in tests).
export function createBackup(deps) {
  const { config, app, client, tokens, state, persist, pinger, log, offsite, scrub = (t) => t, now = () => new Date(), attempts = ATTEMPTS } = deps;
  const copy = deps.copy ?? ((a, signal) => backupRun(config, a, signal));
  const outDir = join(config.dumpDir, 'github');
  const restoreDir = join(config.dataDir, 'restore-test');
  let running = null; // 'pass' | 'restore-test' | null
  let names = []; // names of repositories known (full and short), for the scrubber

  // The key as a file for github-backup (it signs its own JWTs with openssl): /data/app.pem, mode 600, same place as the fallback.
  function keyFile() {
    const path = join(config.dataDir, 'app.pem');
    if (!existsSync(path) || readFileSync(path, 'utf8') !== app.pem) writeFileSync(path, app.pem, { mode: 0o600 });
    return path;
  }
  const knowNames = (repos) => { names = repos.flatMap((r) => [r.full_name, r.name]); };

  // Check of a repository against the API: refs and counts, read now, with the installation token.
  async function apiView(token, r) {
    const [heads, tags, counts] = await Promise.all([
      apiRefs({ client, token, fullName: r.full_name, kind: 'heads' }),
      apiRefs({ client, token, fullName: r.full_name, kind: 'tags' }),
      apiCounts({ client, token, fullName: r.full_name }),
    ]);
    return { heads, tags, counts };
  }

  async function nightly(signal) {
    running = 'pass';
    const started = now();
    const failures = []; // { repo: 'repo-ab12cd' | null, text }
    const fail = (repo, text) => failures.push({ repo, text: scrub(text) });
    let repos = [];
    let offsiteLine = '';
    let newlyMissed = 0;
    let scanned = null; // the missed attachments not reported yet, once the copy was read
    let missedTotal = 0;
    await pinger.ping(config.hcSlug, 'start');
    try {
      const listed = await listRepositories({ client, tokens, org: config.org });
      repos = listed.repos;
      knowNames(repos);
      if (!repos.length) fail(null, 'the installation sees no repository');
      const keyPath = keyFile();
      for (const [i, r] of repos.entries()) {
        if (signal?.aborted) throw new Error('stopping');
        const id = tag(r.full_name);
        const done = await copy({ org: config.org, name: r.name, appId: app.id, keyPath, installationId: listed.installationId, outDir }, signal);
        if (done.code !== 0) { fail(id, `github-backup exit ${done.code}: ${tail(done.out)}`); continue; }
        try {
          await cleanRemotes(config, outDir, config.org, r.name, signal);
          const token = await tokens.get(listed.installationId);
          const verdict = await checkRepository({ config, outDir, name: r.name, api: await apiView(token, r), signal });
          for (const p of verdict.problems) fail(id, p);
        } catch (e) {
          if (signal?.aborted) throw e;
          fail(id, `check failed: ${e.message}`);
        }
        log.info(`copied ${i + 1}/${repos.length}`);
      }
      // Attachments the tool could not fetch: each one reported once (a hash of repository, item and URL is remembered).
      const missed = new Set(repos.flatMap((r) => missedAttachments(outDir, r.name).map((m) => sha(`${r.full_name}/${m}`))));
      const fresh = [...missed].filter((h) => !state.reported.includes(h));
      scanned = fresh;
      missedTotal = missed.size;
      newlyMissed = fresh.length;
      // Off-site.
      if (config.offsite === 'external') offsiteLine = 'off-site copy is external: not verified by this stack';
      else if (!config.resticRepository) { offsiteLine = NO_OFFSITE; fail(null, NO_OFFSITE); }
      else {
        try {
          const { created } = await offsite.ensure(signal);
          await offsite.backup(config.dumpDir, signal);
          const snap = await offsite.latest(signal);
          offsiteLine = `restic${created ? ' (repository created)' : ''}: snapshot ${snap?.id ?? '?'} written`;
        } catch (e) {
          if (signal?.aborted) throw e;
          offsiteLine = 'restic: failed';
          fail(null, e.message);
        }
      }
    } catch (e) {
      if (signal?.aborted) { running = null; log.warn('pass interrupted: stopping'); return null; }
      fail(null, e.message);
    }
    const ok = failures.length === 0;
    // Attempt of the day: a failed pass is retried (schedule.mjs) and reported as failed only at the last attempt.
    const attempt = state.lastPassDay === dayOf(started) && state.retryAt ? (state.attempt ?? 1) + 1 : 1;
    const final = ok || attempt >= attempts;
    const summary = { at: started.toISOString(), seconds: Math.round((now() - started) / 1000), ok, attempt, repositories: repos.length, failures, offsite: offsiteLine, attachments: { newlyMissed, missed: missedTotal } };
    state.lastPassDay = dayOf(started);
    state.lastPass = summary;
    state.attempt = attempt;
    state.retryAt = final ? null : new Date(now().getTime() + RETRY_MS).toISOString();
    if (final && scanned) state.reported = [...new Set([...state.reported, ...scanned])];
    persist(state);
    const body = `repositories: ${repos.length}, failed: ${new Set(failures.map((f) => f.repo ?? 'pass')).size}\n${offsiteLine}\n${failures.map((f) => `${f.repo ?? 'pass'}: ${f.text}`).join('\n')}`.trim();
    for (const f of failures) log.error(`${f.repo ?? 'pass'}: ${f.text}`);
    if (!final) {
      log.warn(`pass failed (attempt ${attempt} of ${attempts}): tried again at ${state.retryAt}`);
      await pinger.ping(config.hcSlug, 'log', `attempt ${attempt} of ${attempts} failed, tried again at ${state.retryAt}\n${failures[0].text}\n${body}`);
      running = null;
      return summary;
    }
    log.info(`pass ${ok ? 'ok' : 'failed'}: ${repos.length} repositories in ${summary.seconds} s`);
    await pinger.ping(config.hcSlug, ok, ok ? body : `${failures[0].text}\n${body}`);
    // One failure signal per new missed attachment (count only), then a success once nothing new is missing.
    if (!scanned) { /* the pass stopped before the copy was read: nothing to say about attachments */ }
    else if (newlyMissed) await pinger.ping(`${config.hcSlug}-attachments`, false, `${newlyMissed} new attachment(s) not fetched, ${missedTotal} in all (fetching them needs more than an App token can do; GUIDE.md, section Backup)`);
    else await pinger.ping(`${config.hcSlug}-attachments`, true, `no new attachment missed, ${missedTotal} known`);
    running = null;
    return summary;
  }

  // Restore test: the latest snapshot of the restic repository (never the local dump), or, when the off-site copy is external,
  // the local dump (said so in the signal). Same checks as the pass, against the API as it is now.
  async function restoreTest(signal) {
    running = 'restore-test';
    const slug = `${config.hcSlug}-restore`;
    const started = now();
    const failures = [];
    let source = '';
    let checked = 0;
    await pinger.ping(slug, 'start');
    try {
      const listed = await listRepositories({ client, tokens, org: config.org });
      knowNames(listed.repos);
      let root;
      let snapshotTime = null;
      if (config.offsite === 'external' && !config.resticRepository) {
        source = 'local dump (the off-site copy is external and not verified by this stack)';
        root = outDir;
      } else if (!config.resticRepository) {
        throw new Error(NO_OFFSITE);
      } else {
        const snap = await offsite.latest(signal);
        if (!snap) throw new Error('the restic repository has no snapshot yet');
        snapshotTime = snap.time;
        await offsite.restore(restoreDir, signal);
        source = `restic snapshot ${snap.id} of ${snap.time.toISOString()}`;
        root = join(restoreDir, config.dumpDir, 'github');
      }
      const byName = new Map(listed.repos.map((r) => [r.name, r]));
      for (const r of listed.repos) {
        // A repository created after the snapshot cannot be in it.
        if (snapshotTime && new Date(r.created_at) > snapshotTime) continue;
        if (!copiedNames(root).includes(r.name) && (await apiRefs({ client, token: await tokens.get(listed.installationId), fullName: r.full_name, kind: 'heads' })).size) {
          failures.push({ repo: tag(r.full_name), text: 'not in the restored copy' });
        }
      }
      for (const name of copiedNames(root)) {
        const r = byName.get(name);
        if (!r) continue; // deleted, renamed or no longer visible since: nothing to compare with
        const token = await tokens.get(listed.installationId);
        const verdict = await checkRepository({ config, outDir: root, name, api: await apiView(token, r), signal });
        checked++;
        for (const p of verdict.problems) failures.push({ repo: tag(r.full_name), text: p });
      }
    } catch (e) {
      if (signal?.aborted) { running = null; log.warn('restore test interrupted: stopping'); return null; }
      failures.push({ repo: null, text: scrub(e.message) });
    } finally {
      if (config.resticRepository) rmSync(restoreDir, { recursive: true, force: true }); // emptied after, like before (the folder stays a mount point if it is one)
    }
    const ok = failures.length === 0;
    const summary = { at: started.toISOString(), seconds: Math.round((now() - started) / 1000), ok, source, checked, failures };
    state.lastRestoreMonth = monthOf(started);
    state.lastRestore = summary;
    persist(state);
    for (const f of failures) log.error(`restore test ${f.repo ?? ''}: ${f.text}`);
    log.info(`restore test ${ok ? 'ok' : 'failed'}: ${checked} repositories checked`);
    const body = `source: ${source}\nrepositories checked (git fsck --full, branches and tags, counts): ${checked}\n${failures.map((f) => `${f.repo ?? 'test'}: ${f.text}`).join('\n')}`.trim();
    await pinger.ping(slug, ok, ok ? body : `${failures[0].text}\n${body}`);
    running = null;
    return summary;
  }

  return {
    nightly,
    restoreTest,
    running: () => running,
    knownNames: () => names,
    status: () => ({ app: { id: app.id, slug: app.slug }, offsite: config.offsite, lastPass: state.lastPass, lastRestore: state.lastRestore, running, reported: state.reported.length }),
  };
}
