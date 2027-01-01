import { folderMode, fileMode, windowsFiles } from "./private-files.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  opendir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { join } from "node:path";
import { aborted } from "node:util";
import { z } from "zod";
import {
  cloneAddress,
  cloneFailureSchema,
  cloneFolderName,
  controlCharacter,
  errorCode,
  folderNameSchema,
  maxEndedClones,
  maxRunningClones,
  realPathSchema,
  type Clone,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { temporaryName } from "./clone-staging.ts";
import {
  isRefusal,
  mayGoAnotherWay,
  plainWays,
  type CloneWay,
  type CloneWays,
} from "./clone-ways.ts";
import { readFreeSpace } from "./dictation/downloads.ts";
import { isSystemError } from "./exit.ts";
import { folderExists, type Folders } from "./folders.ts";
import { untilAborted } from "./forge-run.ts";
import { gitMessage, type RunGit } from "./git-run.ts";
import { authenticationMessage, withoutRemotes } from "./git-write.ts";
import { isLocalAbsolutePath, nativePlatform } from "./host-paths.ts";
import { MethodError } from "./method-error.ts";
import type { Projects } from "./projects.ts";
import type { SessionClock } from "./timeline.ts";

const maxRecordBytes = 64 * 1024;
/** How many names are tried after the repository's own is taken. */
const maxNames = 99;
const limitMs = 60 * 60 * 1000;
const folderFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const identitySchema = z.strictObject({
  dev: z.string().regex(/^\d{1,20}$/),
  ino: z.string().regex(/^\d{1,20}$/),
  birth: z.string().regex(/^-?\d{1,20}$/),
});
const cloneId = z.uuid();
const recordsSchema = (platform: NodeJS.Platform) =>
  z
    .array(
      z.strictObject({
        id: cloneId,
        parent: realPathSchema.refine(
          (path) => isLocalAbsolutePath(path, platform) && !controlCharacter.test(path),
        ),
        directory: identitySchema,
        temporary: identitySchema,
      }),
    )
    .max(maxRunningClones);
type RecordEntry = z.output<ReturnType<typeof recordsSchema>>[number];

function identity(stats: BigIntStats) {
  return { dev: String(stats.dev), ino: String(stats.ino), birth: String(stats.birthtimeNs) };
}

function same(stats: BigIntStats, expected: RecordEntry["temporary"]): boolean {
  return (
    stats.isDirectory() &&
    String(stats.dev) === expected.dev &&
    String(stats.ino) === expected.ino &&
    String(stats.birthtimeNs) === expected.birth
  );
}

function descriptor(folder: FileHandle): string {
  return `/proc/self/fd/${folder.fd}`;
}

function changed(): MethodError {
  return new MethodError(errorCode.failed, "The clone folder or its parent changed.");
}

async function checkedParent(record: Pick<RecordEntry, "parent" | "directory">) {
  const handle = await open(record.parent, folderFlags);
  try {
    if (
      (await realpath(descriptor(handle))) !== record.parent ||
      !same(await handle.stat({ bigint: true }), record.directory)
    )
      throw changed();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

const absent = Symbol("missing temporary folder");

async function withTemporary<T>(
  record: RecordEntry,
  work: (parent: FileHandle, temporary: FileHandle, path: string) => Promise<T>,
): Promise<T> {
  const parent = await checkedParent(record);
  try {
    const path = join(descriptor(parent), temporaryName(record.id));
    const temporary = await open(path, folderFlags).catch((error: unknown) => {
      if (isSystemError(error) && error.code === "ENOENT") throw absent;
      throw error;
    });
    try {
      if (!same(await temporary.stat({ bigint: true }), record.temporary)) throw changed();
      return await work(parent, temporary, path);
    } finally {
      await temporary.close();
    }
  } finally {
    await parent.close();
  }
}

async function cleanup(record: RecordEntry): Promise<boolean> {
  try {
    await withTemporary(record, async (_parent, temporary, path) => {
      const folder = descriptor(temporary);
      const entries = await opendir(folder, { encoding: "buffer" as BufferEncoding });
      for await (const entry of entries) {
        await rm(Buffer.concat([Buffer.from(folder + "/"), entry.name as unknown as Buffer]), {
          recursive: true,
          force: true,
        });
      }
      if (!same(await lstat(path, { bigint: true }), record.temporary)) throw changed();
      await rmdir(path);
    });
    return true;
  } catch (error) {
    return error === absent;
  }
}

export async function readRecords(
  file: string,
  platform: NodeJS.Platform = nativePlatform,
): Promise<RecordEntry[]> {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!handle) return [];
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Invalid clone records");
    const bytes = Buffer.alloc(maxRecordBytes + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > maxRecordBytes) throw new Error("Clone records are too large");
    return recordsSchema(platform).parse(
      JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes.subarray(0, size))),
    );
  } finally {
    await handle.close();
  }
}

export async function saveRecords(
  file: string,
  records: RecordEntry[],
  platform: NodeJS.Platform = nativePlatform,
) {
  const data = JSON.stringify(recordsSchema(platform).parse(records));
  if (Buffer.byteLength(data) > maxRecordBytes) throw new Error("Clone records are too large");
  const next = file + "." + randomUUID();
  try {
    await writeFile(next, data, { mode: fileMode(next), flag: "wx" });
    await rename(next, file);
  } finally {
    await unlink(next).catch(() => {});
  }
}

export async function recoverClones(dataDir: string): Promise<void> {
  const file = join(dataDir, "clones.json");
  let records: RecordEntry[];
  try {
    records = await readRecords(file);
  } catch (error) {
    if (isSystemError(error) && error.code !== "ELOOP" && error.code !== "ENXIO") throw error;
    let keptFolder = false;
    for await (const entry of await opendir(dataDir)) {
      if (!/^clones\.json\.bad-\d+$/.test(entry.name)) continue;
      if (entry.isDirectory()) keptFolder = true;
      else await unlink(join(dataDir, entry.name));
    }
    if (keptFolder && !(await lstat(file)).isDirectory()) await unlink(file);
    else await rename(file, file + ".bad-" + Date.now());
    return;
  }
  const kept = [];
  for (const record of records) if (!(await cleanup(record))) kept.push(record);
  if (kept.length !== records.length) await saveRecords(file, kept);
}

// Node's rename replaces an existing empty directory. GNU mv -nT leaves the source in
// place on a collision and can still exit successfully.
async function publish(
  parent: FileHandle,
  temporary: FileHandle,
  name: string,
  signal: AbortSignal,
) {
  const source = join(descriptor(temporary), "repo");
  const checkout = await open(source, folderFlags);
  try {
    const original = identity(await checkout.stat({ bigint: true }));
    signal.throwIfAborted();
    const result = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        "/usr/bin/mv",
        ["-nT", "--", "/proc/self/fd/3/repo", "/proc/self/fd/4/" + name],
        {
          stdio: ["ignore", "ignore", "ignore", temporary.fd, parent.fd],
          env: {},
        },
      );
      child.once("error", reject);
      child.once("close", resolve);
    });
    const destination = await lstat(join(descriptor(parent), name), { bigint: true });
    if (!same(destination, original)) throw folderExists(name);
    if (result !== 0) throw changed();
    return { handle: checkout, original };
  } catch (error) {
    await checkout.close();
    throw error;
  }
}

async function checkoutLocation(
  checkout: Awaited<ReturnType<typeof publish>>,
  destination: string,
) {
  try {
    const path = await readlink(descriptor(checkout.handle));
    if (same(await lstat(path, { bigint: true }), checkout.original)) {
      if (path === destination) return "The complete clone remains in the requested folder.";
      if (!controlCharacter.test(path) && Array.from(path).length <= 400)
        return `The complete clone is now at ${path}.`;
    }
  } catch {
    // Linux appends " (deleted)" to the descriptor link after removal.
  }
  return "The checkout finished, but its current location could not be confirmed.";
}

const phases = [
  ["Enumerating objects", "counting"],
  ["Counting objects", "counting"],
  ["Compressing objects", "compressing"],
  ["Receiving objects", "receiving"],
  ["Resolving deltas", "resolving"],
  ["Updating files", "checking-out"],
] as const;
const units = ["bytes", "KiB", "MiB", "GiB", "TiB", "PiB"];
type Progress = Pick<Clone, "phase" | "percent" | "received" | "bytesPerSecond">;

function amount(match: RegExpExecArray | null) {
  if (!match) return null;
  const power = units.indexOf(match[2]!);
  const bytes = Math.round(Number(match[1]) * 1024 ** power);
  return power >= 0 && Number.isSafeInteger(bytes) ? bytes : null;
}

function phaseOf(text: string) {
  const line = text.replace(/^remote: /, "");
  return phases.find(([prefix]) => line.startsWith(prefix + ":"))?.[1];
}

export function cloneSnapshot(clones: Clone[], details: boolean) {
  if (details) return { clones };
  return { clones: clones.map(({ bytesPerSecond: _speed, gitDetails: _details, ...job }) => job) };
}

const diagnosticLimit = 64 * 1024;

function progressReader(update: (progress: Progress) => void, report: (line: string) => void) {
  let line = "";
  let length = 0;
  let carriage = false;
  let received: number | null = null;
  function parse() {
    const text = line
      .slice(0, 256)
      .replace(/^remote: /, "")
      .trimEnd();
    const phase = phaseOf(text);
    if (!phase) {
      if (length <= diagnosticLimit) report(line);
      return;
    }
    const percent = Number(/:\s*(\d+)%/.exec(text)?.[1]);
    let bytesPerSecond = null;
    if (phase === "receiving") {
      received = amount(/,\s*(\d+(?:\.\d+)?) (\w+)(?=\s*(?:\||,|$))/.exec(text)) ?? received;
      bytesPerSecond = amount(/\|\s*(\d+(?:\.\d+)?) (\w+)\/s\b/.exec(text));
    }
    update({ phase, percent: percent <= 100 ? percent : null, received, bytesPerSecond });
  }
  return (text: string) => {
    for (const char of text) {
      if (char === "\r" || char === "\n") {
        if (length) parse();
        else if (char === "\r" || !carriage) report("");
        carriage = char === "\r";
        line = "";
        length = 0;
      } else {
        if (length < diagnosticLimit) line += char;
        length++;
      }
    }
  };
}

function gitFailure(
  stderr: string,
  host: string,
  url: string,
  path: string,
  parent: string,
  temp: string,
) {
  const auth = authenticationMessage(stderr, host);
  if (auth) return new MethodError(errorCode.authenticationFailed, auth);
  if (
    /Repository not found|does not appear to be a git repository|HTTP(?:\/[^\s]+)?\s+404\b|returned error: 404/i.test(
      stderr,
    )
  )
    return new MethodError(
      errorCode.notFound,
      "There is no repository at that URL, or this connection is not allowed to see it.",
    );
  if (
    /Could not resolve host|Connection refused|Connection timed out|Network is unreachable/i.test(
      stderr,
    )
  )
    return new MethodError(
      errorCode.networkFailed,
      `This connection's computer could not reach ${host}.`,
    );
  if (/fetch\.fsckObjects|transfer\.fsckObjects|fsck error/i.test(stderr))
    return new MethodError(
      errorCode.gitFailed,
      "The repository holds damaged objects, so it was not cloned.",
    );
  return new MethodError(
    errorCode.gitFailed,
    gitMessage(redacted(stderr, url, path, parent, temp)),
  );
}

function redacted(stderr: string, url: string, path: string, parent: string, temp: string) {
  const hidden = new Set([path]);
  try {
    hidden.add(decodeURIComponent(path));
  } catch {
    // Git also accepts literal percent signs in repository paths.
  }
  const paths = Array.from(hidden, (value) => value.replace(/^\/+/, "")).filter(Boolean);
  const alternatives = (values: string[]) =>
    values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const local = alternatives([join(temp, "repo"), temp, parent]);
  const remote = paths.length
    ? `(?<![\\p{L}\\p{N}_-])/?(?:${alternatives(paths)})(?![\\p{L}\\p{N}_-])`
    : "/+";
  const pattern = new RegExp(`the remote|(${local})|${remote}`, "gu");
  const text = withoutRemotes(stderr, [url]).replace(
    pattern,
    (value, folder: string | undefined) => {
      if (value === "the remote") return value;
      return folder ? "the folder" : "the file";
    },
  );
  return text.replace(/:\/\/[^\s/]*@/g, "://***@");
}

function diagnosis(stderr: string, url: string, path: string, parent: string, temp: string) {
  const clean = stderr.replace(/\r\n?/g, "\n").replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, "");
  const lines = clean
    .split("\n")
    .filter(
      (line) =>
        !phaseOf(line.trimStart()) &&
        !/^(?:Cloning into |remote: Total |Checking connectivity)/.test(line),
    );
  const text = redacted(lines.join("\n"), url, path, parent, temp).trim();
  return Array.from(text).slice(0, 16384).join("") || null;
}

function deadline() {
  return new MethodError(
    errorCode.timedOut,
    "The clone did not finish within 60 minutes and was stopped.",
  );
}

const takenCodes: ReadonlySet<string> = new Set([errorCode.alreadyExists, errorCode.alreadyAdded]);

const cancelled = Symbol("cancelled");
type Running = Extract<Clone, { state: "running" }>;
interface Job {
  ways: CloneWays;
  state: Running;
  pending?: Progress;
  details?: string | null;
  controller: AbortController;
  finished: Promise<void>;
}

interface CloneOptions {
  dataDir: string;
  log: (line: string) => void;
  folders: Folders;
  projects: Projects;
  runGit: RunGit;
  clock: SessionClock;
  processes: AgentProcessRecorder;
  freeSpace?: typeof readFreeSpace;
  ways?: CloneWays;
}

export class Clones {
  #options: CloneOptions;
  #running = new Map<string, Job>();
  #ended: Clone[] = [];
  #listeners = new Set<(clones: Clone[]) => void>();
  #writing = Promise.resolve();
  #stopping = false;

  constructor(options: CloneOptions) {
    this.#options = options;
  }

  get busy(): boolean {
    return this.#running.size > 0;
  }

  list(): Clone[] {
    return [...Array.from(this.#running.values(), (job) => job.state).reverse(), ...this.#ended];
  }

  subscribe(listener: (clones: Clone[]) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #send() {
    const clones = this.list();
    for (const listener of this.#listeners) listener(clones);
  }

  async cancel(id: string) {
    const job = this.#running.get(id);
    job?.controller.abort(cancelled);
    await job?.finished;
    return {};
  }

  async stop() {
    this.#stopping = true;
    await Promise.all(Array.from(this.#running.keys(), (id) => this.cancel(id)));
  }

  /** The names a clone may get: the one asked for, or the repository's and what follows it. */
  #names(asked: string | undefined, path: string): string[] {
    if (asked !== undefined) return [asked];
    const own = folderNameSchema.safeParse(cloneFolderName(path));
    if (!own.success)
      throw new MethodError(
        errorCode.notAllowed,
        "This address gives no name for the folder. Choose one.",
      );
    return Array.from({ length: maxNames }, (_, at) => (at ? `${own.data}-${at + 1}` : own.data));
  }

  /** The first name that is free, reserved by no clone and the folder of no project. */
  async #destination(names: readonly string[], path: string | undefined, id: string) {
    const { folders, projects } = this.#options;
    let taken: unknown;
    for (const name of names) {
      try {
        const { parent, stats } = await folders.checkCloneParent(path, name, temporaryName(id));
        for (const { state } of this.#running.values()) {
          if (state.parent === parent && state.name === name) throw folderExists(name);
        }
        projects.checkAdd(join(parent, name));
        return { name, parent, stats };
      } catch (error) {
        if (!(error instanceof MethodError) || !takenCodes.has(error.code)) throw error;
        taken = error;
      }
    }
    throw taken;
  }

  async start(
    { url, name: asked, parent: path }: ParsedParams<"projects.clone">,
    ways: CloneWays = this.#options.ways ?? plainWays,
  ) {
    if (windowsFiles())
      throw new MethodError(errorCode.unsupported, "Cloning projects is unavailable on Windows.");
    const { clock, log } = this.#options;
    const startedAt = clock.now();
    const address = cloneAddress(url);
    if ("error" in address) throw new MethodError(errorCode.invalidUrl, address.error);
    const id = randomUUID();
    const names = this.#names(asked, address.path);
    const { name, parent, stats } = await this.#destination(names, path, id);
    if (this.#running.size >= maxRunningClones)
      throw new MethodError(
        errorCode.tooManyClones,
        "Two clones are already running on this connection. Wait for one to finish.",
      );
    if (this.#stopping) throw new MethodError(errorCode.failed, "The server is stopping.");
    const state: Running = {
      id,
      url,
      name,
      parent,
      startedAt,
      state: "running",
      phase: "connecting",
      percent: null,
      received: null,
      bytesPerSecond: null,
      gitDetails: null,
      endedAt: null,
      project: null,
      code: null,
      message: null,
    };
    const job: Job = {
      ways,
      state,
      controller: new AbortController(),
      finished: Promise.resolve(),
    };
    this.#running.set(id, job);
    log(`Started clone ${id} from ${address.host}`);
    job.finished = this.#run(job, identity(stats));
    this.#send();
    return { clone: id };
  }

  #updateRecords(change: (records: RecordEntry[]) => RecordEntry[]) {
    const file = join(this.#options.dataDir, "clones.json");
    const update = this.#writing.then(async () => {
      await saveRecords(file, change(await readRecords(file)));
    });
    this.#writing = update.catch(() => {});
    return update;
  }

  async #checkout(job: Job, directory: RecordEntry["directory"]) {
    const { clock } = this.#options;
    const { id, name, parent, startedAt } = job.state;
    const { signal } = job.controller;
    const timer = clock.setTimeout(
      () => job.controller.abort(deadline()),
      Math.max(0, startedAt + limitMs - clock.now()),
    );
    let record: RecordEntry | undefined;
    let recorded = false;
    try {
      const handle = await checkedParent({ parent, directory });
      try {
        signal.throwIfAborted();
        const path = join(descriptor(handle), temporaryName(id));
        await mkdir(path, { mode: folderMode(path) });
        const stats = await lstat(path, { bigint: true });
        if (!stats.isDirectory()) throw changed();
        const entry = { parent, directory, id, temporary: identity(stats) };
        record = entry;
        await this.#updateRecords((records) => [...records, entry]);
        recorded = true;
      } finally {
        await handle.close();
      }
      await withTemporary(record, async (_parent, temporary) => {
        await mkdir(join(descriptor(temporary), "template"), {
          mode: folderMode(join(descriptor(temporary), "template")),
        });
      });
      signal.throwIfAborted();
      await this.#clone(job);
      return await withTemporary(record, (folder, temporary) =>
        publish(folder, temporary, name, signal),
      );
    } finally {
      clock.clearTimeout(timer);
      if (record && (await cleanup(record)) && recorded) {
        await this.#updateRecords((records) => records.filter((entry) => entry.id !== id)).catch(
          () => {},
        );
      }
    }
  }

  async #run(job: Job, directory: RecordEntry["directory"]) {
    const { clock, folders, projects, log } = this.#options;
    const { id, parent, name } = job.state;
    const destination = join(parent, name);
    let checkedOut: Awaited<ReturnType<typeof publish>> | undefined;
    let end: Clone;
    try {
      checkedOut = await this.#checkout(job, directory);
      const path = await folders.checkProjectFolder(destination);
      if (path !== destination || !same(await lstat(path, { bigint: true }), checkedOut.original))
        throw changed();
      const project = projects.add(path).id;
      end = { ...job.state, state: "done", project, endedAt: clock.now() };
    } catch (error) {
      const endedAt = clock.now();
      if (error === cancelled) end = { ...job.state, state: "cancelled", endedAt };
      else {
        const problem =
          error instanceof MethodError
            ? error
            : new MethodError(errorCode.failed, "The clone could not be completed.");
        const code = cloneFailureSchema.safeParse(problem.code).data ?? errorCode.failed;
        const text = checkedOut
          ? (await checkoutLocation(checkedOut, destination)) + " " + problem.message
          : code === errorCode.timedOut
            ? deadline().message
            : problem.message;
        const message = Array.from(text.replace(/\p{Cc}/gu, " "))
          .slice(0, 500)
          .join("");
        end = { ...job.state, state: "failed", endedAt, code, message };
      }
    } finally {
      await checkedOut?.handle.close();
    }
    if (job.pending) end = { ...end, ...job.pending };
    end.bytesPerSecond = null;
    if (end.state === "failed") end.gitDetails = job.details ?? null;
    this.#running.delete(id);
    this.#ended.unshift(end);
    this.#ended.length = Math.min(this.#ended.length, maxEndedClones);
    log(`Ended clone ${id}: ${end.state} ${end.code ?? "-"}`);
    this.#send();
  }

  /** Goes the ways to the repository in order, until one works or none is left. */
  async #clone(job: Job) {
    const { ways, state, controller } = job;
    const { url } = state;
    const { signal } = controller;
    const waiting = await untilAborted(ways.of(url), signal);
    let refused: MethodError | undefined;
    for (let way = waiting.shift(); way; way = waiting.shift()) {
      try {
        return await this.#git(job, way);
      } catch (error) {
        if (signal.aborted || !(error instanceof MethodError)) throw error;
        if (isRefusal(error)) refused = error;
        if (waiting.length && mayGoAnotherWay(error)) continue;
        if (!refused || !mayGoAnotherWay(error)) throw error;
        throw (await untilAborted(ways.refusal(url), signal)) ?? refused;
      }
    }
    throw new Error("There is no way to clone");
  }

  async #git(job: Job, { url, options }: CloneWay) {
    const { clock, runGit, processes, freeSpace = readFreeSpace } = this.#options;
    const { parent, id, startedAt } = job.state;
    const address = cloneAddress(url);
    if ("error" in address) throw new MethodError(errorCode.invalidUrl, address.error);
    const temp = join(parent, temporaryName(id));
    const { controller } = job;
    const { signal } = controller;
    let checking = true;
    let diskTimer: unknown;
    const checkSpace = async () => {
      const bytes = await freeSpace(parent).catch(() => undefined);
      if (!checking || signal.aborted) return;
      if (bytes === undefined)
        controller.abort(
          new MethodError(errorCode.failed, "Could not check the disk space for the clone."),
        );
      else if (bytes < 1024 ** 3)
        controller.abort(
          new MethodError(errorCode.noSpace, "The disk is almost full, so the clone was stopped."),
        );
      else diskTimer = clock.setTimeout(() => void checkSpace(), 5000);
    };
    let progressTimer: unknown;
    let diagnostic = "";
    let streamed = false;
    const progress = progressReader(
      (progress) => {
        job.pending = progress;
        if (progressTimer !== undefined) return;
        progressTimer = clock.setTimeout(() => {
          progressTimer = undefined;
          const latest = job.pending!;
          const { phase, percent, received } = job.state;
          if (
            latest.phase === phase &&
            latest.percent === percent &&
            latest.received === received &&
            latest.bytesPerSecond === job.state.bytesPerSecond
          )
            return;
          job.state = { ...job.state, ...latest };
          this.#send();
        }, 250);
      },
      (line) => {
        if ((line || diagnostic) && diagnostic.length < diagnosticLimit) diagnostic += line + "\n";
      },
    );
    const onStderr = (chunk: string) => {
      streamed = true;
      progress(chunk);
    };
    try {
      await Promise.race([checkSpace(), aborted(signal, job)]);
      signal.throwIfAborted();
      const output = await runGit({
        cwd: parent,
        startedAt,
        timeLimitMs: limitMs,
        maxStdout: 0,
        overflow: "drop",
        signal,
        clone: { processes, onStderr },
        args: [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "submodule.recurse=false",
          "-c",
          "hook.reference-transaction.enabled=false",
          "-c",
          "hook.post-index-change.enabled=false",
          "-c",
          "hook.post-checkout.enabled=false",
          "-c",
          "hook.pre-auto-gc.enabled=false",
          "-c",
          "credential.interactive=false",
          "-c",
          "fetch.fsckObjects=true",
          ...options,
          "clone",
          "--progress",
          "--origin=origin",
          "--no-recurse-submodules",
          "--template=" + join(temp, "template"),
          "--",
          url,
          join(temp, "repo"),
        ],
      });
      progress("\n");
      if (output.code !== 0) {
        job.details = diagnosis(
          streamed ? diagnostic : output.stderr,
          url,
          address.path,
          parent,
          temp,
        );
        throw gitFailure(output.stderr, address.host, url, address.path, parent, temp);
      }
      job.details = null;
    } finally {
      checking = false;
      clock.clearTimeout(diskTimer);
      clock.clearTimeout(progressTimer);
    }
  }
}
