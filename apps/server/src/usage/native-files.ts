import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Stamp } from "./native-reader.ts";

export const foldersOf = (agent: string, root: string) =>
  agent === "codex" ? [root, join(dirname(root), "archived_sessions")] : [root];

function matches(agent: string, name: string) {
  if (agent === "antigravity") return name.endsWith(".db");
  if (agent === "copilot") return name === "events.jsonl";
  return /\.jsonl(?:\.zst)?$/.test(name);
}

async function stamp(path: string, database: boolean, since: number): Promise<Stamp | undefined> {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile()) return;
  const wal = database ? await lstat(path + "-wal").catch(() => undefined) : undefined;
  if (Math.max(info.mtimeMs, wal?.mtimeMs ?? 0) < since) return;
  return {
    identity: info.dev + ":" + info.ino,
    size: info.size,
    modified: [info.mtimeMs, info.ctimeMs, wal?.ino, wal?.size, wal?.mtimeMs, wal?.ctimeMs].join(
      ":",
    ),
  };
}

const parallel = 8;

export class UsageFiles {
  #available = parallel;
  #waiting: (() => void)[] = [];

  async #run<T>(signal: AbortSignal, read: () => Promise<T>) {
    if (signal.aborted) return;
    if (this.#available) this.#available--;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      if (!signal.aborted) return await read();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#available++;
    }
  }

  async #paths(agent: string, roots: Set<string>, signal: AbortSignal) {
    if (agent === "opencode") return [...roots];
    const directories = new Map<string, Promise<Dirent[] | undefined>>();
    const files = async (root: string, depth = 0): Promise<string[]> => {
      let entries = directories.get(root);
      if (!entries) {
        entries = this.#run(signal, () => readdir(root, { withFileTypes: true }).catch(() => []));
        directories.set(root, entries);
      }
      const paths: Promise<string | string[]>[] = [];
      for (const entry of (await entries) ?? []) {
        if (entry.isDirectory() && depth < 6) paths.push(files(join(root, entry.name), depth + 1));
        if (entry.isFile() && matches(agent, entry.name))
          paths.push(Promise.resolve(join(root, entry.name)));
      }
      return (await Promise.all(paths)).flat();
    };
    const folders = new Set([...roots].flatMap((root) => foldersOf(agent, root)));
    const paths = await Promise.all([...folders].map((folder) => files(folder)));
    const unique = new Set<string>();
    for (const group of paths) {
      for (const path of group) {
        unique.delete(path);
        unique.add(path);
      }
    }
    return [...unique];
  }

  async list(agent: string, roots: Set<string>, since: number, signal: AbortSignal) {
    const database = agent === "opencode" || agent === "antigravity";
    const paths = await this.#paths(agent, roots, signal);
    const jobs = paths.entries();
    const stamps: (Stamp | undefined)[] = [];
    const worker = async () => {
      for (const [i, path] of jobs) {
        if (signal.aborted) return;
        stamps[i] = await this.#run(signal, () => stamp(path, database, since));
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, paths.length) }, worker));
    const files = new Map<string, Stamp>();
    for (const [i, path] of paths.entries()) {
      const info = stamps[i];
      if (info) files.set(path, info);
    }
    return files;
  }
}
