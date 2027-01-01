import {
  errorCode,
  type FilesFindResult,
  type FilesLocateResult,
  type FilesListResult,
  type FilesReadResult,
  type FilesSearchResult,
  type GitTarget,
  type ParsedParams,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { Abandoned, FileCall, filesTimeLimitMs, privateDataPath } from "./files-call.ts";
import { type FileListing, FileListings } from "./files-find.ts";
import { bestMatches, parentFolders } from "./files-find-match.ts";
import { readLinkedFile } from "./files-linked.ts";
import { locate } from "./files-locate.ts";
import { readImageFile, type ImagePage, type ImageStart } from "./images.ts";
import { listFolder } from "./files-list.ts";
import {
  readBytes,
  withFile,
  readBuildFile,
  readFile,
  readHtmlFile,
  readPictureFile,
  readUnchangedFile,
} from "./files-read.ts";
import { searchFolder, searchTimedOutMessage, searchTimeLimitMs } from "./files-search.ts";
import { systemFiles, type FilesSystem } from "./files-system.ts";
import type { RunGit } from "./git-run.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { ProjectFolder } from "./private-folders.ts";
import type { SessionClock } from "./timeline.ts";

export const maxRunningFileCalls = 8;
const maxWaitingFileCalls = 64;
const buildTimeLimitMs = 60_000;

export interface FilesOptions {
  dataDir: string;
  folder: (target: GitTarget) => Promise<{
    path: string;
    worktree: boolean;
    privateFolder?: ProjectFolder;
  }>;
  runGit: RunGit;
  clock: SessionClock;
  log: (line: string) => void;
  system?: FilesSystem;
}

type FilesMethod =
  | "images.read"
  | "media.read"
  | "files.list"
  | "files.readLinked"
  | "files.read"
  | "files.search"
  | "files.find"
  | "files.locate"
  | "show_page"
  | "device_offer_build"
  | "mission_file"
  | "show_proof";

interface CallSettings {
  timeLimitMs: number;
  timedOutMessage: string;
  unloggedCode: string;
  root?: string;
  signal?: AbortSignal;
}

/**
 * At most 8 calls run at a time over all connections, and 64 wait in the order they arrived; one
 * more fails at once with `files_busy`. Each call gets `timed_out` 10 seconds after it arrived,
 * 15 for a search, whether it waited or ran. One that times out while waiting never starts; one
 * that times out while running starts no further file system call or Git command, and keeps its
 * place until the call it was waiting on returns. A search keeps its place only until it has
 * opened its folder, and Git runs it after that. A search that its signal ends fails with the
 * signal's reason, in the same way.
 */
export class Files {
  #options: FilesOptions;
  #system: FilesSystem;
  #running = 0;
  #waiting = new Set<() => void>();
  #listings: FileListings;

  constructor(options: FilesOptions) {
    this.#options = options;
    this.#system = options.system ?? systemFiles;
    this.#listings = new FileListings(options.clock);
  }

  get heldListings(): number {
    return this.#listings.size;
  }

  forget(folder: string): void {
    this.#listings.forget(folder);
  }

  get running(): number {
    return this.#running;
  }

  get waiting(): number {
    return this.#waiting.size;
  }

  list(params: ParsedParams<"files.list">): Promise<FilesListResult> {
    return this.#call(
      "files.list",
      params.target,
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The folder took longer than 10 seconds to list.",
        unloggedCode: errorCode.notFound,
      },
      async (call, subject) => {
        const listing = await listFolder(call, params.path);
        if (listing.unknownMarks !== undefined) {
          this.#options.log(`${subject} could not read the ignored files: ${listing.unknownMarks}`);
        }
        return listing.result;
      },
    );
  }

  /**
   * `opened` gets the file's own path in the working folder, after links, before any of its
   * content is read. What it throws fails the call.
   */
  read(
    params: ParsedParams<"files.read">,
    maxBytes?: number,
    opened?: (path: string) => void,
  ): Promise<FilesReadResult> {
    return this.#call(
      "files.read",
      params.target,
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The file took longer than 10 seconds to read.",
        unloggedCode: errorCode.notFound,
      },
      (call) => readFile(call, params, maxBytes, opened),
    );
  }

  readLinked(
    params: ParsedParams<"files.readLinked">,
    authorize: () => void,
  ): Promise<FilesReadResult> {
    return this.#call(
      "files.readLinked",
      { session: params.session },
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The file took longer than 10 seconds to read.",
        unloggedCode: errorCode.notFound,
      },
      (call) => {
        authorize();
        return readLinkedFile(call, params, this.#options.dataDir);
      },
    );
  }

  media(session: string, path: string, offset: number, length: number, known?: string) {
    return this.#call(
      "media.read",
      { session },
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The file took longer than 10 seconds to read.",
        unloggedCode: errorCode.notFound,
      },
      (call) =>
        withFile(call, path, async (file, stat) => {
          const version = `${stat.dev}-${stat.ino}-${stat.size}-${stat.mtimeNs}`;
          const size = Number(stat.size);
          const changed = () => new MethodError(errorCode.changed, "This file changed on disk.");
          if (known !== undefined && known !== version) throw changed();
          const wanted = Math.max(0, Math.min(length, size - offset));
          const bytes = await readBytes(call, file, offset, wanted);
          const after = await call.fs(() => file.stat());
          if (bytes.length !== wanted || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs)
            throw changed();
          return { size, version, data: bytes.toString("base64") };
        }),
    );
  }

  /**
   * Reads a page of an image inside `root`, or inside the session's own folder without one. The
   * path comes from that folder.
   */
  readImage(
    session: string,
    pathIn: (root: string) => string,
    after: ImageStart | undefined,
    { root, drawings }: { root?: string; drawings?: boolean } = {},
  ): Promise<ImagePage> {
    return this.#call(
      "images.read",
      { session },
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The picture took longer than 10 seconds to read.",
        unloggedCode: errorCode.notFound,
        root,
      },
      (call) => readImageFile(call, pathIn(call.root.toString()), after, drawings),
    );
  }

  readPage(session: string, path: string, signal: AbortSignal): Promise<string> {
    return this.#call(
      "show_page",
      { session },
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The file took longer than 10 seconds to read.",
        unloggedCode: errorCode.notFound,
        signal,
      },
      (call) => readHtmlFile(call, path),
    );
  }

  /** The bytes of a picture in the session's folder. */
  readPicture(session: string, path: string, signal: AbortSignal): Promise<Buffer> {
    return this.#call(
      "show_proof",
      { session },
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The picture took longer than 10 seconds to read.",
        unloggedCode: errorCode.notFound,
        signal,
      },
      (call) => readPictureFile(call, path),
    );
  }

  /** Gives the bytes of an app's file in the session's folder to `keep`. */
  readBuild<T>(
    session: string,
    path: string,
    signal: AbortSignal,
    keep: (size: number, pieces: AsyncIterable<Buffer>) => Promise<T>,
  ): Promise<T> {
    return this.#call(
      "device_offer_build",
      { session },
      {
        timeLimitMs: buildTimeLimitMs,
        timedOutMessage: "The file took longer than a minute to read.",
        unloggedCode: errorCode.notFound,
        signal,
      },
      (call) => readBuildFile(call, path, keep),
    );
  }

  /** Gives the bytes of any file in the session's folder to `keep`, and fails when it changes. */
  readPieces<T>(
    session: string,
    path: string,
    signal: AbortSignal,
    keep: (size: number, pieces: AsyncIterable<Buffer>) => Promise<T>,
  ): Promise<T> {
    return this.#call(
      "mission_file",
      { session },
      {
        timeLimitMs: buildTimeLimitMs,
        timedOutMessage: "The file took longer than a minute to read.",
        unloggedCode: errorCode.notFound,
        signal,
      },
      (call) => readUnchangedFile(call, path, keep),
    );
  }

  search(params: ParsedParams<"files.search">, signal: AbortSignal): Promise<FilesSearchResult> {
    return this.#call(
      "files.search",
      params.target,
      {
        timeLimitMs: searchTimeLimitMs,
        timedOutMessage: searchTimedOutMessage,
        unloggedCode: errorCode.superseded,
        signal,
      },
      (call, _subject, release) => searchFolder(call, params, signal, release),
    );
  }

  find(params: ParsedParams<"files.find">): Promise<FilesFindResult> {
    return this.#withListing(
      "files.find",
      params.target,
      ({ paths, complete }) => ({
        paths: bestMatches(paths, params.query),
        ...(params.folders && { folders: bestMatches(parentFolders(paths), params.query) }),
        complete,
      }),
      params.refresh,
    );
  }

  locate(params: ParsedParams<"files.locate">): Promise<FilesLocateResult> {
    return this.#withListing("files.locate", params.target, ({ paths, complete }, root) => ({
      paths: locate(paths, params.names, root, complete),
    }));
  }

  #withListing<T>(
    method: "files.find" | "files.locate",
    target: GitTarget,
    use: (listing: FileListing, root: string) => T,
    refresh = false,
  ): Promise<T> {
    return this.#call(
      method,
      target,
      {
        timeLimitMs: filesTimeLimitMs,
        timedOutMessage: "The folder took longer than 10 seconds to list.",
        unloggedCode: errorCode.notFound,
      },
      async (call, subject) => {
        const listing = await this.#listings.get(call, refresh, (reason) =>
          this.#options.log(`${subject} listed the folder without Git: ${reason}`),
        );
        return use(listing, call.root.toString());
      },
    );
  }

  #call<T>(
    method: FilesMethod,
    target: GitTarget,
    settings: CallSettings,
    work: (call: FileCall, subject: string, release: () => void) => Promise<T>,
  ): Promise<T> {
    const { clock, log } = this.#options;
    const { signal } = settings;
    const startedAt = clock.now();
    const kind = target.project === undefined ? "session" : "project";
    const subject = `${method} on ${kind} ${quote(target.project ?? target.session ?? "", 200)}`;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        const code = error instanceof MethodError ? error.code : errorCode.internal;
        if (code !== settings.unloggedCode) {
          log(`${subject} failed with ${code} after ${clock.now() - startedAt} ms`);
        }
        reject(error);
      };
      if (signal?.aborted) {
        fail(signal.reason);
        return;
      }
      if (this.#running >= maxRunningFileCalls && this.#waiting.size >= maxWaitingFileCalls) {
        fail(
          new MethodError(
            errorCode.filesBusy,
            "The server is reading too many files at once. Try again in a moment.",
          ),
        );
        return;
      }
      const abandon = { abandoned: false };
      const finish = () => {
        clock.clearTimeout(timer);
        signal?.removeEventListener("abort", end);
      };
      const start = () => {
        this.#waiting.delete(start);
        this.#running++;
        let held = true;
        const release = () => {
          if (!held) return;
          held = false;
          this.#running--;
          this.#startNext();
        };
        this.#run(target, startedAt, abandon, settings.root)
          .then((call) => work(call, subject, release))
          .then(
            (value) => {
              settled = true;
              finish();
              resolve(value);
            },
            (error: unknown) => {
              finish();
              fail(error);
            },
          )
          .finally(release);
      };
      const abandonWith = (error: unknown) => {
        abandon.abandoned = true;
        this.#waiting.delete(start);
        finish();
        fail(error);
      };
      const end = () => abandonWith(signal?.reason);
      const timer = clock.setTimeout(
        () => abandonWith(new MethodError(errorCode.timedOut, settings.timedOutMessage)),
        settings.timeLimitMs,
      );
      signal?.addEventListener("abort", end, { once: true });
      if (this.#running < maxRunningFileCalls) start();
      else this.#waiting.add(start);
    });
  }

  #startNext(): void {
    const next = this.#waiting.values().next();
    if (!next.done && this.#running < maxRunningFileCalls) next.value();
  }

  async #run(
    target: GitTarget,
    startedAt: number,
    abandon: { abandoned: boolean },
    within?: string,
  ): Promise<FileCall> {
    const { path, worktree, privateFolder } = await this.#options.folder(target);
    const folder = within ?? path;
    if (abandon.abandoned) throw new Abandoned("The call timed out");
    let root: Buffer;
    try {
      root = await this.#system.realPath(Buffer.from(folder));
    } catch (error) {
      if (isSystemError(error) && (error.code === "EACCES" || error.code === "EPERM")) {
        throw new MethodError(
          errorCode.permissionDenied,
          "The server cannot enter the working folder.",
        );
      }
      if (isSystemError(error)) {
        throw new MethodError(errorCode.notFound, "The working folder no longer exists.");
      }
      throw error;
    }
    const { dataDir } = this.#options;
    return new FileCall({
      root,
      dataPath: privateDataPath(
        root.toString(),
        dataDir,
        worktree ? folder : undefined,
        privateFolder,
      ),
      system: this.#system,
      runGit: this.#options.runGit,
      startedAt,
      abandon,
    });
  }
}
