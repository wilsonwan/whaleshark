import { createHash } from "node:crypto";
import { lstat, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

async function markerFor(path: string) {
  const file = await lstat(path, { bigint: true });
  if (!file.isFile()) throw new Error("Expected a clipboard file");
  // Btrfs can assign a different device number each time it mounts.
  const identity = [file.ino, file.ctimeNs, file.size, basename(path)].join(":");
  return join(dirname(path), ".paste-" + createHash("sha256").update(identity).digest("hex"));
}

export async function markPaste(path: string) {
  const marker = await markerFor(path);
  await writeFile(marker, String(process.pid), { flag: "wx", mode: 0o600 });
  return marker;
}

function ownerGone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

async function reclaim(folder: string) {
  const files = await readdir(folder, { withFileTypes: true });
  if (files.length !== 2 || !files.every((entry) => entry.isFile())) return;
  const receipt = files.find((entry) => /^\.paste-[\da-f]{64}$/.test(entry.name));
  const copy = files.find((entry) => entry !== receipt);
  if (!receipt || !copy) return;
  const marker = join(folder, receipt.name);
  if ((await lstat(marker)).size > 10) return;
  const pid = Number(await readFile(marker, "utf8"));
  if (!Number.isSafeInteger(pid) || pid < 1 || !ownerGone(pid)) return;
  const path = join(folder, copy.name);
  if ((await markerFor(path)) !== marker) return;
  await unlink(path);
  await unlink(marker);
  await rmdir(folder);
}

export async function reclaimPastes(root: string) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && /^paste-[a-zA-Z0-9]{6}$/.test(entry.name))
      await reclaim(join(root, entry.name)).catch(() => undefined);
  }
}
