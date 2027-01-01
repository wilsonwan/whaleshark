import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, readlink, realpath, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import {
  errorCode,
  gitPathSchema,
  hostPathKey,
  maxNoticeLength,
  type Result,
} from "@whaleshark/protocol";
import type { Candidate } from "./cleanup-check.ts";
import type { CleanupWindow } from "./cleanup-window.ts";
import { systemFiles } from "./files-system.ts";
import { removeCacheEntry } from "./windows-worktree-files.ts";
import type { Run } from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import { patternMatcher } from "./worktree-copy.ts";

const minimum = 50_000_000;
const tag = Buffer.from("Signature: 8a477f597d28d172789f06886806bc55");
const unsafe = () =>
  new MethodError(errorCode.gitFailed, "The cache could not be checked or copied safely.");

interface Entry {
  path: string;
  symlink?: string;
  shared?: { id: string; links: number };
  hardLink?: string;
  folder: boolean;
  stamp: string;
  size: number;
  mode: number;
  time: number;
}
interface Directory {
  path: string;
  entries: Entry[];
}
export interface Caches {
  directories: Directory[];
  bytes: number;
  root: string;
}
export type CacheResult = Result<"worktrees.cleanCaches">["results"][number];

export function cacheIdentity(caches: Caches) {
  const hash = createHash("sha256").update(caches.root);
  for (const dir of caches.directories)
    for (const entry of dir.entries) hash.update(JSON.stringify(entry));
  return hash.digest("hex");
}

const identity = (s: BigIntStats) => [s.dev, s.ino].join(":");
const version = (s: BigIntStats) => [identity(s), s.mode, s.size, s.mtimeNs].join(":");
const stamp = (s: BigIntStats) => version(s) + ":" + s.ctimeNs;
const stat = (path: string) => lstat(path, { bigint: true });

async function* contents(root: string, entry: Entry) {
  const file = await open(
    join(root, entry.path),
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    if (stamp(await file.stat({ bigint: true })) !== entry.stamp) throw unsafe();
    let count = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      if (!Buffer.isBuffer(chunk)) throw unsafe();
      count += chunk.length;
      if (count > entry.size) throw unsafe();
      yield chunk;
    }
    if (count !== entry.size || stamp(await file.stat({ bigint: true })) !== entry.stamp)
      throw unsafe();
  } finally {
    await file.close();
  }
}

function protectedPaths(record: Candidate, copies: readonly string[]) {
  const base = relative(record.folder, record.sessionFolder).split(sep).join("/");
  const key = (name: string) => (process.platform === "win32" ? name.toLowerCase() : name);
  const rules = copies.map((pattern) =>
    key(base ? base + "/" + pattern : pattern)
      .split("/")
      .map(patternMatcher),
  );
  return (path: string) => {
    const parts = key(path).split("/");
    return (
      key(base) === key(path) ||
      key(base).startsWith(key(path) + "/") ||
      parts.some((part) => /^\.env(?:\.|$)/i.test(part) || part.toLowerCase() === ".git") ||
      rules.some(
        (rule) =>
          rule.length <= parts.length &&
          rule.every((matches, i) => matches(Buffer.from(parts[i]!))),
      )
    );
  };
}

async function directory(
  root: string,
  path: string,
  device: bigint,
  protect: (path: string) => boolean,
  window: CleanupWindow,
) {
  const entries: Entry[] = [];
  async function visit(name: string): Promise<boolean> {
    window.check();
    if (protect(name) || /[\\:\p{Cc}]/u.test(name) || entries.length >= 200_000) return false;
    const full = join(root, name);
    const info = await stat(full);
    if (info.dev !== device) return false;
    let symlink: string | undefined;
    if (info.isSymbolicLink()) {
      const target = await readlink(full, { encoding: "buffer" });
      symlink = target.toString();
      if (!symlink || !Buffer.from(symlink).equals(target)) return false;
    } else if (!info.isDirectory() && (!info.isFile() || info.size >= 8n ** 11n)) return false;
    entries.push({
      path: name,
      folder: info.isDirectory(),
      stamp: stamp(info),
      size: info.isFile() ? Number(info.size) : 0,
      ...(symlink && { symlink }),
      ...(info.isFile() &&
        info.nlink > 1n && { shared: { id: identity(info), links: Number(info.nlink) } }),
      mode: Number(info.mode & 0o777n),
      time: Number(info.mtimeMs / 1000n),
    });
    if (info.isDirectory()) {
      const names = await readdir(full, { encoding: "buffer" });
      for (const raw of names.sort((a, b) => a.compare(b))) {
        const part = raw.toString();
        if (!Buffer.from(part).equals(raw) || !(await visit(name + "/" + part))) return false;
      }
    }
    return true;
  }
  if (!(await visit(path)) || !entries[0]?.folder) return;
  if (basename(path) !== "node_modules") {
    const marker = entries.find((e) => e.path === path + "/CACHEDIR.TAG");
    if (!marker || marker.folder || marker.symlink || marker.size < tag.length) return;
    const handle = await open(
      join(root, marker.path),
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      if (stamp(await handle.stat({ bigint: true })) !== marker.stamp) return;
      const bytes = Buffer.alloc(tag.length);
      await handle.read(bytes, 0, bytes.length, 0);
      if (!bytes.equals(tag)) return;
    } finally {
      await handle.close();
    }
  }
  return { path, entries };
}

export async function findCaches(
  record: Candidate,
  copies: readonly string[],
  run: Run,
  window: CleanupWindow,
): Promise<Caches | undefined> {
  const cwd = record.folder;
  const root = await stat(cwd);
  const list = async (args: string[], input?: Buffer) => {
    const result = await run({ cwd, args, input, maxStdout: 32 * 1024 * 1024, overflow: "fail" });
    if (input && result.code === 1 && !result.stderr && !result.cut) return [];
    if (result.code !== 0 || result.stderr || result.cut) throw unsafe();
    const text = result.stdout.toString();
    if (!Buffer.from(text).equals(result.stdout) || (text && !text.endsWith("\0"))) throw unsafe();
    return text.split("\0").slice(0, -1);
  };
  const roots = (
    await list(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])
  )
    .filter((name) => name.endsWith("/"))
    .map((name) => name.slice(0, -1))
    .filter((name) => gitPathSchema.safeParse(name).success && !/[\\:\p{Cc}]/u.test(name));
  if (!roots.length) return;
  function parents(path: string) {
    const result: string[] = [];
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1))
      result.push(path.slice(0, i));
    return result;
  }
  const names = new Set(roots.flatMap((path) => [path, ...parents(path)]));
  // check-ignore takes literal names on stdin and rejects Git's global --literal-pathspecs.
  const ignored = new Set(
    await list(
      ["--no-literal-pathspecs", "check-ignore", "-z", "--stdin"],
      Buffer.from([...names].join("\0") + "\0"),
    ),
  );
  const kept = await list(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  const committed = await list(["ls-tree", "-r", "--name-only", "-z", "HEAD"]);
  const protect = protectedPaths(record, copies);
  const directories: Directory[] = [];
  const shared = new Map<string, { first: string; count: number }>();
  let bytes = 0;
  candidate: for (const path of roots) {
    window.check();
    if (
      !ignored.has(path) ||
      parents(path).some((parent) => ignored.has(parent)) ||
      kept.some((name) => name === path || name.startsWith(path + "/")) ||
      committed.some((name) => name === path || name.startsWith(path + "/")) ||
      directories.some((dir) => path.startsWith(dir.path + "/"))
    )
      continue;
    const full = join(cwd, path);
    for (const part of [...parents(path), path]) {
      const info = await stat(join(cwd, part));
      if (!info.isDirectory() || info.dev !== root.dev) continue candidate;
    }
    if (hostPathKey(await realpath(full)) !== hostPathKey(full)) continue;
    if (basename(path) !== "node_modules" && !(await readdir(full)).includes("CACHEDIR.TAG"))
      continue;
    const dir = await directory(cwd, path, root.dev, protect, window);
    if (!dir) continue;
    if (
      directories.length >= 100 ||
      directories.reduce((n, d) => n + d.path.length, 0) + path.length > 2500
    )
      break;
    directories.push(dir);
    for (const entry of dir.entries) {
      if (entry.shared) {
        const { id, links } = entry.shared;
        const group = shared.get(id);
        if (!group) {
          shared.set(id, { first: entry.path, count: 1 });
          continue;
        }
        entry.hardLink = group.first;
        group.count++;
        if (group.count !== links) continue;
      }
      bytes += entry.size;
    }
  }
  if (bytes >= minimum && Number.isSafeInteger(bytes))
    return { directories, bytes, root: identity(root) };
}

function header(name: string, type: string, size: number, mode: number, time: number, target = "") {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100);
  const number = (value: number, at: number, width: number) =>
    block.write(value.toString(8).padStart(width - 1, "0"), at, width - 1);
  number(mode, 100, 8);
  number(0, 108, 8);
  number(0, 116, 8);
  number(size, 124, 12);
  number(Math.max(0, time), 136, 12);
  block.fill(32, 148, 156);
  block.write(type, 156);
  block.write(target, 157, 100);
  block.write("ustar", 257);
  block.write("00", 263);
  number(
    block.reduce((n, b) => n + b, 0),
    148,
    7,
  );
  block[154] = 0;
  return block;
}

const pad = (size: number) => Buffer.alloc((512 - (size % 512)) % 512);

function* longField(value: string, type: "L" | "K") {
  if (Buffer.byteLength(value) <= 100) return;
  const long = Buffer.from(value + "\0");
  yield header("././@LongLink", type, long.length, 0o600, 0);
  yield long;
  yield pad(long.length);
}

async function* archive(root: string, caches: Caches, window: CleanupWindow) {
  for (const dir of caches.directories) {
    for (const entry of dir.entries) {
      window.check();
      const name = entry.path + (entry.folder ? "/" : "");
      const target = entry.symlink ?? entry.hardLink;
      if (target) yield* longField(target, "K");
      yield* longField(name, "L");
      if (target) {
        yield header(name, entry.symlink ? "2" : "1", 0, entry.mode, entry.time, target);
        continue;
      }
      yield header(name, entry.folder ? "5" : "0", entry.size, entry.mode, entry.time);
      if (!entry.folder) {
        yield* contents(root, entry);
        yield pad(entry.size);
      }
    }
  }
  yield Buffer.alloc(1024);
}

async function copy(
  root: string,
  caches: Caches,
  path: string,
  window: CleanupWindow,
  opened: () => void,
) {
  const output = await open(path, "wx+", 0o600);
  opened();
  const expected = createHash("sha256");
  try {
    async function* blocks() {
      for await (const block of archive(root, caches, window)) {
        expected.update(block);
        yield block;
      }
    }
    await pipeline(
      blocks(),
      createGzip(),
      async (stream: AsyncIterable<Buffer>) => {
        for await (const chunk of stream) await output.writeFile(chunk);
      },
      { signal: window.signal },
    );
    await output.sync();
    const actual = createHash("sha256");
    await pipeline(
      output.createReadStream({ start: 0, autoClose: false }),
      createGunzip(),
      actual,
      { signal: window.signal },
    );
    if (!expected.digest().equals(actual.digest())) throw unsafe();
    const saved = await output.stat({ bigint: true });
    if (!saved.isFile() || saved.nlink !== 1n) throw unsafe();
    return saved;
  } finally {
    await output.close();
  }
}

async function remove(
  root: string,
  entry: Entry,
  unlinked: number,
  ready: () => boolean,
  removed: () => void,
) {
  const full = join(root, entry.path);
  async function check(path: string) {
    const info = await stat(path);
    if (entry.folder) {
      if (!info.isDirectory() || !entry.stamp.startsWith(identity(info) + ":")) throw unsafe();
    } else if (entry.shared && unlinked) {
      // Unlinking a sibling changes the inode's ctime and link count.
      if (
        Number(info.nlink) !== entry.shared.links - unlinked ||
        !entry.stamp.startsWith(version(info) + ":")
      )
        throw unsafe();
    } else if (stamp(info) !== entry.stamp) throw unsafe();
    if (!ready()) throw unsafe();
  }
  if (process.platform === "win32") {
    await removeCacheEntry(full, entry.folder ? "directory" : entry.symlink ? "link" : "file", () =>
      check(full),
    );
    removed();
    return;
  }
  const parent = await systemFiles.openFolder(Buffer.from(dirname(full)));
  try {
    if (!(await parent.realPath()).equals(Buffer.from(dirname(full)))) throw unsafe();
    const path = join(parent.path.toString(), basename(full));
    await check(path);
    if (entry.folder) await rmdir(path);
    else await unlink(path);
    removed();
  } finally {
    await parent.close();
  }
}

export async function cleanCaches(
  record: Candidate,
  caches: Caches,
  dataDir: string,
  window: CleanupWindow,
  recheck: () => Promise<boolean>,
  ready: () => boolean,
  notice: (id: string, text: string) => void,
): Promise<CacheResult> {
  const { session, folder } = record;
  const id = randomUUID();
  const storage = await realpath(dataDir);
  const path = join(storage, "worktree-cache-" + id + ".tar.gz");
  if (!relative(folder, path).startsWith(".." + sep) && !isAbsolute(relative(folder, path)))
    throw unsafe();
  const names = caches.directories.map((dir) => dir.path).join("\n");
  if (names.length + path.length + 400 > maxNoticeLength) throw unsafe();
  const paths: string[] = [];
  const unlinked = new Map<string, number>();
  let removed = 0;
  let started = false;
  let made = false;
  let message: string | undefined;
  let saved: BigIntStats;
  try {
    saved = await copy(folder, caches, path, window, () => {
      made = true;
    });
    if (caches.bytes - Number(saved.size) < minimum)
      return {
        session,
        outcome: "refused",
        message: "Keeping the recovery copy would save less than 50 MB.",
      };
    if (!(await recheck()) || stamp(await stat(path)) !== stamp(saved) || !ready())
      return { session, outcome: "changed" };
    for (const dir of caches.directories) {
      try {
        for (const entry of dir.entries.toReversed()) {
          window.check();
          const group = entry.shared;
          const count = group ? (unlinked.get(group.id) ?? 0) : 0;
          await remove(
            folder,
            entry,
            count,
            () => started || ready(),
            () => {
              started = true;
              if (group) unlinked.set(group.id, count + 1);
              if (!group || count + 1 === group.links) removed += entry.size;
              if (paths.at(-1) !== dir.path) paths.push(dir.path);
            },
          );
        }
      } catch (error) {
        if (!started) throw error;
        message =
          paths.at(-1) === dir.path
            ? "The last directory was only partly cleaned. Check the remaining files before trying again."
            : "Cleanup stopped before the next directory. Check the remaining files before trying again.";
        break;
      }
    }
  } finally {
    if (made && !started) await unlink(path);
  }
  const bytes = Math.max(0, removed - Number(saved.size));
  notice(
    id,
    [
      `Cleaned packages and caches · ${bytes.toLocaleString("en-US")} bytes recovered`,
      ...paths,
      message,
      "Local changes and the branch remain. Run setup again or reinstall packages and rebuild manually.",
      "Recovery copy: " + path,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return { session, outcome: "cleaned", paths, bytes, ...(message && { message }) };
}
