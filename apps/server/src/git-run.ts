import { errorCode } from "@whaleshark/protocol";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { AgentProcessRecorder } from "./agent-records.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { killProcessGroup } from "./agent-process.ts";
import {
  compareVersions,
  formatVersion,
  readProgramVersion,
  type Version,
} from "./agent-versions.ts";
import { MethodError } from "./method-error.ts";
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

export const missingGitMessage =
  "Git is not installed on this connection, or is not on the PATH the server gives agents.";

export function oldGitMessage(found: Version): string {
  return `Git ${formatVersion(found)} is older than ${formatVersion(minimumGitVersion)}, the oldest Whaleshark works with. Update Git on this connection.`;
}

export const gitBusyMessage = "The server is running too many Git commands. Try again in a moment.";

const tooLargeMessage = "Git's output passed its limit.";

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
  clone?: { processes: AgentProcessRecorder; onStderr: (text: string) => void };
  /**
   * Runs the filters the repository's own configuration defines, as the person's own Git would.
   * Only for a command that writes file content into Git or into a worktree, where leaving them
   * out would change that content. Every other command runs the person's global and system
   * filters only.
   */
  repositoryFilters?: true;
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

export interface GitRunnerOptions {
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

  async run(command: GitCommand): Promise<GitOutput> {
    const { clock } = this.#options;
    const timedOut = () =>
      new MethodError(
        errorCode.timedOut,
        `Git did not answer within ${command.timeLimitMs / 1000} seconds.`,
      );
    if (command.signal?.aborted) throw command.signal.reason;
    const controller = new AbortController();
    const { signal } = controller;
    let outside: { reason: unknown } | undefined;
    const ended = () => (outside === undefined ? timedOut() : outside.reason);
    const endFromOutside = () => {
      if (signal.aborted) return;
      outside = { reason: command.signal?.reason };
      controller.abort();
    };
    command.signal?.addEventListener("abort", endFromOutside, { once: true });
    const remaining = command.startedAt + command.timeLimitMs - clock.now();
    if (remaining <= 0) controller.abort();
    const timer = remaining > 0 ? clock.setTimeout(() => controller.abort(), remaining) : undefined;
    try {
      if (signal.aborted) throw ended();
      await this.#acquire(signal, ended);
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
        const base = command.indexFile ? { ...env, GIT_INDEX_FILE: command.indexFile } : env;
        return await runGit(
          command,
          command.clone || command.repositoryFilters
            ? base
            : await withOwnFiltersOnly(command, base, signal, ended),
          signal,
          ended,
        );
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
        args: gitOptions,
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

const filterKey = /^filter\.(.+)\.(?:clean|smudge|process)\n/s;
const personalScopes: ReadonlySet<string> = new Set(["system", "global"]);

/**
 * The environment with every filter that the repository's own configuration defines turned off, so
 * that Git runs only the filters of the person's global and system configuration.
 */
async function withOwnFiltersOnly(
  command: GitCommand,
  env: AgentEnvironment,
  signal: AbortSignal,
  ended: () => unknown,
): Promise<AgentEnvironment> {
  const listed = await runGit(
    {
      cwd: command.cwd,
      args: ["config", "--show-scope", "-z", "--get-regexp", "^filter\\."],
      startedAt: command.startedAt,
      timeLimitMs: command.timeLimitMs,
      maxStdout: 1024 * 1024,
      overflow: "fail",
    },
    env,
    signal,
    ended,
  );
  const fields = listed.stdout.toString("utf8").split("\0");
  const names = new Set<string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const name = filterKey.exec(fields[index + 1]!)?.[1];
    if (name !== undefined && !personalScopes.has(fields[index]!)) names.add(name);
  }
  if (names.size === 0) return env;
  const settings = [...names].flatMap((name) => [
    [`filter.${name}.clean`, ""],
    [`filter.${name}.smudge`, ""],
    [`filter.${name}.process`, ""],
    [`filter.${name}.required`, "false"],
  ]);
  return {
    ...env,
    GIT_CONFIG_COUNT: String(settings.length),
    ...Object.fromEntries(
      settings.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${index}`, key!],
        [`GIT_CONFIG_VALUE_${index}`, value!],
      ]),
    ),
  };
}

function runGit(
  command: GitCommand,
  env: AgentEnvironment,
  signal: AbortSignal,
  ended: () => unknown,
): Promise<GitOutput> {
  return new Promise<GitOutput>((resolve, reject) => {
    const child = spawn("git", [...gitOptions, ...command.args], {
      cwd: command.cwd,
      env: command.localOnly
        ? { ...env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" }
        : command.clone
          ? { ...env, GIT_ALLOW_PROTOCOL: "https:ssh" }
          : env,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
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
      if (child.pid !== undefined) killProcessGroup(child.pid);
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const onAbort = () => end("timeout");
    child.once("error", () => {
      if (child.pid === undefined) finish(() => reject(unavailable(missingGitMessage)));
    });
    if (child.pid === undefined) return;
    const pid = child.pid;
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdin?.on("error", () => {});
    child.stdin?.end(command.input);
    const chunks: Buffer[] = [];
    let kept = 0;
    const stderr = new Tail(maxStderrBytes);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (ending !== undefined) return;
      const room = command.maxStdout - kept;
      if (chunk.length <= room) {
        chunks.push(chunk);
        kept += chunk.length;
        return;
      }
      if (room > 0) {
        chunks.push(chunk.subarray(0, room));
        kept += room;
      }
      if (command.overflow === "drop") return;
      end(command.overflow === "cut" ? "cut" : "overflow");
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
    if (clone) {
      try {
        clone.processes.add(pid);
      } catch {
        end("unrecorded");
      }
    }
    child.once("exit", () => {
      killProcessGroup(pid);
      clone?.processes.remove(pid);
    });
    child.once("close", (code) => {
      finish(() => {
        const last = decoder?.end();
        if (last) clone?.onStderr(last);
        if (ending === "unrecorded")
          reject(new MethodError(errorCode.failed, "Could not record the clone process."));
        else if (ending === "timeout") reject(ended());
        else if (ending === "overflow")
          reject(new MethodError(errorCode.tooLarge, tooLargeMessage));
        else
          resolve({
            code,
            stdout: Buffer.concat(chunks),
            cut: ending === "cut",
            stderr: stderr.text(),
          });
      });
    });
  });
}
