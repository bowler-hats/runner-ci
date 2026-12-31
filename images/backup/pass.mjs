// The two jobs of the backup: the nightly pass (copy, check, off-site, signals) and the monthly restore test. Each returns a
// summary without any repository name (a short hash stands for one) and sends its signals to Healthchecks.
import { writeFileSync, readFileSync, existsSync, rmSync, renameSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { listRepositories, apiRefs, apiItems } from './repos.mjs';
import { backupRun, cleanRemotes, copiedNames, repoDir, missedAttachments, skippedData, gitFailureText, missingLfs } from './mirror.mjs';
import { writableProblem } from './folders.mjs';
import { checkRepository, checkMirror } from './verify.mjs';
import { loadSeen, saveSeen, compareSeen, countGone } from './gone.mjs';
import { SETTINGS, ORG_RULESETS, readConfiguration, writeSettings, writeOrganizationRulesets, checkConfiguration } from './configuration.mjs';
import { tail } from './proc.mjs';
import { tag } from './scrub.mjs';
import { dayOf, ATTEMPTS, RETRY_MS } from './schedule.mjs';

export const NO_OFFSITE = 'no off-site repository set';
// Room for the names in the attachments alert: below the body Healthchecks keeps (clock/healthchecks.mjs, MAX_BODY 90 000).
export const ATTACHMENT_BODY = 80_000;
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
// What the pass checked each repository's copy against (GitHub's branches, tags and items at that moment), kept in the copy
// itself: the restore test compares a restored copy with it, not with GitHub as it is later, where a branch merged or deleted
// since the copy would read as a difference. Removed when a pass starts and written once it has gone through every
// repository, before the off-site copy: a pass stopped half-way leaves none, and a snapshot holds the record of its own copy.
export const RECORD = 'checked.json';
export const toRecord = (r, view) => ({ fullName: r.full_name, heads: [...view.heads], tags: [...view.tags], issues: [...view.items.issues], pulls: [...view.items.pulls], releases: [...view.items.releases], assets: view.items.assets });
export const fromRecord = (r) => ({ heads: new Map(r.heads), tags: new Map(r.tags), items: { issues: new Set(r.issues), pulls: new Set(r.pulls), releases: new Set(r.releases), assets: r.assets } });
export function readRecord(root) {
  try {
    const r = JSON.parse(readFileSync(join(root, RECORD), 'utf8'));
    return r && typeof r.repositories === 'object' && r.repositories ? r : null;
  } catch { return null; }
}

// deps: config, app, client, tokens, state, persist(state), pinger, log, scrub (applied to every failure text), offsite, now,
// attempts (of a failing pass, ATTEMPTS by default),
// copy(a) -> {code, out, gitFailures} (the copy of one repository: github-backup; replaced in tests).
// pinger.ping(slug, ok, body, { names }) scrubs the body; `names: true` keeps the repository names (the attachments alert only).
export function createBackup(deps) {
  const { config, app, client, tokens, state, persist, pinger, log, offsite, scrub = (t) => t, now = () => new Date(), attempts = ATTEMPTS } = deps;
  const copy = deps.copy ?? ((a, signal) => backupRun(config, a, signal));
  const outDir = join(config.dumpDir, 'github');
  const restoreDir = join(config.dataDir, 'restore-test');
  let running = null; // 'pass' | 'restore-test' | null
  let seen = loadSeen(config.dataDir); // what the last good check of each repository saw, and what disappeared since (gone.mjs)
  let names = []; // names of repositories known (full and short), for the scrubber

  // The key as a file for github-backup (it signs its own JWTs with openssl): /data/app.pem, mode 600, same place as the fallback.
  function keyFile() {
    const path = join(config.dataDir, 'app.pem');
    if (!existsSync(path) || readFileSync(path, 'utf8') !== app.pem) writeFileSync(path, app.pem, { mode: 0o600 });
    return path;
  }
  // The names listed, and those the copy holds (a repository removed or renamed since keeps its folder): known before any list.
  const knowNames = (repos) => {
    names = [...new Set([...repos.flatMap((r) => [r.full_name, r.name]), ...copiedNames(outDir).flatMap((n) => [`${config.org}/${n}`, n])])];
  };

  // Check of a repository against the API: refs and items, read now, with the installation token.
  async function apiView(token, r) {
    const [heads, tags, items] = await Promise.all([
      apiRefs({ client, token, fullName: r.full_name, kind: 'heads' }),
      apiRefs({ client, token, fullName: r.full_name, kind: 'tags' }),
      apiItems({ client, token, repo: r }),
    ]);
    return { heads, tags, items };
  }

  // The remotes of every mirror of the copy, without a token, and the locks a killed git left: after a run stopped hard
  // (container killed), before the next one. Runs when no git of the stack does: at start, before the loop, and at a pass's head.
  async function tidy() {
    knowNames([]);
    for (const name of copiedNames(outDir)) {
      try { await cleanRemotes(config, outDir, config.org, name, undefined, { stale: true }); } catch (e) { log.warn(`tidy: ${scrub(e.message)}`); }
    }
  }
  const addKept = (total, kept) => { for (const [k, n] of Object.entries(kept ?? {})) total[k] = (total[k] ?? 0) + n; };
  const lfsLine = (n) => (n ? `LFS objects GitHub no longer has (not in the copy either): ${n}` : '');
  const unreadLine = (unread) => (Object.keys(unread).length ? `settings GitHub does not show to the App: ${Object.entries(unread).map(([k, n]) => `${k} (${n} repositories)`).join(', ')}` : '');
  const keptLine = (kept) => (Object.keys(kept).length ? `kept in the copy, no longer on GitHub: ${Object.entries(kept).map(([k, n]) => `${n} ${k}`).join(', ')}` : '');

  const goneLine = (gone) => (Object.keys(gone).length ? `disappeared from GitHub since the last check (named on the status page): ${Object.entries(gone).map(([k, n]) => `${n} ${k}`).join(', ')}` : '');

  async function nightly(signal) {
    running = 'pass';
    const started = now();
    // Attempt of the night: a failed pass is retried (schedule.mjs) and reported as failed only at the last attempt. A retry
    // belongs to the night it retries, even past midnight: the day of the pass stays that night's.
    const retry = Boolean(state.retryAt);
    const night = retry && state.lastPassDay ? state.lastPassDay : dayOf(started, config.tz);
    const found = { repositories: {}, gone: [] }; // of this attempt: added to `seen` once every repository was gone through
    const failures = []; // { repo: 'repo-ab12cd' | null, text }
    const fail = (repo, text) => failures.push({ repo, text: scrub(text) });
    let repos = [];
    let offsiteLine = '';
    let newlyMissed = 0;
    let scanned = null; // the missed attachments not reported yet ({ hash, label }), once the copy was read
    let missedTotal = 0;
    const kept = {};
    let lfsMissing = 0;
    const record = {}; // name -> what its copy was checked against (RECORD)
    const known = new Map(); // the organization's rulesets read in this pass
    const inherited = new Map(); // name -> those that apply to it
    const unread = {}; // what GitHub does not show of the settings -> number of repositories
    const settings = {}; // name -> hash of the file of its settings, whether its content was copied or not
    let rulesetsHash;
    await pinger.ping(config.hcSlug, 'start');
    try {
      const unwritable = writableProblem(config.dumpDir);
      if (unwritable) throw new Error(unwritable);
      await tidy();
      const listed = await listRepositories({ client, tokens, org: config.org });
      repos = listed.repos;
      knowNames(repos);
      if (!repos.length) fail(null, 'the installation sees no repository');
      // The copy is about to change: the record of the last pass no longer describes it (a pass that fails before, such as
      // GitHub out of reach, leaves the copy and its record as they were).
      else try { rmSync(join(outDir, RECORD), { force: true }); } catch (e) { fail(null, `the record of the checks (${RECORD}) could not be removed: ${e.message}`); }
      const keyPath = keyFile();
      for (const [i, r] of repos.entries()) {
        if (signal?.aborted) throw new Error('stopping');
        const id = tag(r.full_name);
        // Its settings first: a copy that fails does not keep them out, nor the other way round.
        try {
          const read = await readConfiguration({ client, token: await tokens.get(listed.installationId), repo: r, known, outDir });
          settings[r.name] = writeSettings(outDir, r.name, read.settings);
          inherited.set(r.name, read.inherited);
          for (const k of read.settings.notReadable) unread[k] = (unread[k] ?? 0) + 1;
        } catch (e) {
          if (signal?.aborted) throw e;
          fail(id, `settings not copied: ${e.message}`);
        }
        let done;
        try {
          done = await copy({ org: config.org, name: r.name, appId: app.id, keyPath, installationId: listed.installationId, outDir }, signal);
        } finally {
          // The token github-backup writes in the remotes goes, whatever happened to the run (failed, stopped): never in the copy.
          try { await cleanRemotes(config, outDir, config.org, r.name); } catch (e) { fail(id, e.message); }
        }
        for (const g of done.gitFailures ?? []) {
          if (missingLfs(g)) lfsMissing += missingLfs(g);
          else fail(id, gitFailureText(g));
        }
        for (const k of skippedData(done.out)) fail(id, `github-backup skipped data: ${k}`);
        if (done.code !== 0) { fail(id, `github-backup exit ${done.code}: ${tail(done.out)}`); continue; }
        try {
          const token = await tokens.get(listed.installationId);
          const view = await apiView(token, r);
          const verdict = await checkRepository({ config, outDir, name: r.name, api: view, signal, repair: true });
          record[r.name] = toRecord(r, view);
          for (const p of verdict.problems) fail(id, p);
          addKept(kept, verdict.kept);
          // Compared from one good check to the next: a repository that fails tonight keeps its last one.
          if (verdict.ok) {
            const { after, gone } = await compareSeen({ config, outDir, repo: r, before: Object.hasOwn(seen.repositories, r.name) ? seen.repositories[r.name] : undefined, view, signal });
            found.repositories[r.name] = after;
            found.gone.push(...gone.map((g) => ({ night, repo: r.full_name, ...g })));
          }
        } catch (e) {
          if (signal?.aborted) throw e;
          fail(id, `check failed: ${e.message}`);
        }
        log.info(`copied ${i + 1}/${repos.length}`);
      }
      if (signal?.aborted) throw new Error('stopping');
      // What disappeared. A repository no longer listed keeps its folder in the copy; it is said once.
      if (repos.length) {
        const listedNames = new Set(repos.map((r) => r.name));
        const left = Object.entries(seen.repositories).filter(([name]) => !listedNames.has(name));
        found.gone.push(...left.map(([name, r]) => ({ night, repo: r.fullName, kind: 'repositories', name })));
        const next = { repositories: { ...seen.repositories, ...found.repositories }, gone: [...seen.gone, ...found.gone] };
        for (const [name] of left) delete next.repositories[name];
        try {
          saveSeen(config.dataDir, next);
          seen = next;
        } catch (e) {
          fail(null, `what the checks saw was not written (nothing that disappeared is said tonight): ${e.message}`);
        }
      }
      // The organization's rulesets, once each. A repository not read tonight would be missing from their lists: the last file stays.
      try {
        if (repos.length && inherited.size === repos.length) rulesetsHash = writeOrganizationRulesets(outDir, inherited);
      } catch (e) {
        fail(null, `the organization's rulesets were not written: ${e.message}`);
      }
      // The record goes in the copy before the off-site copy is made (RECORD). A record that cannot be written fails the pass,
      // never the off-site copy.
      try {
        mkdirSync(outDir, { recursive: true });
        const tmp = join(outDir, `${RECORD}.tmp`);
        writeFileSync(tmp, `${JSON.stringify({ at: started.toISOString(), organizationRulesets: rulesetsHash, settings, repositories: record })}\n`);
        renameSync(tmp, join(outDir, RECORD));
      } catch (e) {
        fail(null, `the record of the checks (${RECORD}) was not written: ${e.message}`);
      }
      // Attachments the tool could not fetch: each one reported once (a hash of repository, item and URL is remembered).
      const missed = new Map(repos.flatMap((r) => missedAttachments(outDir, r.name).map((m) => {
        const [kind, number, ...url] = m.split('/');
        return [sha(`${r.full_name}/${m}`), `${r.full_name} ${kind} #${number}: ${url.join('/')}`];
      })));
      const fresh = [...missed].filter(([h]) => !state.reported.includes(h)).map(([hash, label]) => ({ hash, label }));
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
    const gone = countGone(seen.gone.filter((g) => !g.said)); // of every attempt of the night, and of a pass stopped before its signal
    const attempt = retry ? (state.attempt ?? 1) + 1 : 1;
    const final = ok || attempt >= attempts;
    const summary = { at: started.toISOString(), seconds: Math.round((now() - started) / 1000), ok, attempt, repositories: repos.length, failures, offsite: offsiteLine, kept, gone, lfsMissing, unread, attachments: { newlyMissed, missed: missedTotal } };
    if (!retry || !state.lastPassDay) state.lastPassDay = night;
    state.lastPass = summary;
    state.attempt = attempt;
    state.retryAt = final ? null : new Date(now().getTime() + RETRY_MS).toISOString();
    persist(state);
    const body = `repositories: ${repos.length}, failed: ${new Set(failures.map((f) => f.repo ?? 'pass')).size}\n${offsiteLine}\n${goneLine(gone)}\n${keptLine(kept)}\n${lfsLine(lfsMissing)}\n${unreadLine(unread)}\n${failures.map((f) => `${f.repo ?? 'pass'}: ${f.text}`).join('\n')}`.replace(/\n+/g, '\n').trim();
    for (const f of failures) log.error(`${f.repo ?? 'pass'}: ${f.text}`);
    if (Object.keys(gone).length) log.info(goneLine(gone));
    if (!final) {
      log.warn(`pass failed (attempt ${attempt} of ${attempts}): tried again at ${state.retryAt}`);
      await pinger.ping(config.hcSlug, 'log', `attempt ${attempt} of ${attempts} failed, tried again at ${state.retryAt}\n${failures[0].text}\n${body}`);
      running = null;
      return summary;
    }
    log.info(`pass ${ok ? 'ok' : 'failed'}: ${repos.length} repositories in ${summary.seconds} s`);
    const signalled = await pinger.ping(config.hcSlug, ok, ok ? body : `${failures[0].text}\n${body}`);
    // Counted once: by the signal Healthchecks recorded, or by the log when there is none to send.
    if (Object.keys(gone).length && (signalled || !pinger.enabled)) {
      const next = { ...seen, gone: seen.gone.map((g) => ({ ...g, said: true })) };
      try {
        saveSeen(config.dataDir, next);
        seen = next;
      } catch (e) { log.warn(`what disappeared is counted again by the next pass: ${scrub(e.message)}`); }
    }
    // One failure signal per new missed attachment, naming the repository, the item and the link (a private Healthchecks
    // e-mail: keep a copy of each file elsewhere); then a success the next night. The logs only count them.
    // An attachment is remembered as reported only once Healthchecks recorded the alert that names it, and an alert names as
    // many as its body holds (ATTACHMENT_BODY): the others are named by the next alert.
    const att = `${config.hcSlug}-attachments`;
    // Healthchecks e-mails a change of status only: a second failure in a row would reach nobody. The night after an alert, the
    // check goes back up, and what is new that night is named by the next alert, once Healthchecks recorded that success. An
    // alert whose answer was lost may have been recorded: the same rule applies to it.
    const success = async (text) => {
      if (await pinger.ping(att, true, text) && state.attachmentsAlerted) { state.attachmentsAlerted = false; persist(state); }
    };
    if (!scanned) await success('the copy was not read tonight (the pass failed before): a missed attachment is reported after the next good pass');
    else if (newlyMissed && state.attachmentsAlerted) await success(`${newlyMissed} new attachment(s) not fetched, ${missedTotal} in all: named in the alert of the next pass`);
    else if (newlyMissed) {
      const named = [];
      let size = 0;
      for (const m of scanned) {
        if (size + m.label.length + 1 > ATTACHMENT_BODY) break;
        named.push(m);
        size += m.label.length + 1;
      }
      const later = newlyMissed - named.length;
      log.warn(`${newlyMissed} new attachment(s) not fetched: ${named.length} named in the ${att} alert${later ? `, ${later} in a later one` : ''}`);
      if (pinger.enabled) { state.attachmentsAlerted = true; persist(state); }
      const delivered = await pinger.ping(att, false, `${newlyMissed} new attachment(s) not fetched, ${missedTotal} in all${later ? `; ${named.length} named below, the ${later} others in the next alert` : ''}. An App token cannot fetch documents and videos attached in a private repository: keep a copy of each one elsewhere (GUIDE.md, section Backup).\n${named.map((m) => m.label).join('\n')}`, { names: true });
      if (delivered) {
        state.reported = [...new Set([...state.reported, ...named.map((m) => m.hash)])];
        persist(state);
      } else if (pinger.enabled) log.warn(`the ${att} alert was not delivered: its attachments are named again by the next alert, in two nights`);
      else log.warn(`no Healthchecks ping key: the new attachments are counted on the status page, named once BACKUP_HC_PING_KEY is set`);
    } else await success(`no new attachment missed, ${missedTotal} known`);
    running = null;
    return summary;
  }

  // Restore test: the latest snapshot of the restic repository (never the local dump), or, when the off-site copy is external,
  // the local dump (said so in the signal). Same checks as the pass, against what that pass checked the copy against (RECORD).
  async function restoreTest(signal) {
    running = 'restore-test';
    const slug = `${config.hcSlug}-restore`;
    const started = now();
    const failures = [];
    let source = '';
    let checked = 0;
    let fsckOnly = 0;
    const failed = (repo, text) => failures.push({ repo, text: scrub(text) });
    await pinger.ping(slug, 'start');
    try {
      const listed = await listRepositories({ client, tokens, org: config.org });
      knowNames(listed.repos);
      let root;
      let snapshotTime = null;
      if (config.offsite === 'external') {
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
      const rec = readRecord(root);
      if (rec) {
        // Compared with what the pass that made this copy checked it against (RECORD): a restore test of the copy, whatever
        // GitHub became since. A repository in the copy that pass did not check (its copy failed that night, or it was removed
        // from the organization) has its mirror checked by git fsck alone, and its settings if that pass wrote them.
        source += `, compared with what the pass of ${rec.at} checked`;
        const present = copiedNames(root);
        const listedName = new Map(listed.repos.map((r) => [r.name, r.full_name]));
        const idOf = (name) => tag(rec.repositories[name]?.fullName ?? listedName.get(name) ?? `${config.org}/${name}`);
        for (const [name, r] of Object.entries(rec.repositories)) {
          const view = fromRecord(r);
          const id = idOf(name);
          if (!present.includes(name)) {
            // Anything the pass saw counts: a repository with no branch may still have tags, issues or releases to lose.
            const { issues, pulls, releases, assets } = view.items;
            if (view.heads.size || view.tags.size || issues.size || pulls.size || releases.size || assets?.length) failed(id, 'not in the restored copy');
            continue;
          }
          const verdict = await checkRepository({ config, outDir: root, name, api: view, signal });
          checked++;
          for (const p of verdict.problems) failed(id, p);
        }
        for (const [name, hash] of Object.entries(rec.settings ?? {})) {
          for (const p of checkConfiguration(join(repoDir(root, name), SETTINGS), hash, 'its settings')) failed(idOf(name), p);
        }
        for (const p of checkConfiguration(join(root, ORG_RULESETS), rec.organizationRulesets, 'the organization\'s rulesets')) failed(null, p);
        for (const name of present.filter((n) => !Object.hasOwn(rec.repositories, n) && existsSync(join(repoDir(root, n), 'repository')))) {
          for (const p of await checkMirror({ config, outDir: root, name, signal })) failed(idOf(name), p);
          fsckOnly++;
        }
      } else {
        // A copy made before the record existed: compared with GitHub as it is now.
        const byName = new Map(listed.repos.map((r) => [r.name, r]));
        for (const r of listed.repos) {
          // A repository created after the snapshot cannot be in it.
          if (snapshotTime && new Date(r.created_at) > snapshotTime) continue;
          if (!copiedNames(root).includes(r.name) && (await apiRefs({ client, token: await tokens.get(listed.installationId), fullName: r.full_name, kind: 'heads' })).size) {
            failed(tag(r.full_name), 'not in the restored copy');
          }
        }
        for (const name of copiedNames(root)) {
          const r = byName.get(name);
          if (!r) continue; // deleted, renamed or no longer visible since: nothing to compare with
          const token = await tokens.get(listed.installationId);
          const verdict = await checkRepository({ config, outDir: root, name, api: await apiView(token, r), signal });
          checked++;
          for (const p of verdict.problems) failed(tag(r.full_name), p);
        }
      }
    } catch (e) {
      if (signal?.aborted) { running = null; log.warn('restore test interrupted: stopping'); return null; }
      failures.push({ repo: null, text: scrub(e.message) });
    } finally {
      if (config.resticRepository) rmSync(restoreDir, { recursive: true, force: true }); // emptied after, like before (the folder stays a mount point if it is one)
    }
    const ok = failures.length === 0;
    const summary = { at: started.toISOString(), seconds: Math.round((now() - started) / 1000), ok, source, checked, fsckOnly, failures };
    // The month is done only by a test on or after its BACKUP_RESTORE_DAY: a failed test run again earlier in the month does
    // not stand for it.
    const night = state.lastPassDay ?? dayOf(started, config.tz);
    if (Number(night.slice(8, 10)) >= config.restoreDay) state.lastRestoreMonth = night.slice(0, 7);
    state.lastRestore = summary;
    persist(state);
    for (const f of failures) log.error(`restore test ${f.repo ?? ''}: ${f.text}`);
    log.info(`restore test ${ok ? 'ok' : 'failed'}: ${checked} repositories checked${fsckOnly ? `, ${fsckOnly} by git fsck alone` : ''}`);
    const body = `source: ${source}\nrepositories checked (git fsck --full, branches and tags, issues, pull requests, releases and their files, settings and rulesets): ${checked}${fsckOnly ? `\nmirror checked by git fsck alone (not checked by that pass): ${fsckOnly}` : ''}\n${failures.map((f) => `${f.repo ?? 'test'}: ${f.text}`).join('\n')}`.trim();
    await pinger.ping(slug, ok, ok ? body : `${failures[0].text}\n${body}`);
    running = null;
    return summary;
  }

  return {
    nightly,
    restoreTest,
    tidy,
    running: () => running,
    knownNames: () => names,
    // Short hash -> owner/name of the repositories known, for the status page alone (never the log, a signal or /status.json).
    nameMap: () => new Map(names.filter((n) => n.includes('/')).map((n) => [tag(n), n])),
    // What disappeared, latest first, with its names: for the status page alone, like nameMap.
    gone: () => seen.gone.toReversed(),
    status: () => ({ app: { id: app.id, slug: app.slug }, offsite: config.offsite, dumpProblem: writableProblem(config.dumpDir), lastPass: state.lastPass, lastRestore: state.lastRestore, running, reported: state.reported.length }),
  };
}
