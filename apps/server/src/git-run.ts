import { errorCode } from "@whaleshark/protocol";
import { StringDecoder } from "node:string_decoder";
import type { AgentProcessRecorder } from "./agent-records.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { startTree, type ProgramTree } from "./program-tree.ts";
import {
  compareVersions,
  formatVersion,
  readProgramVersion,
  type Version,
} from "./agent-versions.ts";
import { isSystemError, osReason } from "./exit.ts";
import { localFolder } from "./host-paths.ts";
import { programs, type Programs } from "./program.ts";
import { MethodError } from "./method-error.ts";
import { known, record, type Span } from "./record/index.ts";
import type { SessionClock } from "./timeline.ts";

/** Git's version in Ubuntu 22.04. */
export const minimumGitVersion: Version = [2, 34, 0];

export const maxRunningGit = 8;
export const maxWaitingGit = 64;

/** What every Git command starts with, before its own arguments. */
export const gitOptions: readonly string[] = [
  "--no-pager",
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "color.ui=false",
];

function optionsFor(system = programs) {
  return system.windows ? [...gitOptions, "-c", "core.longpaths=true"] : gitOptions;
}

export const missingGitMessage =
  "Git is not installed on this connection, or is not on the PATH the server gives agents.";

export function oldGitMessage(found: Version): string {
  return `Git ${formatVersion(found)} is older than ${formatVersion(minimumGitVersion)}, the oldest Whaleshark works with. Update Git on this connection.`;
}

export const gitBusyMessage = "The server is running too many Git commands. Try again in a moment.";

const tooLargeMessage = "Git's output passed its limit.";

const fullDiskMessage = "The computer's disk is full. Free some space on it, then try again.";

const noReasonMessage = "Git failed without giving a reason.";

const versionKeptMs = 60_000;
const maxStderrBytes = 16 * 1024;
const maxMessageCodePoints = 500;

const keptGitVariables: ReadonlySet<string> = new Set([
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_SSH_VARIANT",
  "GIT_SSL_CAINFO",
  "GIT_SSL_CAPATH",
  "GIT_PROXY_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
]);

const removedVariables: ReadonlySet<string> = new Set(["SSH_ASKPASS", "LC_ALL", "LANGUAGE"]);

const fixedVariables: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  GCM_INTERACTIVE: "never",
  GIT_EDITOR: "false",
  GIT_SEQUENCE_EDITOR: "false",
  GIT_MERGE_AUTOEDIT: "no",
  GIT_PAGER: "cat",
  PAGER: "cat",
  LC_MESSAGES: "C",
};

/**
 * The environment Git runs in: the base without every `GIT_` variable but the user's own choice
 * of configuration, transport and identity, and with what stops Git from prompting, paging or
 * opening an editor.
 */
export function gitEnvironment(base: AgentEnvironment): AgentEnvironment {
  const kept = Object.entries(base).filter(
    ([name]) =>
      !removedVariables.has(name) && (!name.startsWith("GIT_") || keptGitVariables.has(name)),
  );
  return { ...Object.fromEntries(kept), ...fixedVariables };
}

export const gitDiskFull = (stderr: string) =>
  /: (No space left on device|Disk quota exceeded)$/m.test(stderr);

const credentialPattern = /:\/\/[^\s/]*@/g;
const controlCharacters = /(?!\n)\p{Cc}/gu;

/**
 * A message for people from Git's standard error: its last line that starts with `fatal:` or
 * `error:`, else its last line that is not empty, at most 500 characters. A credential in a URL
 * is replaced by `***`, each of `hidden`, the paths a client sent, by "the file", and each of
 * `folders` by "the folder", longest first, before the line is chosen. Control characters are
 * removed. When Git wrote nothing, it says so.
 */
export function gitMessage(
  stderr: string,
  hidden: readonly string[] = [],
  folders: readonly string[] = [],
): string {
  if (gitDiskFull(stderr)) return fullDiskMessage;
  let text = stderr.replace(credentialPattern, "://***@");
  const replacements = [
    ...hidden.map((path) => [path, "the file"] as const),
    ...folders.map((folder) => [folder, "the folder"] as const),
  ];
  for (const [path, word] of replacements
    .filter(([path]) => path !== "")
    .sort((a, b) => b[0].length - a[0].length)) {
    text = text.replaceAll(path, () => word);
  }
  const lines = text
    .replace(controlCharacters, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const line =
    lines.findLast((entry) => /^(fatal|error):/.test(entry)) ?? lines.at(-1) ?? noReasonMessage;
  return Array.from(line).slice(0, maxMessageCodePoints).join("");
}

export interface GitCommand {
  cwd: string;
  check?: () => void;
  /** The command's own arguments, which follow `gitOptions`. */
  args: readonly string[];
  /** The runner clock's time when the method's request arrived. */
  startedAt: number;
  /** How long the call has, from `startedAt`, waiting, reading the version and running Git. */
  timeLimitMs: number;
  /** Filters each chunk before the output limit applies. */
  filterStdout?: (chunk: Buffer) => Buffer | Promise<Buffer>;
  /** Consumes output instead of buffering it. Return "cut" to stop Git. With "drop" all bytes are delivered. */
  onStdout?: (chunk: Buffer) => "cut" | void;
  /** The most bytes of standard output kept. */
  maxStdout: number;
  /**
   * What passing `maxStdout` does: end Git and return the output so far, end Git and throw, or let
   * Git finish and keep only the first `maxStdout` bytes.
   */
  overflow: "cut" | "fail" | "drop";
  localOnly?: boolean;
  indexFile?: string;
  /** Standard input. Without it, standard input is empty and closed at once. */
  input?: Uint8Array;
  /**
   * Ends the call early: a waiting call leaves the queue and starts nothing, and a running Git's
   * process group gets `SIGKILL`.
   */
  signal?: AbortSignal;
  onStart?: (tree: ProgramTree) => void;
  clone?: { processes: AgentProcessRecorder; onStderr: (text: string) => void };
}

export interface GitOutput {
  /** Null when a signal ended Git, which includes a cut. */
  code: number | null;
  stdout: Buffer;
  cut: boolean;
  /** The last 16 KiB of standard error. */
  stderr: string;
}

/**
 * Runs Git and gives what it wrote. A non-zero exit is returned in `code`. It rejects with a
 * `MethodError` when Git is missing or too old (`git_unavailable`), 64 calls already wait
 * (`git_busy`), the time limit passes (`timed_out`) or the output passes a limit that fails
 * (`too_large`). It rejects with the reason of the command's signal when that ends the call. No
 * Git process of the call is left once it settles.
 */
export type RunGit = (command: GitCommand) => Promise<GitOutput>;

export class GitWrites {
  #active = new Map<ProgramTree, Promise<void>>();
  #closing = false;

  track(run: RunGit): RunGit {
    return (command) => {
      if (!writesRepository(command.args)) return run(command);
      return run({
        ...command,
        check: () => {
          if (this.#closing)
            throw new MethodError(errorCode.gitInterrupted, "The server is stopping.");
          command.check?.();
        },
        onStart: (tree) => {
          const closed = new Promise<void>((resolve) => {
            tree.child.once("close", () => {
              this.#active.delete(tree);
              resolve();
            });
          });
          this.#active.set(tree, closed);
          command.onStart?.(tree);
        },
      });
    };
  }

  async close(clock: SessionClock, allowanceMs: number) {
    this.#closing = true;
    if (!this.#active.size) return;
    const timer = clock.setTimeout(() => {
      for (const tree of this.#active.keys()) tree.requestStop();
    }, allowanceMs);
    try {
      await Promise.all(this.#active.values());
    } finally {
      clock.clearTimeout(timer);
    }
  }
}

export interface GitRunnerOptions {
  system?: Programs;
  processes?: AgentProcessRecorder;
  environment: () => Promise<AgentEnvironment>;
  clock: SessionClock;
}

/** A runner of its own: at most 8 Git processes run at once, and 64 calls wait for one. */
export function gitRunner(options: GitRunnerOptions): RunGit {
  const runner = new GitRunner(options);
  return (command) => runner.run(command);
}

interface VersionReading {
  version: Version | undefined;
  callerTimedOut: boolean;
}

class GitRunner {
  #options: GitRunnerOptions;
  #running = 0;
  #waiting = new Set<() => void>();
  #reading: Promise<VersionReading> | undefined;
  #last: { at: number; version: Version | undefined } | undefined;

  constructor(options: GitRunnerOptions) {
    this.#options = options;
  }

  run(command: GitCommand): Promise<GitOutput> {
    return record.time(
      "git",
      { "whaleshark.git.command": known("whaleshark.git.command", gitCommandOf(command.args)) },
      (span) => this.#run(command, span),
    );
  }

  async #run(command: GitCommand, span: Span): Promise<GitOutput> {
    const { clock } = this.#options;
    const timedOut = () =>
      new MethodError(
        errorCode.timedOut,
        `Git did not answer within ${command.timeLimitMs / 1000} seconds.`,
      );
    if (command.signal?.aborted) {
      span.end({ "whaleshark.outcome": "cancelled" });
      throw command.signal.reason;
    }
    localFolder(command.cwd, this.#options.system ?? programs);
    const controller = new AbortController();
    const { signal } = controller;
    let outside: { reason: unknown } | undefined;
    const ended = () => (outside === undefined ? timedOut() : outside.reason);
    const endFromOutside = () => {
      if (signal.aborted) return;
      outside = { reason: command.signal?.reason };
      span.end({ "whaleshark.outcome": "cancelled" });
      controller.abort();
    };
    command.signal?.addEventListener("abort", endFromOutside, { once: true });
    const remaining = command.startedAt + command.timeLimitMs - clock.now();
    if (remaining <= 0) controller.abort();
    const timer = remaining > 0 ? clock.setTimeout(() => controller.abort(), remaining) : undefined;
    try {
      if (signal.aborted) throw ended();
      const asked = clock.now();
      await this.#acquire(signal, ended);
      span.set({ "whaleshark.queued": (clock.now() - asked) / 1000 });
      try {
        const environment = await untilAborted(this.#options.environment(), signal, ended);
        const env = gitEnvironment(environment);
        const version = await this.#version(env, signal, ended, command.check);
        if (version === undefined) throw unavailable(missingGitMessage);
        if (compareVersions(version, minimumGitVersion) < 0) {
          throw unavailable(oldGitMessage(version));
        }
        if (clock.now() >= command.startedAt + command.timeLimitMs) throw timedOut();
        command.check?.();
        const output = await runGit(
          command,
          command.indexFile ? { ...env, GIT_INDEX_FILE: command.indexFile } : env,
          signal,
          ended,
          writesRepository(command.args) ? this.#options.processes : undefined,
          this.#options.system,
        );
        span.set({ "process.exit.code": output.code ?? undefined });
        return output;
      } finally {
        this.#release();
      }
    } finally {
      command.signal?.removeEventListener("abort", endFromOutside);
      clock.clearTimeout(timer);
    }
  }

  async #acquire(signal: AbortSignal, ended: () => unknown): Promise<void> {
    if (this.#running < maxRunningGit) {
      this.#running++;
      return;
    }
    if (this.#waiting.size >= maxWaitingGit) {
      throw new MethodError(errorCode.gitBusy, gitBusyMessage);
    }
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener("abort", leave);
        resolve();
      };
      const leave = () => {
        this.#waiting.delete(wake);
        reject(ended());
      };
      this.#waiting.add(wake);
      signal.addEventListener("abort", leave, { once: true });
    });
  }

  #release(): void {
    const next = this.#waiting.values().next();
    if (next.done) {
      this.#running--;
      return;
    }
    this.#waiting.delete(next.value);
    next.value();
  }

  async #version(
    env: AgentEnvironment,
    signal: AbortSignal,
    ended: () => unknown,
    check?: () => void,
  ): Promise<Version | undefined> {
    const { clock } = this.#options;
    for (;;) {
      if (signal.aborted) throw ended();
      const last = this.#last;
      if (last !== undefined && clock.now() - last.at <= versionKeptMs) return last.version;
      check?.();
      this.#reading ??= this.#startReading(env, signal);
      const reading = await untilAborted(this.#reading, signal, ended);
      if (!reading.callerTimedOut) return reading.version;
    }
  }

  async #startReading(env: AgentEnvironment, signal: AbortSignal): Promise<VersionReading> {
    const { clock } = this.#options;
    try {
      const version = await readProgramVersion({
        command: "git",
        system: this.#options.system,
        args: optionsFor(this.#options.system),
        env,
        cwd: "/",
        clock,
        signal,
      });
      const callerTimedOut = version === undefined && signal.aborted;
      if (!callerTimedOut) this.#last = { at: clock.now(), version };
      return { version, callerTimedOut };
    } finally {
      this.#reading = undefined;
    }
  }
}

/** Git's own command: the first argument that is no option and no value of `-c`. */
function gitCommandOf(args: readonly string[]): string | undefined {
  return args.find((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-c");
}

const writeCommands = new Set([
  "add",
  "apply",
  "branch",
  "checkout-index",
  "commit",
  "fetch",
  "hook",
  "init",
  "merge",
  "mktree",
  "pull",
  "push",
  "read-tree",
  "reset",
  "switch",
  "update-index",
  "update-ref",
  "write-tree",
]);

function writesRepository(args: readonly string[]): boolean {
  const command = gitCommandOf(args);
  if (!command) return false;
  const first = args.indexOf(command) + 1;
  const next = args[first];
  if (command === "remote") return next === "add";
  if (command === "worktree") return next !== "list";
  if (command === "config")
    return (
      next === "--remove-section" ||
      next === "--replace-all" ||
      next === "--add" ||
      (next !== undefined && !next.startsWith("-") && args.length > first + 1)
    );
  if (command === "symbolic-ref") return next === "HEAD" && args.length > first + 1;
  if (command === "hash-object") return args.includes("-w");
  return writeCommands.has(command);
}

function unavailable(message: string): MethodError {
  return new MethodError(errorCode.gitUnavailable, message);
}

function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  ended: () => unknown,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(ended());
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

class Tail {
  #bytes: Buffer;
  #end = 0;
  #filled = 0;

  constructor(size: number) {
    this.#bytes = Buffer.alloc(size);
  }

  write(chunk: Buffer): void {
    const size = this.#bytes.length;
    if (chunk.length >= size) {
      chunk.copy(this.#bytes, 0, chunk.length - size);
      this.#end = 0;
      this.#filled = size;
      return;
    }
    const first = Math.min(chunk.length, size - this.#end);
    chunk.copy(this.#bytes, this.#end, 0, first);
    chunk.copy(this.#bytes, 0, first);
    this.#end = (this.#end + chunk.length) % size;
    this.#filled = Math.min(size, this.#filled + chunk.length);
  }

  text(): string {
    if (this.#filled < this.#bytes.length) {
      return this.#bytes.subarray(0, this.#filled).toString("utf8");
    }
    const bytes = Buffer.concat([
      this.#bytes.subarray(this.#end),
      this.#bytes.subarray(0, this.#end),
    ]);
    let start = 0;
    while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
    return bytes.subarray(start).toString("utf8");
  }
}

function runGit(
  command: GitCommand,
  env: AgentEnvironment,
  signal: AbortSignal,
  ended: () => unknown,
  processes = command.clone?.processes,
  system = programs,
): Promise<GitOutput> {
  return new Promise<GitOutput>((resolve, reject) => {
    const environment = command.localOnly
      ? { ...env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" }
      : command.clone
        ? { ...env, GIT_ALLOW_PROTOCOL: "https:ssh" }
        : env;
    let tree: ProgramTree;
    try {
      const start = system.start(
        "git",
        [...optionsFor(system), ...command.args],
        environment,
        command.cwd,
      );
      tree = startTree(
        system,
        start,
        {
          cwd: command.cwd,
          env: environment,
          detached: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        },
        { onExit: "force" },
      );
    } catch (error) {
      const missing = isSystemError(error) && error.code === "ENOENT";
      return reject(unavailable(missing ? missingGitMessage : osReason(error)));
    }
    const { child } = tree;
    let ending: "timeout" | "cut" | "overflow" | "unrecorded" | undefined;
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const end = (reason: NonNullable<typeof ending>) => {
      if (ending !== undefined) return;
      ending = reason;
      tree.force();
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const onAbort = () => end("timeout");
    let removed = false;
    const remove = () => {
      if (removed || child.pid === undefined) return;
      removed = true;
      processes?.remove(child.pid, tree);
    };
    child.once("error", (error) => {
      if (child.pid === undefined || tree.windows) {
        remove();
        if (!ending)
          finish(() => reject(unavailable(tree.windows ? osReason(error) : missingGitMessage)));
      }
    });
    if (child.pid === undefined) return;
    const pid = child.pid;
    command.onStart?.(tree);
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdin?.on("error", () => {});
    child.stdin?.end(command.input);
    const chunks: Buffer[] = [];
    let kept = 0;
    const stderr = new Tail(maxStderrBytes);
    const keep = (chunk: Buffer) => {
      if (ending !== undefined) return;
      if (!chunk.length) return;
      const room = command.maxStdout - kept;
      const part = chunk.length <= room ? chunk : chunk.subarray(0, room);
      if (command.onStdout) {
        if (command.onStdout(command.overflow === "drop" ? chunk : part) === "cut") {
          end("cut");
          return;
        }
      } else if (part.length) chunks.push(part);
      kept += part.length;
      if (chunk.length <= room || command.overflow === "drop") return;
      end(command.overflow === "cut" ? "cut" : "overflow");
    };
    const read = async () => {
      const filter = command.filterStdout;
      if (!filter) {
        child.stdout?.on("data", keep);
        return;
      }
      if (!child.stdout) return;
      const stdout: AsyncIterable<Buffer> = child.stdout;
      for await (const data of stdout) {
        if (ending !== undefined) break;
        const filtered = filter(data);
        keep(
          await (tree.windows ? untilAborted(Promise.resolve(filtered), signal, ended) : filtered),
        );
      }
    };
    const output = read().catch((error: unknown) => {
      if (ending !== undefined) return;
      end("cut");
      finish(() => reject(error));
    });
    const clone = command.clone;
    const decoder = clone && new StringDecoder("utf8");
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr.write(chunk);
      if (!decoder || !clone) return;
      // Each invalid byte can become three UTF-8 bytes, plus one buffered character.
      const step = Math.floor((4096 - 4) / 3);
      for (let offset = 0; offset < chunk.length; offset += step) {
        const text = decoder.write(chunk.subarray(offset, offset + step));
        if (text) clone.onStderr(text);
      }
    });
    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});
    if (processes) {
      try {
        processes.add(pid, undefined, tree);
      } catch {
        end("unrecorded");
      }
    }
    child.once("exit", () => {
      tree.force();
      remove();
    });
    child.once("close", (code) => {
      void output.then(() =>
        finish(() => {
          const last = decoder?.end();
          if (last) clone?.onStderr(last);
          if (ending === "unrecorded")
            reject(
              new MethodError(
                errorCode.failed,
                clone ? "Could not record the clone process." : "Could not record the Git process.",
              ),
            );
          else if (ending === "timeout") reject(ended());
          else if (ending === "overflow")
            reject(new MethodError(errorCode.tooLarge, tooLargeMessage));
          else
            resolve({
              code: tree.windows && ending === "cut" ? null : code,
              stdout: Buffer.concat(chunks),
              cut: ending === "cut",
              stderr: stderr.text(),
            });
        }),
      );
    });
  });
}
