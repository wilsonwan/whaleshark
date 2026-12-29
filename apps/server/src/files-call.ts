import { relative } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { isInside } from "./folders.ts";
import type { GitCommand, GitOutput, RunGit } from "./git-run.ts";
import type { FilesSystem } from "./files-system.ts";
import { MethodError } from "./method-error.ts";
import { privateProject, type ProjectFolder } from "./private-folders.ts";

/** How long a files call has, from the arrival of its request. */
export const filesTimeLimitMs = 10_000;

export class Abandoned extends Error {}

export type Noun = "file" | "folder";

const slash = 0x2f;

function notFound(noun: Noun): MethodError {
  return new MethodError(errorCode.notFound, `This ${noun} does not exist.`);
}

export function permissionDenied(noun: Noun): MethodError {
  return new MethodError(
    errorCode.permissionDenied,
    noun === "file" ? "The server cannot read this file." : "The server cannot list this folder.",
  );
}

export function notAFolder(): MethodError {
  return new MethodError(errorCode.notAFolder, "This is not a folder.");
}

export function outsideFolder(): MethodError {
  return new MethodError(errorCode.outsideFolder, "This path leads outside the working folder.");
}

/**
 * The refusal for an error the file system gave about a path a client named. An error that is
 * not the path's own is returned unchanged, to fail the call.
 */
export function pathRefusal(error: unknown, noun: Noun): unknown {
  if (!isSystemError(error)) return error;
  switch (error.code) {
    case "ENOENT":
    case "ENOTDIR":
    case "ELOOP":
    case "ENAMETOOLONG":
      return notFound(noun);
    case "EACCES":
    case "EPERM":
      return permissionDenied(noun);
    default:
      return error;
  }
}

export function privateDataPath(
  root: string,
  dataDir: string,
  worktree: string | undefined,
  privateFolder?: ProjectFolder,
) {
  if (privateFolder !== undefined) {
    if (privateProject(dataDir, privateFolder)?.path !== root) throw outsideFolder();
    return undefined;
  }
  if (isInside(root, dataDir) && (root !== worktree || root === dataDir)) throw outsideFolder();
  return isInside(dataDir, root) ? relative(root, dataDir) : undefined;
}

export function excludingData(
  args: readonly string[],
  dataPath: string | undefined,
  folder = "",
  ...paths: string[]
) {
  const prefix = folder === "" ? "" : folder + "/";
  const data = dataPath?.startsWith(prefix) ? dataPath.slice(prefix.length) : undefined;
  if (data === undefined && !paths.length) return args;
  return [
    "--no-literal-pathspecs",
    ...args,
    "--",
    ...(paths.length ? paths.map((path) => ":(literal)" + path) : ["."]),
    ...paths
      .filter((path) => !paths.some((other) => other.startsWith(path + "/")))
      .map((path) => ":(exclude,glob)" + path.replace(/[\\*?[]/g, "\\$&") + "/**"),
    ...(data === undefined ? [] : [":(exclude,literal)" + data]),
  ];
}

function isGitFolderName(part: Buffer): boolean {
  return part.length === 4 && part.toString("latin1").toLowerCase() === ".git";
}

/**
 * One files call after its turn came: the working folder's real path, and every file system call
 * and Git command the call makes, none of which starts once its time limit has passed.
 */
export class FileCall {
  readonly root: Buffer;
  readonly #prefix: Buffer;
  readonly #dataPath: string | undefined;
  readonly #system: FilesSystem;
  readonly #runGit: RunGit;
  readonly #startedAt: number;
  readonly #abandon: { abandoned: boolean };

  constructor(options: {
    root: Buffer;
    dataPath?: string;
    system: FilesSystem;
    runGit: RunGit;
    startedAt: number;
    abandon: { abandoned: boolean };
  }) {
    this.root = options.root;
    this.#dataPath = options.dataPath;
    this.#prefix =
      options.root.at(-1) === slash
        ? options.root
        : Buffer.concat([options.root, Buffer.of(slash)]);
    this.#system = options.system;
    this.#runGit = options.runGit;
    this.#startedAt = options.startedAt;
    this.#abandon = options.abandon;
  }

  get abandoned(): boolean {
    return this.#abandon.abandoned;
  }

  fs<T>(run: (system: FilesSystem) => Promise<T>): Promise<T> {
    if (this.#abandon.abandoned) return Promise.reject(new Abandoned("The call timed out"));
    return run(this.#system);
  }

  /**
   * Runs Git, which has `timeLimitMs` from the arrival of the request, 10 seconds when not given,
   * and fails when it passes `maxStdout` unless `overflow` is `cut`.
   */
  git(
    cwd: string,
    args: readonly string[],
    maxStdout: number,
    options: {
      timeLimitMs?: number;
      overflow?: "cut" | "fail";
      signal?: AbortSignal;
      onStdout?: GitCommand["onStdout"];
    } = {},
  ): Promise<GitOutput> {
    if (this.#abandon.abandoned) return Promise.reject(new Abandoned("The call timed out"));
    return this.#runGit({
      cwd,
      args,
      startedAt: this.#startedAt,
      timeLimitMs: options.timeLimitMs ?? filesTimeLimitMs,
      maxStdout,
      overflow: options.overflow ?? "fail",
      signal: options.signal,
      onStdout: options.onStdout,
    });
  }

  isDataPath(path: string): boolean {
    return this.#dataPath !== undefined && isInside(path, this.#dataPath);
  }

  excludingData(args: readonly string[], folder = ""): readonly string[] {
    return excludingData(args, this.#dataPath, folder);
  }

  entryPath(folder: Buffer, name: string): Buffer {
    const parts = [folder, Buffer.from(name)];
    if (folder.at(-1) !== slash) parts.splice(1, 0, Buffer.of(slash));
    return Buffer.concat(parts);
  }

  /**
   * A real path relative to the root, as bytes, `""` for the root itself. Undefined when the path
   * is outside the root, enters the server's data folder or has a part named `.git` in any case.
   */
  relative(real: Buffer): Buffer | undefined {
    if (real.equals(this.root)) return Buffer.alloc(0);
    if (
      real.length <= this.#prefix.length ||
      !real.subarray(0, this.#prefix.length).equals(this.#prefix)
    ) {
      return undefined;
    }
    const relative = real.subarray(this.#prefix.length);
    if (this.isDataPath(relative.toString())) return undefined;
    for (let start = 0; start <= relative.length;) {
      let end = relative.indexOf(slash, start);
      if (end === -1) end = relative.length;
      if (isGitFolderName(relative.subarray(start, end))) return undefined;
      start = end + 1;
    }
    return relative;
  }

  /**
   * Checks that what a handle holds is the root or inside it, with no part named `.git`, by the
   * handle's own real path, and gives that path relative to the root. It fails with a plain error,
   * so that the call fails, when that path cannot be read.
   */
  async checkOpened(handle: { realPath(): Promise<Buffer> }): Promise<Buffer> {
    let real: Buffer;
    try {
      real = await this.fs(() => handle.realPath());
    } catch (error) {
      if (error instanceof Abandoned) throw error;
      throw new Error("The real path of an open handle cannot be read", { cause: error });
    }
    const relative = this.relative(real);
    if (relative === undefined) throw outsideFolder();
    return relative;
  }

  /**
   * The real path of a path a client sent, or of the root when it sent none, once it is checked
   * to be the root or inside it, with no part named `.git`.
   */
  async resolve(path: string | undefined, noun: Noun): Promise<Buffer> {
    const asked = path === undefined ? this.root : this.entryPath(this.root, path);
    let real: Buffer;
    try {
      real = await this.fs((system) => system.realPath(asked));
    } catch (error) {
      throw pathRefusal(error, noun);
    }
    if (this.relative(real) === undefined) throw outsideFolder();
    return real;
  }
}

/** Reads only complete records, with one delimiter per field. */
export function gitRecords(
  delimiters: readonly number[],
  visit: (fields: Buffer[]) => "cut" | void,
) {
  const fields: Buffer[] = [];
  const parts: Buffer[] = [];
  return (chunk: Buffer): "cut" | void => {
    for (let at = 0; at < chunk.length;) {
      const end = chunk.indexOf(delimiters[fields.length]!, at);
      if (end === -1) {
        parts.push(chunk.subarray(at));
        return;
      }
      const last = chunk.subarray(at, end);
      fields.push(parts.length ? Buffer.concat([...parts, last]) : last);
      parts.length = 0;
      at = end + 1;
      if (fields.length === delimiters.length) {
        if (visit(fields) === "cut") return "cut";
        fields.length = 0;
      }
    }
  };
}
