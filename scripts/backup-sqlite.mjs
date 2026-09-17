import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const dataDir = resolve(process.env.DATA_DIR || ".data");
const backupDir = resolve(process.env.BACKUP_DIR || "backups/substack-reply-inbox");
const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS || 14);
const source = join(dataDir, "react-live.sqlite");
const lockPath = join(backupDir, ".backup.lock");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const destination = join(backupDir, `react-live-${stamp}.sqlite`);

await mkdir(backupDir, { recursive: true });
let lock;
try {
  lock = await open(lockPath, "wx", 0o600);
} catch (error) {
  if (error?.code === "EEXIST") {
    const ageMs = Date.now() - (await stat(lockPath)).mtimeMs;
    if (ageMs < 6 * 60 * 60_000) {
      console.log("A backup is already running; skipping this invocation.");
      process.exit(0);
    }
    await unlink(lockPath);
    lock = await open(lockPath, "wx", 0o600);
  } else {
    throw error;
  }
}

try {
  await lock.writeFile(`${process.pid}\n`);
  const database = new DatabaseSync(source, { readOnly: true });
  try { await backup(database, destination); } finally { database.close(); }

  const bytes = await readFile(destination);
  await writeFile(`${destination}.sha256`, `${createHash("sha256").update(bytes).digest("hex")}  ${destination.split("/").pop()}\n`, { mode: 0o600 });

  const cutoff = Date.now() - retentionDays * 86_400_000;
  for (const name of await readdir(backupDir)) {
    if (!/^react-live-.*\.sqlite(?:\.sha256)?$/.test(name)) continue;
    const path = join(backupDir, name);
    if ((await stat(path)).mtimeMs < cutoff) await unlink(path);
  }

  console.log(`Created ${destination}`);
} finally {
  await lock.close();
  await unlink(lockPath).catch(() => undefined);
}
