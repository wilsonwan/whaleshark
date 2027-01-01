import { fileMode } from "./private-files.ts";
import { constants } from "node:fs";
import { mkdir, open, unlink, type FileHandle } from "node:fs/promises";
import { isSystemError } from "./exit.ts";
import type { EntryKind, FilesSystem, OpenFile, OpenFileStat, OpenFolder } from "./files-system.ts";
import type { SessionClock } from "./timeline.ts";

export const maxCopiedFiles = 1000;
export const maxCopiedBytes = 100 * 1024 * 1024;
export const copyTimeLimitMs = 30_000;
export const maxListedSkips = 20;
/** Folders below a matched folder that are walked. */
export const maxCopyDepth = 8;
export const maxIgnoreBatch = 1000;

const chunkBytes = 64 * 1024;

export type SkipReason = "link" | "outside" | "exists" | "not_ignored" | "unreadable";
export type CopyLimit = "files" | "bytes" | "time";

export interface CopyResult {
  files: number;
  bytes: number;
  /** At most 20, with paths relative to the session's folder; a path that is not valid UTF-8 is counted, not listed. */
  skipped: { path: string; reason: SkipReason }[];
  skippedCount: number;
  limit: CopyLimit | null;
}

interface CopyReport extends CopyResult {
  /** Includes unreadable paths beyond the list of skipped files. */
  unreadable?: number;
}

/**
 * Which of the given paths (relative to the folder the walk started in, `/`-joined, as bytes) Git
 * ignores. Called with at most 1,000 paths at a time. Returns the ignored ones as
 * `path.toString("latin1")`.
 */
export type IgnoredPaths = (paths: readonly Buffer[]) => Promise<ReadonlySet<string>>;

export interface ChangedIgnored {
  count: number;
  /** At most 20, the smallest by their bytes, relative to `worktree`; not-UTF-8 paths counted, not listed. */
  paths: string[];
  /** False when a limit (files, bytes or the deadline) stopped the comparison. */
  complete: boolean;
}

const slash = Buffer.from("/");
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

function isGitName(name: Buffer): boolean {
  return name.length === 4 && name.toString("latin1").toLowerCase() === ".git";
}

function childPath(folder: Buffer, name: Buffer): Buffer {
  return Buffer.concat([folder, slash, name]);
}

function joinNames(names: readonly Buffer[]): Buffer {
  return Buffer.concat(names.flatMap((name, index) => (index === 0 ? [name] : [slash, name])));
}

function isInside(real: Buffer, root: Buffer): boolean {
  const prefix = root.at(-1) === slash[0] ? root : Buffer.concat([root, slash]);
  return real.length > prefix.length && real.subarray(0, prefix.length).equals(prefix);
}

function codeOf(error: unknown): string | undefined {
  return isSystemError(error) ? error.code : undefined;
}

export function patternMatcher(pattern: string): (name: Buffer) => boolean {
  const wanted = Array.from(pattern);
  return (bytes) => {
    const decoded = decode(bytes);
    if (decoded === undefined) return false;
    const text = Array.from(decoded);
    let at = 0;
    let on = 0;
    let star = -1;
    let resume = 0;
    while (on < text.length) {
      if (wanted[at] === "*") {
        star = at++;
        resume = on;
      } else if (at < wanted.length && (wanted[at] === "?" || wanted[at] === text[on])) {
        at++;
        on++;
      } else if (star >= 0) {
        at = star + 1;
        on = ++resume;
      } else return false;
    }
    while (wanted[at] === "*") at++;
    return at === wanted.length;
  };
}

type Part =
  | { kind: "literal"; name: Buffer }
  | { kind: "pattern"; matches: (name: Buffer) => boolean };

function partsOf(entry: string): Part[] {
  return entry
    .split("/")
    .map((part) =>
      /[*?]/.test(part)
        ? { kind: "pattern", matches: patternMatcher(part) }
        : { kind: "literal", name: Buffer.from(part) },
    );
}

class Stop extends Error {
  readonly limit: CopyLimit;

  constructor(limit: CopyLimit) {
    super(limit);
    this.limit = limit;
  }
}

class Deadline {
  readonly #clock: SessionClock;
  readonly #at: number;

  constructor(clock: SessionClock, at: number) {
    this.#clock = clock;
    this.#at = at;
  }

  check(): void {
    if (this.#clock.now() >= this.#at) throw new Stop("time");
  }
}

interface Level {
  readonly folder: OpenFolder;
  readonly rel: readonly Buffer[];
}

interface Child {
  name: Buffer;
  kind: EntryKind;
}

interface Tally {
  matched: number;
  ignored: number;
}

interface Plan {
  collectFiles: boolean;
  enter: ((name: Buffer) => Promise<void>) | undefined;
}

interface Sink {
  protectedFolder?(folder: OpenFolder, real: Buffer): Promise<boolean>;
  skip(path: Buffer, reason: "link" | "outside" | "unreadable"): void;
  /** Hears of a folder below the depth that is walked. */
  tooDeep?(): void;
  tick(): void;
  files(level: Level, names: readonly Buffer[]): Promise<void>;
  unknown(level: Level, names: readonly Buffer[]): void;
}

class Pending {
  readonly #flush: (names: Buffer[]) => Promise<void>;
  #names: Buffer[] = [];

  constructor(flush: (names: Buffer[]) => Promise<void>) {
    this.#flush = flush;
  }

  async add(name: Buffer): Promise<void> {
    this.#names.push(name);
    if (this.#names.length >= maxIgnoreBatch) await this.flush();
  }

  async flush(): Promise<void> {
    if (this.#names.length === 0) return;
    const names = this.#names;
    this.#names = [];
    await this.#flush(names);
  }
}

class Walk {
  readonly #files: FilesSystem;
  readonly #rootReal: Buffer;
  readonly #ignored: IgnoredPaths;
  readonly #sink: Sink;

  constructor(files: FilesSystem, rootReal: Buffer, ignored: IgnoredPaths, sink: Sink) {
    this.#files = files;
    this.#rootReal = rootReal;
    this.#ignored = ignored;
    this.#sink = sink;
  }

  async entry(root: OpenFolder, entry: string): Promise<Tally> {
    const tally = { matched: 0, ignored: 0 };
    await this.#match({ folder: root, rel: [] }, partsOf(entry), tally);
    return tally;
  }

  async #match(level: Level, parts: readonly Part[], tally: Tally): Promise<void> {
    const [part, ...rest] = parts;
    if (part === undefined) return;
    const plan: Plan =
      rest.length === 0
        ? {
            collectFiles: true,
            enter: (name) => this.#into(level, name, (inner) => this.#scan(inner, 0, tally)),
          }
        : {
            collectFiles: false,
            enter: (name) => this.#into(level, name, (inner) => this.#match(inner, rest, tally)),
          };
    await this.#sweep(level, this.#candidates(level, part), plan, tally);
  }

  async #scan(level: Level, depth: number, tally: Tally): Promise<void> {
    const plan: Plan = {
      collectFiles: true,
      enter:
        depth < maxCopyDepth
          ? (name) => this.#into(level, name, (inner) => this.#scan(inner, depth + 1, tally))
          : undefined,
    };
    await this.#sweep(level, this.#children(level), plan, tally);
  }

  async #sweep(
    level: Level,
    children: AsyncIterable<Child>,
    plan: Plan,
    tally: Tally,
  ): Promise<void> {
    const pending = new Pending((names) => this.#flush(level, names, tally));
    try {
      for await (const child of children) {
        this.#sink.tick();
        if (child.kind === "link") this.#sink.skip(joinNames([...level.rel, child.name]), "link");
        else if (child.kind === "file") {
          if (plan.collectFiles) await pending.add(child.name);
        } else if (child.kind === "folder") {
          if (plan.enter) await plan.enter(child.name);
          else this.#sink.tooDeep?.();
        }
      }
    } catch (error) {
      if (!isSystemError(error)) throw error;
      this.#sink.skip(joinNames(level.rel), "unreadable");
    }
    await pending.flush();
  }

  async *#candidates(level: Level, part: Part): AsyncGenerator<Child> {
    if (part.kind === "literal") {
      const child = await this.#lookup(level.folder, part.name, undefined);
      if (child !== undefined) yield child;
      return;
    }
    for await (const entry of level.folder.entries()) {
      if (isGitName(entry.name) || !part.matches(entry.name)) continue;
      const child = await this.#lookup(level.folder, entry.name, entry.kind);
      if (child !== undefined) yield child;
    }
  }

  async *#children(level: Level): AsyncGenerator<Child> {
    for await (const entry of level.folder.entries()) {
      if (isGitName(entry.name)) continue;
      const child = await this.#lookup(level.folder, entry.name, entry.kind);
      if (child !== undefined) yield child;
    }
  }

  async #lookup(
    folder: OpenFolder,
    name: Buffer,
    kind: EntryKind | undefined,
  ): Promise<Child | undefined> {
    if (kind !== undefined) return { name, kind };
    try {
      return { name, kind: (await this.#files.lstat(childPath(folder.path, name))).kind };
    } catch (error) {
      if (codeOf(error) === "ENOENT") return undefined;
      throw error;
    }
  }

  async #into(level: Level, name: Buffer, body: (inner: Level) => Promise<void>): Promise<void> {
    const rel = [...level.rel, name];
    let folder: OpenFolder;
    try {
      folder = await this.#files.openFolder(childPath(level.folder.path, name));
    } catch (error) {
      const code = codeOf(error);
      if (code === undefined) throw error;
      if (code === "ELOOP") this.#sink.skip(joinNames(rel), "link");
      else if (code !== "ENOENT" && code !== "ENOTDIR")
        this.#sink.skip(joinNames(rel), "unreadable");
      return;
    }
    try {
      let real: Buffer;
      try {
        real = await folder.realPath();
      } catch (error) {
        if (!isSystemError(error)) throw error;
        this.#sink.skip(joinNames(rel), "unreadable");
        return;
      }
      if (!isInside(real, this.#rootReal) || (await this.#sink.protectedFolder?.(folder, real)))
        this.#sink.skip(joinNames(rel), "outside");
      else await body({ folder, rel });
    } finally {
      await folder.close().catch(() => {});
    }
  }

  async #flush(level: Level, names: readonly Buffer[], tally: Tally): Promise<void> {
    this.#sink.tick();
    const paths = names.map((name) => joinNames([...level.rel, name]));
    let ignored: ReadonlySet<string>;
    try {
      ignored = await this.#ignored(paths);
    } catch {
      this.#sink.unknown(level, names);
      return;
    }
    this.#sink.tick();
    const hits = names.filter((_, index) => ignored.has(paths[index]!.toString("latin1")));
    tally.matched += names.length;
    tally.ignored += hits.length;
    if (hits.length > 0) await this.#sink.files(level, hits);
  }
}

type Reached =
  | { found: true; folder: OpenFolder; release(): Promise<void> }
  | { found: false; reason: "blocked" | "unreadable" };

async function reachFolder(
  files: FilesSystem,
  root: OpenFolder,
  rootReal: Buffer,
  rel: readonly Buffer[],
  create: boolean,
): Promise<Reached> {
  let current = root;
  let owned = false;
  const release = async () => {
    if (owned) await current.close().catch(() => {});
  };
  for (const name of rel) {
    const path = childPath(current.path, name);
    try {
      if (create) {
        await mkdir(path).catch((error: unknown) => {
          if (codeOf(error) !== "EEXIST") throw error;
        });
      }
      const next = await files.openFolder(path);
      await release();
      current = next;
      owned = true;
    } catch (error) {
      await release();
      const code = codeOf(error);
      if (code === undefined) throw error;
      const blocked = code === "EEXIST" || code === "ELOOP" || code === "ENOTDIR";
      return { found: false, reason: blocked ? "blocked" : "unreadable" };
    }
  }
  if (owned && !(await isInsideRoot(current, rootReal))) {
    await release();
    return { found: false, reason: "unreadable" };
  }
  return { found: true, folder: current, release };
}

async function isInsideRoot(folder: OpenFolder, rootReal: Buffer): Promise<boolean> {
  try {
    return isInside(await folder.realPath(), rootReal);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    return false;
  }
}

async function closeQuietly(file: OpenFile | OpenFolder | undefined): Promise<void> {
  await file?.close().catch(() => {});
}

interface CopyOptions {
  check?: () => void;
  protectedFolders?: readonly string[];
  copied?: (path: Buffer, identity: string) => void;
  files: FilesSystem;
  clock: SessionClock;
  log: (line: string) => void;
  source: string;
  target: string;
  entries: readonly string[];
  ignored: IgnoredPaths;
}

type Destination = { folder: OpenFolder; release(): Promise<void> } | { skip: SkipReason };

interface Landing {
  destination: Destination | undefined;
}

class Copier implements Sink {
  readonly #options: CopyOptions;
  readonly #deadline: Deadline;
  readonly #buffer = Buffer.allocUnsafe(chunkBytes);
  readonly #copied = new Set<string>();
  readonly #skipped: { path: string; reason: SkipReason }[] = [];
  #skippedCount = 0;
  #unreadable = 0;
  #files = 0;
  #bytes = 0;
  #sourceReal: Buffer = Buffer.alloc(0);
  #targetRoot: Promise<OpenFolder | undefined> | undefined;

  constructor(options: CopyOptions) {
    this.#options = options;
    this.#deadline = new Deadline(options.clock, options.clock.now() + copyTimeLimitMs);
  }

  async run(): Promise<CopyReport> {
    let limit: CopyLimit | null = null;
    let root: OpenFolder | undefined;
    try {
      root = await this.#openSource();
      if (root !== undefined) {
        this.#sourceReal = await root.realPath();
        const walk = new Walk(this.#options.files, this.#sourceReal, this.#options.ignored, this);
        for (const entry of this.#options.entries) {
          const tally = await walk.entry(root, entry);
          if (tally.matched > 0 && tally.ignored === 0) {
            this.#skip(Buffer.from(entry), "not_ignored");
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      limit = error.limit;
    } finally {
      await closeQuietly(root);
      await closeQuietly(await this.#targetRoot);
    }
    if (this.#unreadable > 0) {
      this.#options.log(
        `Ignored files not copied because they could not be read or written: ${this.#unreadable}.`,
      );
    }
    return {
      files: this.#files,
      bytes: this.#bytes,
      skipped: this.#skipped,
      skippedCount: this.#skippedCount,
      ...(this.#unreadable && { unreadable: this.#unreadable }),
      limit,
    };
  }

  tick(): void {
    this.#options.check?.();
    this.#deadline.check();
  }

  skip(path: Buffer, reason: "link" | "outside" | "unreadable"): void {
    this.#skip(path, reason);
  }

  unknown(level: Level, names: readonly Buffer[]): void {
    for (const name of names) this.#skip(joinNames([...level.rel, name]), "unreadable");
  }

  async files(level: Level, names: readonly Buffer[]): Promise<void> {
    const landing: Landing = { destination: undefined };
    try {
      for (const name of names) {
        const path = joinNames([...level.rel, name]);
        if (this.#copied.has(path.toString("latin1"))) continue;
        this.tick();
        await this.#copy(level, name, path, landing);
      }
    } finally {
      if (landing.destination !== undefined && "release" in landing.destination) {
        await landing.destination.release();
      }
    }
  }

  #skip(path: Buffer, reason: SkipReason): void {
    this.#skippedCount++;
    if (reason === "unreadable") this.#unreadable++;
    const text = decode(path);
    if (text !== undefined && this.#skipped.length < maxListedSkips) {
      this.#skipped.push({ path: text, reason });
    }
  }

  async protectedFolder(folder: OpenFolder, real: Buffer) {
    const protectedFolders = this.#options.protectedFolders;
    if (!protectedFolders) return false;
    if (
      protectedFolders.some(
        (path) => real.equals(Buffer.from(path)) || isInside(real, Buffer.from(path)),
      )
    )
      return true;
    try {
      await this.#options.files.lstat(childPath(folder.path, Buffer.from(".git")));
      return true;
    } catch (error) {
      return codeOf(error) !== "ENOENT";
    }
  }

  async #openSource(): Promise<OpenFolder | undefined> {
    try {
      return await this.#options.files.openFolder(Buffer.from(this.#options.source));
    } catch (error) {
      if (!isSystemError(error)) throw error;
      this.#skip(Buffer.alloc(0), "unreadable");
      return undefined;
    }
  }

  async #copy(level: Level, name: Buffer, path: Buffer, landing: Landing): Promise<void> {
    let source: OpenFile;
    try {
      source = await this.#options.files.open(childPath(level.folder.path, name));
    } catch (error) {
      this.#sourceFailed(error, path);
      return;
    }
    try {
      const stat = await source.stat();
      if (stat.kind !== "file") return;
      if (!isInside(await source.realPath(), this.#sourceReal)) {
        this.#skip(path, "outside");
        return;
      }
      landing.destination ??= await this.#reach(level.rel);
      const destination = landing.destination;
      if ("skip" in destination) this.#skip(path, destination.skip);
      else await this.#write(source, stat, destination.folder, name, path);
    } catch (error) {
      if (error instanceof Stop || !isSystemError(error)) throw error;
      this.#skip(path, "unreadable");
    } finally {
      await closeQuietly(source);
    }
  }

  #sourceFailed(error: unknown, path: Buffer): void {
    const code = codeOf(error);
    if (code === undefined) throw error;
    if (code === "ELOOP") this.#skip(path, "link");
    else if (code !== "ENOENT") this.#skip(path, "unreadable");
  }

  async #reach(rel: readonly Buffer[]): Promise<Destination> {
    this.#targetRoot ??= this.#openTargetRoot();
    const root = await this.#targetRoot;
    if (root === undefined) return { skip: "unreadable" };
    const reached = await reachFolder(
      this.#options.files,
      root,
      Buffer.from(this.#options.target),
      rel,
      true,
    );
    if (reached.found) return reached;
    return { skip: reached.reason === "blocked" ? "exists" : "unreadable" };
  }

  async #openTargetRoot(): Promise<OpenFolder | undefined> {
    const target = Buffer.from(this.#options.target);
    let folder: OpenFolder;
    try {
      folder = await this.#options.files.openFolder(target);
    } catch (error) {
      if (!isSystemError(error)) throw error;
      return undefined;
    }
    try {
      if ((await folder.realPath()).equals(target)) return folder;
    } catch (error) {
      if (!isSystemError(error)) throw error;
    }
    await closeQuietly(folder);
    return undefined;
  }

  async #write(
    source: OpenFile,
    stat: OpenFileStat,
    folder: OpenFolder,
    name: Buffer,
    path: Buffer,
  ): Promise<void> {
    if (this.#files >= maxCopiedFiles) throw new Stop("files");
    if (this.#bytes + Number(stat.size) > maxCopiedBytes) throw new Stop("bytes");
    const target = childPath(folder.path, name);
    let handle: FileHandle;
    try {
      handle = await open(
        target,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        fileMode(target.toString()),
      );
    } catch (error) {
      const code = codeOf(error);
      if (code === undefined) throw error;
      this.#skip(path, code === "EEXIST" || code === "ELOOP" ? "exists" : "unreadable");
      return;
    }
    let size = 0;
    let complete = false;
    try {
      size = await this.#pump(source, handle);
      await handle.chmod(stat.mode);
      if (this.#options.copied) {
        const own = await handle.stat();
        this.#options.copied(path, own.dev + "/" + own.ino);
      }
      await handle.close();
      complete = true;
    } catch (error) {
      if (error instanceof Stop || !isSystemError(error)) throw error;
      this.#skip(path, "unreadable");
    } finally {
      if (!complete) {
        await handle.close().catch(() => {});
        await unlink(target).catch(() => {});
      }
    }
    if (complete) {
      this.#files++;
      this.#bytes += size;
      this.#copied.add(path.toString("latin1"));
    }
  }

  async #pump(source: OpenFile, handle: FileHandle): Promise<number> {
    let position = 0;
    for (;;) {
      this.tick();
      const read = await source.read(this.#buffer, 0, chunkBytes, position);
      if (read === 0) return position;
      position += read;
      if (this.#bytes + position > maxCopiedBytes) throw new Stop("bytes");
      let written = 0;
      while (written < read) {
        written += (await handle.write(this.#buffer, written, read - written)).bytesWritten;
      }
    }
  }
}

export async function copyIgnored(options: {
  check?: () => void;
  protectedFolders?: readonly string[];
  copied?: (path: Buffer, identity: string) => void;
  files: FilesSystem;
  clock: SessionClock;
  log: (line: string) => void;
  /** The project's folder, a real path. */
  source: string;
  /** The session's folder inside the new worktree, a real path. */
  target: string;
  /** The copy list, each entry already valid. */
  entries: readonly string[];
  /** Asks Git in the project's repository; paths are relative to `source`. */
  ignored: IgnoredPaths;
}): Promise<CopyReport> {
  return new Copier(options).run();
}

interface CompareOptions {
  files: FilesSystem;
  clock: SessionClock;
  deadline: number;
  worktree: string;
  project: string;
  entries: readonly string[];
  ignored: IgnoredPaths;
  matched?: (path: Buffer) => void;
  visit: (path: Buffer) => void;
}

type ProjectSide = { root: OpenFolder; real: Buffer };

function keepSmallest(list: Buffer[], path: Buffer): void {
  if (list.length === maxListedSkips && Buffer.compare(path, list[maxListedSkips - 1]!) >= 0)
    return;
  list.push(path);
  list.sort((a, b) => Buffer.compare(a, b));
  if (list.length > maxListedSkips) list.pop();
}

async function readFull(file: OpenFile, buffer: Buffer, position: number): Promise<number> {
  let total = 0;
  while (total < buffer.length) {
    const read = await file.read(buffer, total, buffer.length - total, position + total);
    if (read === 0) break;
    total += read;
  }
  return total;
}

class Comparer implements Sink {
  readonly #options: CompareOptions;
  readonly #deadline: Deadline;
  readonly #ours = Buffer.allocUnsafe(chunkBytes);
  readonly #theirs = Buffer.allocUnsafe(chunkBytes);
  readonly #seen = new Set<string>();
  readonly #listed: Buffer[] = [];
  #count = 0;
  #compared = 0;
  #bytes = 0;
  #unverified = false;
  #worktreeReal: Buffer = Buffer.alloc(0);
  #projectSide: Promise<ProjectSide | undefined> | undefined;

  constructor(options: CompareOptions) {
    this.#options = options;
    this.#deadline = new Deadline(options.clock, options.deadline);
  }

  async run(): Promise<ChangedIgnored> {
    let root: OpenFolder | undefined;
    try {
      root = await this.#openWorktree();
      if (root === undefined) this.#unverified = true;
      else {
        this.#worktreeReal = await root.realPath();
        const walk = new Walk(this.#options.files, this.#worktreeReal, this.#options.ignored, this);
        for (const entry of this.#options.entries) await walk.entry(root, entry);
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      this.#unverified = true;
    } finally {
      await closeQuietly(root);
      await closeQuietly((await this.#projectSide)?.root);
    }
    return {
      count: this.#count,
      paths: this.#listed.map((path) => decode(path)!),
      complete: !this.#unverified,
    };
  }

  tick(): void {
    this.#deadline.check();
  }

  skip(path: Buffer, reason: "link" | "outside" | "unreadable"): void {
    if (reason === "unreadable") this.#unverified = true;
    else if (reason === "link") this.#options.visit(path);
  }

  tooDeep(): void {
    this.#unverified = true;
  }

  unknown(): void {
    this.#unverified = true;
  }

  async files(level: Level, names: readonly Buffer[]): Promise<void> {
    let project: Reached | undefined;
    try {
      for (const name of names) {
        const path = joinNames([...level.rel, name]);
        const key = path.toString("latin1");
        if (this.#seen.has(key)) continue;
        this.tick();
        if (this.#compared >= maxCopiedFiles) throw new Stop("files");
        this.#seen.add(key);
        this.#compared++;
        project ??= await this.#reach(level.rel);
        if (await this.#differs(level, name, project)) this.#changed(path);
      }
    } finally {
      if (project?.found) await project.release();
    }
  }

  #changed(path: Buffer): void {
    this.#count++;
    this.#options.visit(path);
    if (decode(path) !== undefined) keepSmallest(this.#listed, path);
  }

  async #openWorktree(): Promise<OpenFolder | undefined> {
    try {
      return await this.#options.files.openFolder(Buffer.from(this.#options.worktree));
    } catch (error) {
      if (!isSystemError(error)) throw error;
      return undefined;
    }
  }

  async #reach(rel: readonly Buffer[]): Promise<Reached> {
    this.#projectSide ??= this.#openProject();
    const side = await this.#projectSide;
    if (side === undefined) return { found: false, reason: "unreadable" };
    return reachFolder(this.#options.files, side.root, side.real, rel, false);
  }

  async #openProject(): Promise<ProjectSide | undefined> {
    let root: OpenFolder;
    try {
      root = await this.#options.files.openFolder(Buffer.from(this.#options.project));
    } catch (error) {
      if (!isSystemError(error)) throw error;
      return undefined;
    }
    try {
      return { root, real: await root.realPath() };
    } catch (error) {
      await closeQuietly(root);
      if (!isSystemError(error)) throw error;
      return undefined;
    }
  }

  async #differs(level: Level, name: Buffer, project: Reached): Promise<boolean> {
    let ours: OpenFile;
    try {
      ours = await this.#options.files.open(childPath(level.folder.path, name));
    } catch (error) {
      const code = codeOf(error);
      if (code === undefined) throw error;
      return code !== "ENOENT" && code !== "ELOOP";
    }
    try {
      const stat = await ours.stat();
      if (stat.kind !== "file") return false;
      if (!isInside(await ours.realPath(), this.#worktreeReal)) return false;
      if (!project.found) return true;
      const differs = await this.#differsFromProject(ours, stat, project.folder, name);
      if (!differs) this.#options.matched?.(joinNames([...level.rel, name]));
      return differs;
    } catch (error) {
      if (error instanceof Stop || !isSystemError(error)) throw error;
      return true;
    } finally {
      await closeQuietly(ours);
    }
  }

  async #differsFromProject(
    ours: OpenFile,
    stat: OpenFileStat,
    folder: OpenFolder,
    name: Buffer,
  ): Promise<boolean> {
    let theirs: OpenFile;
    try {
      theirs = await this.#options.files.open(childPath(folder.path, name));
    } catch (error) {
      if (!isSystemError(error)) throw error;
      return true;
    }
    try {
      const theirStat = await theirs.stat();
      if (theirStat.kind !== "file" || theirStat.size !== stat.size || theirStat.mode !== stat.mode)
        return true;
      const size = Number(stat.size);
      if (this.#bytes + size > maxCopiedBytes) throw new Stop("bytes");
      this.#bytes += size;
      return !(await this.#sameBytes(ours, theirs));
    } finally {
      await closeQuietly(theirs);
    }
  }

  async #sameBytes(ours: OpenFile, theirs: OpenFile): Promise<boolean> {
    for (let position = 0; ; position += chunkBytes) {
      this.tick();
      const [read, theirRead] = [
        await readFull(ours, this.#ours, position),
        await readFull(theirs, this.#theirs, position),
      ];
      if (read !== theirRead) return false;
      if (!this.#ours.subarray(0, read).equals(this.#theirs.subarray(0, read))) return false;
      if (read < chunkBytes) return true;
    }
  }
}

export async function changedIgnored(options: {
  files: FilesSystem;
  clock: SessionClock;
  /** A time of `clock` when the comparison must stop, incomplete. */
  deadline: number;
  /** The session's folder inside the worktree, a real path. */
  worktree: string;
  /** The project's folder, a real path. */
  project: string;
  entries: readonly string[];
  /** Asks Git in the worktree; paths are relative to `worktree`. */
  ignored: IgnoredPaths;
  matched?: (path: Buffer) => void;
  visit: (path: Buffer) => void;
}): Promise<ChangedIgnored> {
  return new Comparer(options).run();
}
