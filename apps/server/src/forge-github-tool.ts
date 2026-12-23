import { chmodSync, lstatSync, readdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { findProgram } from "./agent-program.ts";
import { httpsSource, type DownloadSource } from "./dictation/download-source.ts";
import { DownloadError, Downloader } from "./dictation/downloads.ts";
import { ModelFiles, hashFile } from "./dictation/model-files.ts";
import { makePrivateFolder } from "./dictation/private-folder.ts";
import { isSystemError, osReason } from "./exit.ts";
import type { GitHubToolRelease } from "./forge-github-tool-release.ts";
import { MethodError } from "./method-error.ts";
import { unpackLibrary } from "./read-aloud/runtime.ts";
import type { SessionClock } from "./timeline.ts";

const programName = "gh";

export interface GitHubToolOptions {
  dataDir: string;
  /** Undefined where there is no build for this computer. */
  release: GitHubToolRelease | undefined;
  source?: DownloadSource;
  clock: SessionClock;
  log: (line: string) => void;
}

/** GitHub is not signed in, and signing in first gets GitHub's tool, which is missing. */
export class GitHubToolNeeded extends MethodError {
  constructor() {
    super(
      errorCode.forgeSignedOut,
      "GitHub is not signed in on the computer with the server. Sign in to it in Whaleshark.",
    );
  }
}

/** What a person can do about a download that failed. */
function refusal(error: unknown) {
  if (error instanceof MethodError) return error;
  if (
    (error instanceof DownloadError && error.code === "no_space") ||
    (isSystemError(error) && error.code === "ENOSPC")
  )
    return new MethodError(
      errorCode.noSpace,
      "The computer with the server has too little free space for GitHub's tool. Free up 100 MB, then try again.",
    );
  if (error instanceof DownloadError && error.code === "checksum_mismatch")
    return new MethodError(
      errorCode.checksumMismatch,
      "GitHub's tool did not arrive as GitHub published it, so Whaleshark did not use it. Try again.",
    );
  if (error instanceof DownloadError)
    return new MethodError(
      errorCode.downloadFailed,
      "Whaleshark could not download GitHub's tool. Check that the computer with the server is on the internet, then try again.",
    );
  return new MethodError(
    errorCode.downloadFailed,
    "Whaleshark could not save GitHub's tool on the computer with the server.",
  );
}

/**
 * GitHub's own tool, `gh`, in the server's data folder, for a computer that has none. `folder`
 * holds the checked program under the name `gh` and nothing else, or does not exist.
 */
export class GitHubTool {
  readonly folder: string;
  readonly path: string;
  readonly #options: GitHubToolOptions;
  readonly #root: string;
  readonly #stopping = new AbortController();
  #work: Promise<unknown> = Promise.resolve();
  #renewed = false;

  constructor(options: GitHubToolOptions) {
    this.#options = options;
    this.#root = join(options.dataDir, "github-tool");
    this.folder = join(this.#root, "bin");
    this.path = join(this.folder, programName);
  }

  get available() {
    return this.#options.release !== undefined;
  }

  /**
   * Puts the release in place unless it is there. Calls run one after another. It rejects with a
   * `MethodError` for people, or with the signal's reason. A download that ends early is resumed by
   * the next call, except after a `DownloadCancelled`.
   */
  get(signal: AbortSignal, onProgress: (received: number, total: number) => void): Promise<void> {
    const either = AbortSignal.any([signal, this.#stopping.signal]);
    const work = this.#work.then(() => this.#get(either, onProgress));
    this.#work = work.catch(() => {});
    return work;
  }

  /** Replaces a program of an earlier release, once, while the earlier one stays in use. */
  renew() {
    if (this.#renewed || !this.available) return;
    this.#renewed = true;
    void this.get(this.#stopping.signal, () => {}).catch(() => {});
  }

  shutdown() {
    this.#stopping.abort();
  }

  async #get(signal: AbortSignal, onProgress: (received: number, total: number) => void) {
    const { release, clock, log } = this.#options;
    if (!release) throw new Error("There is no build of GitHub's tool for this computer");
    signal.throwIfAborted();
    const { archive, program } = release;
    try {
      if (await this.#holds(program.bytes, program.sha256)) return;
      const files = new ModelFiles({
        dataDir: this.#options.dataDir,
        directory: this.#root,
        files: [archive],
        log,
      });
      await files.verify(archive);
      const source = this.#options.source ?? httpsSource;
      const downloader = new Downloader({ folder: files, source, clock, log });
      await downloader.download([archive], { signal, onProgress });
      const unpacked = join(this.#root, programName);
      await unpackLibrary(files.path(archive), program, unpacked);
      await this.#place(unpacked, signal);
      log(`Installed ${archive.file}`);
    } catch (error) {
      if (signal.aborted) throw error;
      log(`Cannot install ${archive.file}: ${osReason(error)}`);
      throw refusal(error);
    }
  }

  async #holds(bytes: number, sha256: string) {
    return (
      findProgram(programName, [this.folder]) !== undefined &&
      lstatSync(this.path).size === bytes &&
      (await hashFile(this.path)) === sha256
    );
  }

  async #place(unpacked: string, signal: AbortSignal) {
    chmodSync(unpacked, 0o700);
    const file = await open(unpacked, "r");
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    makePrivateFolder(this.folder);
    renameSync(unpacked, this.path);
    for (const name of readdirSync(this.#root))
      if (join(this.#root, name) !== this.folder)
        rmSync(join(this.#root, name), { recursive: true, force: true });
  }
}
