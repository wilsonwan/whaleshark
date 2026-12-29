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

export interface UsageSources {
  stamps: Map<string, Stamp>;
  /** Full traversal order when overlapping roots visit the same path more than once. */
  visits?: string[];
}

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
    const folders = [...roots].flatMap((root) => foldersOf(agent, root));
    return (await Promise.all(folders.map((folder) => files(folder)))).flat();
  }

  async list(
    agent: string,
    roots: Set<string>,
    since: number,
    signal: AbortSignal,
  ): Promise<UsageSources> {
    const database = agent === "opencode" || agent === "antigravity";
    const visits = await this.#paths(agent, roots, signal);
    const unique = new Set<string>();
    for (const path of visits) {
      unique.delete(path);
      unique.add(path);
    }
    const jobs = unique.values();
    const found = new Map<string, Stamp>();
    const worker = async () => {
      for (const path of jobs) {
        if (signal.aborted) return;
        const info = await this.#run(signal, () => stamp(path, database, since));
        if (info) found.set(path, info);
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, unique.size) }, worker));
    const stamps = new Map<string, Stamp>();
    for (const path of visits) {
      const info = found.get(path);
      if (info) stamps.set(path, info);
    }
    return { stamps, visits: visits.length === unique.size ? undefined : visits };
  }
}
