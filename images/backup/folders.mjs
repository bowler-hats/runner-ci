// The folders the backup writes to. A host folder (BACKUP_DUMP_DIR) owned by another user than the container's (BACKUP_UID,
// BACKUP_GID) cannot be written: said at start, on the status page and in the night's failure, with both ids, so that the fix
// (the right BACKUP_UID and BACKUP_GID, or the folder's owner) is read rather than guessed.
import { statSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export function writableProblem(dir, ids = { uid: process.getuid?.(), gid: process.getgid?.() }) {
  const probe = join(dir, `.backup-write-test-${process.pid}`);
  try {
    writeFileSync(probe, '');
    rmSync(probe, { force: true });
    return null;
  } catch (e) {
    let owner = 'unknown';
    let root = false;
    try { const s = statSync(dir); owner = `uid ${s.uid}, gid ${s.gid}`; root = s.uid === 0; } catch { /* absent */ }
    // A folder owned by root (one Docker created, or a NAS shared folder whose rights are access lists): never run as root;
    // the fix is a user that may write there.
    const fix = root
      ? 'give write access on it to the user BACKUP_UID and BACKUP_GID name, or set them to a user that has it (never 0)'
      : "set BACKUP_UID and BACKUP_GID to the folder's owner";
    return `the folder ${dir} cannot be written (${e.code ?? e.message}); its owner: ${owner}; the container's user: uid ${ids.uid}, gid ${ids.gid}; ${fix} (GUIDE.md, section Backup)`;
  }
}
