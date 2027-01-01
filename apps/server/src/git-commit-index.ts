import { gitFolderMode, fileMode } from "./private-files.ts";
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileIdentity } from "./git-move-files.ts";
import { checkScratch, indexToken, releaseIndex } from "./git-move-scratch.ts";
import { isSystemError } from "./exit.ts";

interface CommitIndex {
  gitDir: string;
  tempId: string;
  token: string;
}

async function release(record: string, temp: string, { gitDir, tempId, token }: CommitIndex) {
  if (await fileIdentity(temp)) {
    await checkScratch({ temp, tempId });
    await releaseIndex({ gitDir, name: join(temp, "lock"), token });
    await rm(join(temp, "index"), { force: true });
    await rm(join(temp, "index.lock"), { force: true });
    await rmdir(temp);
  }
  await rm(record, { force: true });
}

export async function recoverCommitIndexes(dataDir: string, log: (line: string) => void) {
  for (const name of await readdir(dataDir)) {
    if (!/^commit-index-[a-f0-9-]{36}$/.test(name)) continue;
    const record = join(dataDir, name);
    try {
      const value: unknown = JSON.parse(await readFile(record, "utf8"));
      if (!value || typeof value !== "object") continue;
      const { gitDir, tempId, token } = value as Record<string, unknown>;
      if (
        typeof gitDir !== "string" ||
        !isAbsolute(gitDir) ||
        typeof token !== "string" ||
        typeof tempId !== "string"
      )
        continue;
      await release(record, join(gitDir, name), { gitDir, tempId, token });
    } catch (error) {
      log(`Could not clean up after an interrupted commit: ${String(error)}`);
    }
  }
}

export async function lockCommitIndex(dataDir: string, gitDir: string) {
  const name = "commit-index-" + randomUUID();
  const record = join(dataDir, name);
  const temp = join(gitDir, name);
  const lock = join(temp, "lock");
  await mkdir(temp, { mode: gitFolderMode(temp) });
  try {
    await writeFile(lock, "", { flag: "wx" });
    const tempId = await fileIdentity(temp);
    const token = await indexToken(lock);
    if (!tempId || !token) throw new Error("Could not identify the Git index lock.");
    const item = { gitDir, tempId, token };
    await writeFile(record, JSON.stringify(item), { flag: "wx", mode: fileMode(record) });
    await link(lock, join(gitDir, "index.lock"));
    return { temporary: join(temp, "index"), release: () => release(record, temp, item) };
  } catch (error) {
    await rm(lock, { force: true });
    await rmdir(temp);
    await rm(record, { force: true });
    if (isSystemError(error) && error.code === "EEXIST") return undefined;
    throw error;
  }
}
