// Container healthcheck: asks the backup's own /healthz (exit 0 when it answers 200).
const port = Number(process.env.BACKUP_PORT || 8788);
try {
  const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(4000) });
  process.exit(res.status === 200 ? 0 : 1);
} catch {
  process.exit(1);
}
