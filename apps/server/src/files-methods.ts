import {
  errorCode,
  type FilesListResult,
  type FilesReadResult,
  type GitTarget,
  type ParsedParams,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { Abandoned, FileCall, filesTimeLimitMs } from "./files-call.ts";
import { listFolder } from "./files-list.ts";
import { readFile } from "./files-read.ts";
import { systemFiles, type FilesSystem } from "./files-system.ts";
import type { RunGit } from "./git-run.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export const maxRunningFileCalls = 8;
export const maxWaitingFileCalls = 64;

export interface FilesOptions {
  folder: (target: GitTarget) => Promise<string>;
  runGit: RunGit;
  clock: SessionClock;
  log: (line: string) => void;
  system?: FilesSystem;
}

type FilesMethod = "files.list" | "files.read";

/**
 * The files methods. At most 8 calls run at a time over all connections, and 64 wait in the
 * order they arrived; one more fails at once with `files_busy`. Each call gets `timed_out` 10
 * seconds after it arrived, whether it waited or ran. One that times out while waiting never
 * starts; one that times out while running starts no further file system call or Git command, and
 * keeps its place until the call it was waiting on returns.
 */
export class Files {
  #options: FilesOptions;
  #system: FilesSystem;
  #running = 0;
  #waiting = new Set<() => void>();

  constructor(options: FilesOptions) {
    this.#options = options;
    this.#system = options.system ?? systemFiles;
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
      "The folder took longer than 10 seconds to list.",
      async (call, subject) => {
        const listing = await listFolder(call, params.path);
        if (listing.unknownMarks !== undefined) {
          this.#options.log(`${subject} could not read the ignored files: ${listing.unknownMarks}`);
        }
        return listing.result;
      },
    );
  }

  read(params: ParsedParams<"files.read">): Promise<FilesReadResult> {
    return this.#call(
      "files.read",
      params.target,
      "The file took longer than 10 seconds to read.",
      (call) => readFile(call, params),
    );
  }

  #call<T>(
    method: FilesMethod,
    target: GitTarget,
    timedOutMessage: string,
    work: (call: FileCall, subject: string) => Promise<T>,
  ): Promise<T> {
    const { clock, log } = this.#options;
    const startedAt = clock.now();
    const kind = target.project === undefined ? "session" : "project";
    const subject = `${method} on ${kind} ${quote(target.project ?? target.session ?? "", 200)}`;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        const code = error instanceof MethodError ? error.code : errorCode.internal;
        if (code !== errorCode.notFound) {
          log(`${subject} failed with ${code} after ${clock.now() - startedAt} ms`);
        }
        reject(error);
      };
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
      const start = () => {
        this.#waiting.delete(start);
        this.#running++;
        this.#run(target, startedAt, abandon)
          .then((call) => work(call, subject))
          .then(
            (value) => {
              settled = true;
              clock.clearTimeout(timer);
              resolve(value);
            },
            (error: unknown) => {
              clock.clearTimeout(timer);
              fail(error);
            },
          )
          .finally(() => {
            this.#running--;
            this.#startNext();
          });
      };
      const timer = clock.setTimeout(() => {
        abandon.abandoned = true;
        this.#waiting.delete(start);
        fail(new MethodError(errorCode.timedOut, timedOutMessage));
      }, filesTimeLimitMs);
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
  ): Promise<FileCall> {
    const folder = await this.#options.folder(target);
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
    return new FileCall({
      root,
      system: this.#system,
      runGit: this.#options.runGit,
      startedAt,
      abandon,
    });
  }
}
