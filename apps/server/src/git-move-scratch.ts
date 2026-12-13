import { lstat, mkdtemp, opendir, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileIdentity, stamp, statAt, unsafe } from "./git-move-files.ts";

export interface Scratch {
  temp: string;
  tempId: string;
  indexScratch?: IndexScratch;
  inventory?: [string, string][];
}

export interface IndexScratch {
  name: string;
  gitDir: string;
  token: string;
}

export async function indexToken(path: string) {
  if (!(await statAt(path))) return null;
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile()) throw unsafe();
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join("/");
}

export async function releaseIndex(item: IndexScratch) {
  const { name, gitDir, token } = item;
  const lock = join(gitDir, "index.lock");
  if ((await indexToken(lock)) === token) await unlink(lock);
  const current = await indexToken(name);
  if (current === null) return;
  if (current !== token) throw unsafe();
  await unlink(name);
}

export async function createScratch(gitDir: string, kind: "move" | "clear"): Promise<Scratch> {
  const temp = await mkdtemp(join(gitDir, "whaleshark-" + kind + "-"));
  const tempId = await fileIdentity(temp);
  if (!tempId) throw unsafe();
  return { temp, tempId };
}

export async function checkScratch(scratch: Scratch) {
  const { temp, tempId } = scratch;
  if (
    (await fileIdentity(temp)) !== tempId ||
    (await realpath(temp)) !== temp ||
    !(await statAt(temp))?.isDirectory()
  )
    throw unsafe();
}

export async function inventory(scratch: Scratch, check: () => void) {
  await checkScratch(scratch);
  const entries: [string, string][] = [];
  async function walk(folder: string) {
    if ((await realpath(folder)) !== folder) throw unsafe();
    for await (const item of await opendir(folder)) {
      check();
      const path = join(folder, item.name);
      const id = item.isDirectory() ? await fileIdentity(path) : await stamp(path);
      if (!id) throw unsafe();
      if (item.isDirectory()) await walk(path);
      entries.push([path.slice(scratch.temp.length + 1), id]);
    }
  }
  await walk(scratch.temp);
  scratch.inventory = entries;
}

export async function cleanScratch(gitDir: string, scratch: Scratch) {
  const { temp } = scratch;
  if (
    dirname(temp) !== gitDir ||
    !(
      temp.startsWith(join(gitDir, "whaleshark-move-")) ||
      temp.startsWith(join(gitDir, "whaleshark-clear-"))
    )
  )
    throw unsafe();
  if (!(await statAt(temp))) return;
  await checkScratch(scratch);
  if (scratch.indexScratch && dirname(scratch.indexScratch.name) === temp)
    await releaseIndex(scratch.indexScratch);
  const entries = new Map(scratch.inventory);
  for (const [name, expected] of entries) {
    const path = join(temp, name);
    const stat = await statAt(path);
    if (!stat) continue;
    const parent = dirname(path);
    if (
      (await realpath(parent)) !== parent ||
      (await fileIdentity(parent)) !==
        (parent === temp ? scratch.tempId : entries.get(parent.slice(temp.length + 1)))
    )
      throw unsafe();
    if (stat.isDirectory()) {
      if ((await fileIdentity(path)) !== expected) throw unsafe();
      await rmdir(path);
    } else {
      if ((await stamp(path)) !== expected) throw unsafe();
      await unlink(path);
    }
  }
  await checkScratch(scratch);
  await rmdir(temp);
}
