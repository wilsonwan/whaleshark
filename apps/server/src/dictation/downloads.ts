import { openPrivate, windowsFiles, tightenHandle } from "../private-files.ts";
import { constants, lstatSync, renameSync, rmSync } from "node:fs";
import { statfs, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { isSystemError, osReason } from "../exit.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { httpsSource, type DownloadReply, type DownloadSource } from "./download-source.ts";
import { messageText } from "./message-text.ts";
import { hasChecksum, type ModelFiles } from "./model-files.ts";
import { modelFileUrl, type DownloadFile } from "./models.ts";

export const stallMs = 60_000;
export const maxRedirects = 5;
export const reservedBytes = 1024 ** 3;
export const progressIntervalMs = 250;
const messageLimit = 300;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export type DownloadErrorCode = "no_space" | "checksum_mismatch" | "download_failed";

/** A download that failed. Its message is cut to 300 characters and holds printable ASCII only. */
export class DownloadError extends Error {
  readonly code: DownloadErrorCode;

  constructor(code: DownloadErrorCode, message: string) {
    super(messageText(message, messageLimit));
    this.name = "DownloadError";
    this.code = code;
  }
}

export class DownloadCancelled extends Error {
  constructor() {
    super("The download was cancelled");
    this.name = "DownloadCancelled";
  }
}

export interface PartWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/**
 * Opens a `.part` with mode 0600, to append to it or, when `append` is false, to empty it. It
 * never writes through a symbolic link: a `.part` that is not a regular file is replaced.
 */
export type OpenPart = (path: string, append: boolean) => Promise<PartWriter>;

export async function openPartFile(path: string, append: boolean): Promise<PartWriter> {
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_NONBLOCK |
    (append ? constants.O_APPEND : constants.O_TRUNC);
  let handle = await openRegular(path, flags);
  if (handle === undefined) {
    rmSync(path, { recursive: true, force: true });
    handle = await openRegular(path, flags);
  }
  if (handle === undefined) throw new Error(`${path} cannot be opened as a regular file`);
  const opened = handle;
  try {
    await tightenHandle(opened);
  } catch (error) {
    await opened.close();
    throw error;
  }
  return { write: (chunk) => opened.writeFile(chunk), close: () => opened.close() };
}

/** `ELOOP`: a symbolic link. `EISDIR`: a folder. `ENXIO`: a socket, or a FIFO no one reads. */
const notRegularCodes = new Set(["ELOOP", "EISDIR", "ENXIO"]);

async function openRegular(path: string, flags: number): Promise<FileHandle | undefined> {
  try {
    return await openPrivate(path, flags);
  } catch (error) {
    if (!windowsFiles() && isSystemError(error) && notRegularCodes.has(error.code))
      return undefined;
    throw error;
  }
}

/**
 * The bytes available to this user on the file system of the folder, or of the nearest folder
 * above it that exists. `undefined` when they cannot be read.
 */
export async function readFreeSpace(path: string): Promise<number | undefined> {
  for (let folder = path; ; folder = dirname(folder)) {
    try {
      const stats = await statfs(folder);
      return stats.bavail * stats.bsize;
    } catch (error) {
      const missing = isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR");
      if (!missing || folder === dirname(folder)) return undefined;
    }
  }
}

export interface DownloaderOptions {
  folder: ModelFiles;
  source?: DownloadSource;
  clock?: SessionClock;
  freeSpace?: (path: string) => Promise<number | undefined>;
  openPart?: OpenPart;
  log: (line: string) => void;
}

export interface DownloadOptions {
  /**
   * Aborting it ends the download. When its reason is a `DownloadCancelled` the `.part` is deleted
   * and the download rejects with that reason. For any other reason the `.part` is kept and the
   * download rejects with that reason, or with an `AbortError` when there is none.
   */
  signal: AbortSignal;
  /** Called with the bytes received and the total of every file of the call. */
  onProgress: (received: number, total: number) => void;
  /** How many calls of `onProgress` there are at most for all files. 100 unless given. */
  progressSteps?: number;
  onInstalled?: (file: DownloadFile) => void;
}

function partSize(path: string): number {
  try {
    const stats = lstatSync(path);
    return stats.isFile() ? stats.size : 0;
  } catch {
    return 0;
  }
}

function formatSize(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

function describe(error: unknown): string {
  const reason = osReason(error);
  const cause = error instanceof Error ? error.cause : undefined;
  return cause === undefined ? reason : `${reason}: ${osReason(cause)}`;
}

async function discard(body: AsyncIterable<Uint8Array>): Promise<void> {
  try {
    await body[Symbol.asyncIterator]().return?.();
  } catch {
    return;
  }
}

class ProgressReporter {
  readonly #clock: SessionClock;
  readonly #total: number;
  readonly #steps: number;
  readonly #report: (received: number, total: number) => void;
  #lastAt = -Infinity;
  #lastStep = -1;

  constructor(
    clock: SessionClock,
    total: number,
    steps: number,
    report: (received: number, total: number) => void,
  ) {
    this.#clock = clock;
    this.#steps = steps;
    this.#total = total;
    this.#report = report;
  }

  update(received: number): void {
    const step = Math.floor((received * this.#steps) / this.#total);
    const now = this.#clock.now();
    if (step <= this.#lastStep || now - this.#lastAt < progressIntervalMs) return;
    this.#lastStep = step;
    this.#lastAt = now;
    this.#report(received, this.#total);
  }

  finish(): void {
    this.#report(this.#total, this.#total);
  }
}

class StallTimer {
  readonly #clock: SessionClock;
  readonly #onStall: () => void;
  #handle: unknown;

  constructor(clock: SessionClock, onStall: () => void) {
    this.#clock = clock;
    this.#onStall = onStall;
  }

  arm(): void {
    this.disarm();
    this.#handle = this.#clock.setTimeout(this.#onStall, stallMs);
  }

  disarm(): void {
    if (this.#handle !== undefined) this.#clock.clearTimeout(this.#handle);
    this.#handle = undefined;
  }
}

interface Transfer {
  signal: AbortSignal;
  stall: StallTimer;
  requestSignal: AbortSignal;
}

function requireHttps(url: URL): void {
  if (url.protocol !== "https:") {
    throw new DownloadError(
      "download_failed",
      `Refused an address that is not https: ${url.protocol}`,
    );
  }
}

function redirectTarget(from: URL, location: string | undefined): URL {
  if (location === undefined)
    throw new DownloadError("download_failed", "A redirect has no location");
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    throw new DownloadError("download_failed", "A redirect has an address that is not valid");
  }
  requireHttps(target);
  return target;
}

function rightRange(reply: DownloadReply, file: DownloadFile, offset: number): boolean {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(reply.contentRange ?? "");
  return (
    match !== null &&
    Number(match[1]) === offset &&
    Number(match[2]) === file.bytes - 1 &&
    Number(match[3]) === file.bytes
  );
}

/** Downloads model files to a `ModelFiles` folder, one at a time, resuming what it can. */
export class Downloader {
  readonly #folder: ModelFiles;
  readonly #source: DownloadSource;
  readonly #clock: SessionClock;
  readonly #freeSpace: (path: string) => Promise<number | undefined>;
  readonly #openPart: OpenPart;
  readonly #log: (line: string) => void;

  constructor(options: DownloaderOptions) {
    this.#folder = options.folder;
    this.#source = options.source ?? httpsSource;
    this.#clock = options.clock ?? systemSessionClock;
    this.#freeSpace = options.freeSpace ?? readFreeSpace;
    this.#openPart = options.openPart ?? openPartFile;
    this.#log = options.log;
  }

  /**
   * Rejects with a `DownloadError` `no_space` when the free space is less than the bytes still to
   * download, less what the `.part` files hold, plus 1 GiB. It passes when the space cannot be read.
   */
  async checkSpace(files: readonly DownloadFile[]): Promise<void> {
    let remaining = 0;
    for (const file of files) {
      if (this.#folder.isPresent(file)) continue;
      const part = partSize(`${this.#folder.path(file)}.part`);
      remaining += part <= file.bytes ? file.bytes - part : file.bytes;
    }
    const free = await this.#freeSpace(this.#folder.directory);
    if (free === undefined || free >= remaining + reservedBytes) return;
    throw new DownloadError(
      "no_space",
      `Not enough free disk space: ${formatSize(remaining + reservedBytes)} needed ` +
        `(${formatSize(remaining)} to download and ${formatSize(reservedBytes)} to spare), ${formatSize(free)} free`,
    );
  }

  /**
   * Downloads each file that is not yet present, in order, checks its checksum, and records it in
   * the folder. Rejects with a `DownloadError`, or with the signal's reason when it aborts. A
   * failure other than a cancel keeps the `.part`, except after too many bytes or a checksum
   * mismatch.
   */
  async download(files: readonly DownloadFile[], options: DownloadOptions): Promise<void> {
    const total = files.reduce((sum, file) => sum + file.bytes, 0);
    const { onProgress, progressSteps = 100 } = options;
    const progress = new ProgressReporter(this.#clock, total, progressSteps, onProgress);
    let finished = 0;
    for (const file of files) {
      if (!this.#folder.isPresent(file)) {
        await this.#downloadFile(file, options.signal, (received) =>
          progress.update(finished + received),
        );
        options.onInstalled?.(file);
      }
      finished += file.bytes;
    }
    progress.finish();
  }

  async #downloadFile(
    file: DownloadFile,
    signal: AbortSignal,
    received: (bytes: number) => void,
  ): Promise<void> {
    const part = `${this.#folder.path(file)}.part`;
    const attempt = new AbortController();
    let stalled = false;
    const stall = new StallTimer(this.#clock, () => {
      stalled = true;
      attempt.abort();
    });
    const transfer: Transfer = {
      signal,
      stall,
      requestSignal: AbortSignal.any([signal, attempt.signal]),
    };
    this.#log(`Downloading ${file.file}`);
    try {
      signal.throwIfAborted();
      this.#folder.prepare();
      await this.#fetchAndCheck(file, part, transfer, received);
      this.#log(`Downloaded ${file.file}`);
    } catch (error) {
      throw this.#failure(file, part, signal, stalled, error);
    } finally {
      stall.disarm();
      attempt.abort();
    }
  }

  #failure(
    file: DownloadFile,
    part: string,
    signal: AbortSignal,
    stalled: boolean,
    error: unknown,
  ) {
    if (signal.aborted) {
      const cancelled = signal.reason instanceof DownloadCancelled;
      if (cancelled) rmSync(part, { force: true });
      this.#log(`Download of ${file.file} ${cancelled ? "cancelled" : "stopped"}`);
      const reason: unknown = signal.reason;
      return reason ?? error;
    }
    const failure =
      error instanceof DownloadError
        ? error
        : stalled
          ? new DownloadError("download_failed", `No data for ${stallMs / 1000} seconds`)
          : new DownloadError("download_failed", describe(error));
    if (failure.code === "checksum_mismatch") rmSync(part, { force: true });
    this.#log(`Download of ${file.file} failed: ${failure.message}`);
    return failure;
  }

  async #fetchAndCheck(
    file: DownloadFile,
    part: string,
    transfer: Transfer,
    received: (bytes: number) => void,
  ): Promise<void> {
    let offset = partSize(part);
    if (offset > file.bytes) {
      rmSync(part, { force: true });
      offset = 0;
    }
    if (offset < file.bytes) {
      let reply = await this.#request(file, offset, transfer);
      if (offset > 0 && reply.status === 206 && !rightRange(reply, file, offset)) {
        await discard(reply.body);
        offset = 0;
        reply = await this.#request(file, offset, transfer);
      }
      if (reply.status === 206 && offset > 0) {
        this.#log(`Resuming ${file.file} at ${offset} bytes`);
      } else if (reply.status === 200) {
        offset = 0;
      } else {
        await discard(reply.body);
        throw new DownloadError("download_failed", `The server answered ${reply.status}`);
      }
      await this.#receive(file, part, offset, reply, transfer, received);
    }
    transfer.stall.disarm();
    if (!(await hasChecksum(part, file, transfer.signal))) {
      throw new DownloadError("checksum_mismatch", `${file.file} does not match its checksum`);
    }
    renameSync(part, this.#folder.path(file));
    this.#folder.record(file);
  }

  async #request(file: DownloadFile, offset: number, transfer: Transfer): Promise<DownloadReply> {
    let url = new URL(modelFileUrl(file));
    requireHttps(url);
    const headers: Record<string, string> = { "Accept-Encoding": "identity" };
    if (offset > 0) headers.Range = `bytes=${offset}-`;
    for (let redirects = 0; ; redirects++) {
      transfer.stall.arm();
      const reply = await this.#source.get(url, headers, transfer.requestSignal);
      if (!redirectStatuses.has(reply.status)) return reply;
      await discard(reply.body);
      if (redirects === maxRedirects) {
        throw new DownloadError("download_failed", `More than ${maxRedirects} redirects`);
      }
      url = redirectTarget(url, reply.location);
    }
  }

  async #receive(
    file: DownloadFile,
    part: string,
    offset: number,
    reply: DownloadReply,
    transfer: Transfer,
    received: (bytes: number) => void,
  ): Promise<void> {
    const writer = await this.#openPart(part, offset > 0);
    let size = offset;
    try {
      received(size);
      for await (const chunk of reply.body) {
        transfer.stall.arm();
        if (size + chunk.byteLength > file.bytes) {
          throw new DownloadError(
            "checksum_mismatch",
            `${file.file} is longer than ${file.bytes} bytes`,
          );
        }
        try {
          await writer.write(chunk);
        } catch (error) {
          if (isSystemError(error) && error.code === "ENOSPC") {
            throw new DownloadError("no_space", "The disk is full");
          }
          throw error;
        }
        size += chunk.byteLength;
        received(size);
      }
    } finally {
      await writer.close();
    }
    if (size < file.bytes) {
      throw new DownloadError(
        "download_failed",
        `The connection ended after ${size} of ${file.bytes} bytes`,
      );
    }
  }
}
