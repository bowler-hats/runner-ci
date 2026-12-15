// The folders the backup writes to. A host folder (BACKUP_DUMP_DIR) the container's user (BACKUP_UID, BACKUP_GID) may not
// write: said at start, on the status page and in the night's failure, with both ids and the fix, so that it is read rather
// than guessed. On a NAS (Synology DSM), rights are access lists: owning the folder grants nothing, and the container has no
// group but BACKUP_GID (an explicit numeric user gets no supplementary group), so a right its NAS user holds through a group
// such as administrators does not reach it; only an entry for that user itself does.
import { statSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export function writeAdvice({ code, ownerUid, uid, gid }) {
  if (code === 'ENOENT') return 'create it, or mount it (never 0)';
  const already = ownerUid !== undefined && ownerUid === uid ? "the container's user owns it already, which grants nothing on a NAS: " : '';
  return `${already}give the user that BACKUP_UID and BACKUP_GID set (its only group in the container is gid ${gid}) write access to it, never 0: `
    + "on a NAS, a Read and Write entry for that user itself in the folder's permissions, applied to the folder, its subfolders "
    + 'and files (a right it holds through a NAS group, such as administrators, does not reach the container, and a No access '
    + 'or Deny entry wins); on another host, make it the owner';
}

export function writableProblem(dir, ids = { uid: process.getuid?.(), gid: process.getgid?.() }) {
  const probe = join(dir, `.backup-write-test-${process.pid}`);
  try {
    writeFileSync(probe, '');
    rmSync(probe, { force: true });
    return null;
  } catch (e) {
    let owner = 'unknown';
    let ownerUid;
    try { const s = statSync(dir); owner = `uid ${s.uid}, gid ${s.gid}`; ownerUid = s.uid; } catch { /* absent */ }
    const fix = writeAdvice({ code: e.code, ownerUid, uid: ids.uid, gid: ids.gid });
    return `the folder ${dir} cannot be written (${e.code ?? e.message}); its owner: ${owner}; the container's user: uid ${ids.uid}, gid ${ids.gid}; ${fix} (GUIDE.md, section Backup)`;
  }
}
