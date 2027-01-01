import {
  folderMode,
  fileMode,
  windowsFiles,
  requireDescriptors,
  owned,
  tightenFolder,
  tightenHandle,
} from "./private-files.ts";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import type { Forge, ForgeRepository, ForgeRequest } from "./forge.ts";
import {
  diskFailure,
  logCapacity,
  LogFileError,
  LogWriter,
  type LogIndex,
} from "./forge-log-file.ts";
import { ForgeSlots } from "./forge-slots.ts";
import { untilAborted } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";
import { repositoryKey } from "./repository-key.ts";

export const logLimits = { capacity: logCapacity, bytes: 512 * 1024 * 1024, jobs: 200 };

function folder(path: string, uid: number | undefined) {
  try {
    mkdirSync(path, { mode: folderMode(path) });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  const fd = openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (!owned(fstatSync(fd), uid)) throw diskFailure();
    tightenFolder(fd);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function directory(dataDir: string, uid: number | undefined) {
  const parent = folder(join(dataDir, "cache"), uid);
  try {
    const fd = folder("/proc/self/fd/" + parent + "/forge-logs", uid);
    try {
      const path = "/proc/self/fd/" + fd;
      for (const name of readdirSync(path))
        rmSync(join(path, name), { recursive: true, force: true });
      return fd;
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  } finally {
    closeSync(parent);
  }
}

interface Entry {
  key: string;
  forge: Forge;
  repository: string;
  path: string;
  bytes: number;
  users: number;
  controller: AbortController;
  pending?: Promise<void>;
  providerStarted: boolean;
  index?: LogIndex;
  inode?: bigint;
}

interface Context {
  forge: Forge;
  repo: ForgeRepository;
  login: string;
  job: string;
  request: ForgeRequest;
  refresh: boolean;
  check: () => void;
}

function changed() {
  return new MethodError(errorCode.forgeFailed, "Access to this job changed. Load it again.");
}

export type LogReader<T> = (file: FileHandle, index: LogIndex, valid: () => void) => Promise<T>;

export class LogCache {
  #directory?: number;
  #directoryFailed = false;
  #slots = new ForgeSlots();
  #limits: typeof logLimits;
  #entries = new Map<string, Entry>();
  #files = new Set<Entry>();
  #bytes = 0;
  #listeners = new Map<Forge, () => void>();

  constructor(dataDir: string, uid: number | undefined, limits = logLimits) {
    this.#limits = limits;
    if (uid === undefined || windowsFiles()) return;
    try {
      requireDescriptors();
      this.#directory = directory(dataDir, uid);
    } catch {
      this.#directory = undefined;
    }
  }

  close() {
    for (const unsubscribe of this.#listeners.values()) unsubscribe();
    if (this.#directory !== undefined) closeSync(this.#directory);
    this.#directory = undefined;
  }

  #drop(entry: Entry, reason = changed()) {
    if (this.#entries.get(entry.key) === entry) this.#entries.delete(entry.key);
    entry.controller.abort(reason);
    if (!entry.users && this.#files.has(entry)) {
      try {
        rmSync(entry.path, { force: true });
      } catch {
        this.#directoryFailed = true;
        return;
      }
      this.#files.delete(entry);
      this.#bytes -= entry.bytes;
    }
  }

  #reserve(bytes: number, files: number) {
    while (
      this.#bytes + bytes > this.#limits.bytes ||
      this.#files.size + files > this.#limits.jobs
    ) {
      const oldest = Array.from(this.#entries.values()).find((entry) => !entry.users);
      if (!oldest)
        throw new MethodError(
          errorCode.forgeBusy,
          "The job log cache is busy. Try again in a moment.",
        );
      this.#drop(oldest);
      if (this.#directoryFailed) throw diskFailure();
    }
    if (this.#directoryFailed) throw diskFailure();
    this.#bytes += bytes;
  }

  #entry(context: Context) {
    const { forge, repo, login, job, refresh } = context;
    if (forge.cache.login !== login) throw changed();
    if (this.#directory === undefined) throw diskFailure();
    if (!this.#listeners.has(forge)) {
      this.#listeners.set(
        forge,
        forge.cache.onInvalidate((repository, reason) => {
          for (const entry of this.#files)
            if (entry.forge === forge && (!repository || entry.repository === repository))
              this.#drop(entry, reason);
        }),
      );
    }
    const repository = repositoryKey(repo);
    const key = JSON.stringify([forge.id, repository, login, job]);
    const previous = this.#entries.get(key);
    if (previous) {
      if (!refresh) {
        this.#entries.delete(key);
        this.#entries.set(key, previous);
        return previous;
      }
      if (!previous.users) this.#drop(previous);
    }
    this.#reserve(0, 1);
    const entry: Entry = {
      key,
      forge,
      repository,
      path: "/proc/self/fd/" + this.#directory + "/" + randomUUID(),
      bytes: 0,
      providerStarted: false,
      users: 0,
      controller: new AbortController(),
    };
    this.#entries.set(key, entry);
    this.#files.add(entry);
    entry.pending = this.#download(entry, context)
      .catch((error: unknown) => {
        this.#drop(entry);
        throw error;
      })
      .finally(() => {
        entry.pending = undefined;
      });
    return entry;
  }

  async #download(entry: Entry, { request, forge, repo, job, check: deadline }: Context) {
    request.signal = entry.controller.signal;
    const check = () => {
      request.signal.throwIfAborted();
      deadline();
    };
    const file = await open(entry.path, "wx+", fileMode(entry.path));
    try {
      await tightenHandle(file);
      entry.inode = (await file.stat({ bigint: true })).ino;
      const writer = new LogWriter(
        file,
        check,
        (size) => {
          this.#reserve(size - entry.bytes, 0);
          entry.bytes = size;
        },
        this.#limits.capacity,
      );
      check();
      entry.providerStarted = true;
      await forge.downloadLog(repo, job, (chunk) => writer.write(chunk), request);
      check();
      entry.index = await writer.finish();
    } finally {
      await file.close();
    }
  }

  async #access(entry: Entry, { forge, repo, job, request }: Context) {
    try {
      await forge.downloadLog(repo, job, null, request);
    } catch (error) {
      if (
        error instanceof MethodError &&
        (error.code === errorCode.notFound || error.code === errorCode.forgeNoPermission)
      )
        this.#drop(entry);
      throw error;
    }
  }

  async use<T>(context: Context, read: LogReader<T>) {
    const { request, forge } = context;
    const signal = request.signal;
    signal.throwIfAborted();
    const entry = this.#entry(context);
    entry.users++;
    const valid = () => {
      signal.throwIfAborted();
      entry.controller.signal.throwIfAborted();
      context.check();
    };
    let acquired = false;
    try {
      const pending = entry.pending;
      if (pending && entry.providerStarted) await this.#access(entry, context);
      if (pending) await untilAborted(pending, signal);
      await this.#slots.acquire(
        AbortSignal.any([signal, entry.controller.signal, forge.cache.rateLimitSignal]),
      );
      acquired = true;
      valid();
      if (!pending) await this.#access(entry, context);
      valid();
      const file = await open(
        entry.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      let value: T;
      try {
        const stat = await file.stat({ bigint: true });
        if (
          !stat.isFile() ||
          stat.ino !== entry.inode ||
          stat.nlink !== 1n ||
          stat.size !== BigInt(entry.bytes)
        )
          throw diskFailure();
        value = await read(file, entry.index!, valid);
      } finally {
        await file.close();
      }
      valid();
      return value;
    } catch (error) {
      if (error instanceof LogFileError || (!(error instanceof MethodError) && !signal.aborted)) {
        this.#drop(entry);
        throw diskFailure();
      }
      throw error;
    } finally {
      if (acquired) this.#slots.release();
      if (
        !--entry.users &&
        (entry.pending || entry.controller.signal.aborted || this.#entries.get(entry.key) !== entry)
      ) {
        entry.controller.abort(signal.reason ?? changed());
        await entry.pending?.catch(() => {});
        this.#drop(entry);
      }
    }
  }
}
