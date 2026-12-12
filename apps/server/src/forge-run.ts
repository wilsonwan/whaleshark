import { errorCode } from "@whaleshark/protocol";
import { spawn } from "node:child_process";
import type { AgentEnvironment, EnvironmentReader } from "./agent-environment.ts";
import { killProcessGroup } from "./agent-process.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
import { compareVersions, formatVersion, parseVersion, type Version } from "./agent-versions.ts";
import type { ForgeRequest } from "./forge.ts";
import { gitMessage } from "./git-run.ts";
import { decodeLine } from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

const minimum: Version = [2, 45, 0];
const missing =
  "The GitHub CLI (gh) is not installed on this machine, or is not on the PATH the server gives agents. Install it and run gh auth login.";
const signedOut =
  "GitHub is not signed in on this machine. Run gh auth login in a terminal on it, then try again.";
const timeLimitMs = 30_000;
const maxStdout = 4 * 1024 * 1024;
const maxStderr = 16 * 1024;

type Operation =
  | "account"
  | "findPullRequest"
  | "readPullRequest"
  | "createPullRequest"
  | "defaultBranch"
  | "checks"
  | "statuses";

export interface GhOptions {
  environment: EnvironmentReader;
  clock: SessionClock;
  log: (line: string) => void;
}

function environment(base: AgentEnvironment) {
  const env = { ...base };
  for (const name of [
    "GH_HOST",
    "GH_REPO",
    "GH_DEBUG",
    "GH_PAGER",
    "GH_FORCE_TTY",
    "GH_BROWSER",
    "BROWSER",
    "GH_EDITOR",
    "GIT_EDITOR",
    "CLICOLOR_FORCE",
  ])
    delete env[name];
  return Object.assign(env, {
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    GH_SPINNER_DISABLED: "1",
    NO_COLOR: "1",
    CLICOLOR: "0",
    PAGER: "cat",
    LC_MESSAGES: "C",
  });
}

function timedOut() {
  return new MethodError(errorCode.timedOut, "GitHub did not answer within 30 seconds.");
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

interface Reading<T> {
  controller: AbortController;
  result: Promise<T>;
  users: number;
}

export class MinuteCache<T> {
  #last?: { at: number; value: T };
  #reading?: Reading<T>;

  async get(
    clock: SessionClock,
    signal: AbortSignal,
    read: (signal: AbortSignal) => Promise<T>,
    refresh = false,
  ): Promise<T> {
    signal.throwIfAborted();
    if (!refresh && this.#last && clock.now() - this.#last.at < 60_000) return this.#last.value;
    if (!this.#reading) {
      this.#last = undefined;
      const controller = new AbortController();
      const result = read(controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) this.#last = { at: clock.now(), value };
          return value;
        })
        .finally(() => {
          if (this.#reading?.controller === controller) this.#reading = undefined;
        });
      this.#reading = { controller, result, users: 0 };
    }
    const reading = this.#reading;
    reading.users++;
    try {
      return await untilAborted(reading.result, signal);
    } finally {
      if (--reading.users === 0 && this.#reading === reading) {
        this.#reading = undefined;
        reading.controller.abort(signal.reason);
      }
    }
  }
}

interface Program {
  command: string;
  env: AgentEnvironment;
}

export class GhRunner {
  #options: GhOptions;
  #version = new MinuteCache<string | MethodError>();
  #running = 0;
  #waiting = new Set<() => void>();

  constructor(options: GhOptions) {
    this.#options = options;
  }

  async withinDeadline<T>(
    request: ForgeRequest,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { clock } = this.#options;
    request.signal.throwIfAborted();
    const remaining = request.startedAt + timeLimitMs - clock.now();
    if (remaining <= 0) throw timedOut();
    const controller = new AbortController();
    const timer = clock.setTimeout(() => controller.abort(timedOut()), remaining);
    try {
      return await work(AbortSignal.any([request.signal, controller.signal]));
    } finally {
      clock.clearTimeout(timer);
    }
  }

  api<T>(
    request: ForgeRequest,
    operation: Operation,
    endpoint: string,
    parse: (json: unknown) => T,
    body?: object,
  ): Promise<T> {
    return this.withinDeadline(request, async (signal) => {
      await this.#acquire(signal);
      try {
        const { clock } = this.#options;
        const env = environment(await untilAborted(this.#options.environment(), signal));
        const checkDeadline = () => {
          signal.throwIfAborted();
          const ms = request.startedAt + timeLimitMs - clock.now();
          if (ms <= 0) throw timedOut();
        };
        checkDeadline();
        const folders = [
          ...(request.folders ?? []),
          env.HOME,
          env.GH_CONFIG_DIR,
          env.XDG_CONFIG_HOME,
        ].filter(Boolean);
        const command = await this.#program(env, signal, folders);
        checkDeadline();
        return await this.#logged(operation, async () => {
          const args = ["api", endpoint, "--hostname", "github.com"];
          if (body) args.push("--input", "-");
          const output = await execute({ command, env }, args, signal, JSON.stringify(body));
          if (output.code !== 0) throw failure(output, folders, operation);
          return parse(jsonOf(output.stdout));
        });
      } finally {
        const next = this.#waiting.values().next().value;
        if (next) {
          this.#waiting.delete(next);
          next();
        } else this.#running--;
      }
    });
  }

  async #program(env: AgentEnvironment, signal: AbortSignal, folders: string[]) {
    const { clock } = this.#options;
    const result = await this.#version.get(clock, signal, async (shared) => {
      const command = findProgram("gh", pathFolders(env.PATH));
      if (!command) return new MethodError(errorCode.forgeUnavailable, missing);
      const probe = { startedAt: clock.now(), signal: shared };
      try {
        return await this.#logged("version", async () => {
          const output = await this.withinDeadline(probe, (signal) =>
            execute({ command, env }, ["--version"], signal),
          );
          checkVersion(output, folders);
          return command;
        });
      } catch (error) {
        if (error instanceof MethodError && error.code === errorCode.forgeUnavailable) return error;
        throw error;
      }
    });
    if (result instanceof MethodError) throw result;
    return result;
  }

  async #logged<T>(operation: Operation | "version", work: () => Promise<T>): Promise<T> {
    const { clock, log } = this.#options;
    const start = clock.now();
    let outcome = "ok";
    try {
      return await work();
    } catch (error) {
      outcome = error instanceof MethodError ? error.code : "cancelled";
      throw error;
    } finally {
      log(`gh ${operation} ended with ${outcome} after ${clock.now() - start} ms`);
    }
  }

  async #acquire(signal: AbortSignal) {
    if (this.#running < 4) {
      this.#running++;
      return;
    }
    if (this.#waiting.size >= 32)
      throw new MethodError(
        errorCode.forgeBusy,
        "The server is making too many GitHub calls. Try again in a moment.",
      );
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        this.#waiting.delete(wake);
        reject(signal.reason);
      };
      const wake = () => {
        signal.removeEventListener("abort", leave);
        resolve();
      };
      this.#waiting.add(wake);
      signal.addEventListener("abort", leave, { once: true });
    });
  }
}

interface Output {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function checkVersion(output: Output, folders: string[]) {
  if (output.code !== 0) throw diagnostic(output.stderr, folders);
  const version = parseVersion(decodeLine(output.stdout) ?? "");
  if (!version)
    throw new MethodError(errorCode.forgeFailed, "The server cannot read the GitHub CLI version.");
  if (compareVersions(version, minimum) < 0) {
    throw new MethodError(
      errorCode.forgeUnavailable,
      `gh ${formatVersion(version)} is older than ${formatVersion(minimum)}, the oldest Whaleshark works with. Update gh on this machine.`,
    );
  }
}

function execute(
  program: Program,
  args: string[],
  signal: AbortSignal,
  input?: string,
): Promise<Output> {
  return new Promise((resolve, reject) => {
    const child = spawn(program.command, args, { cwd: "/", env: program.env, detached: true });
    child.once("error", () => reject(new MethodError(errorCode.forgeUnavailable, missing)));
    if (child.pid === undefined) return;
    const pid = child.pid;
    const chunks: Buffer[] = [];
    let size = 0;
    let tail: Buffer = Buffer.alloc(0);
    let partialLine = false;
    let overflow = false;
    const stop = () => {
      killProcessGroup(pid);
      child.stdout.destroy();
      child.stderr.destroy();
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxStdout) {
        overflow = true;
        stop();
      } else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const bytes = chunk.length > maxStderr ? chunk : Buffer.concat([tail, chunk]);
      if (bytes.length > maxStderr) partialLine = bytes[bytes.length - maxStderr - 1] !== 10;
      tail = bytes.subarray(-maxStderr);
    });
    child.stdout.on("error", () => {});
    child.stderr.on("error", () => {});
    child.once("exit", () => killProcessGroup(pid));
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else if (overflow)
        reject(new MethodError(errorCode.tooLarge, "GitHub's output passed 4 MiB."));
      else {
        const start = partialLine ? tail.indexOf(10) + 1 : 0;
        const stderr = partialLine && start === 0 ? "" : tail.toString("utf8", start);
        resolve({ code, stdout: Buffer.concat(chunks), stderr });
      }
    });
  });
}

function jsonOf(stdout: Buffer): unknown {
  try {
    return JSON.parse(decodeLine(stdout) ?? "");
  } catch {
    throw new MethodError(errorCode.forgeFailed, "GitHub gave an answer the server cannot read.");
  }
}

export function redact(text: string) {
  return text.replace(/(?:gh[pousr]_|github_pat_)[\w.-]+/gi, "***");
}

export class ExistingPullRequest extends MethodError {}

function failure({ code, stdout, stderr }: Output, folders: string[], operation: Operation) {
  let reply: unknown;
  try {
    reply = jsonOf(stdout);
  } catch {
    reply = null;
  }
  const data = reply && typeof reply === "object" ? reply : undefined;
  const status = String(
    data && "status" in data && (typeof data.status === "string" || typeof data.status === "number")
      ? data.status
      : "",
  );
  const lines = stderr.trimEnd().split("\n");
  const reasonLine = lines.findLast((line) => /^(gh|fatal|error):/.test(line)) ?? lines.at(-1);
  const http = status || /\bHTTP (\d{3})\b/.exec(reasonLine ?? "")?.[1];
  if (code === 4 || http === "401") return new MethodError(errorCode.forgeSignedOut, signedOut);
  if (http === "404" && operation !== "account")
    return new MethodError(
      errorCode.notFound,
      "GitHub has no such pull request, or this sign-in cannot see it.",
    );
  let text = stderr;
  if (http === "422" && data) {
    const errors: unknown = "errors" in data ? data.errors : undefined;
    const detail: unknown = Array.isArray(errors) ? errors[0] : undefined;
    const message =
      detail && typeof detail === "object" && "message" in detail ? detail.message : detail;
    if (typeof message === "string") text = message;
    else if ("message" in data && typeof data.message === "string") text = data.message;
  }
  const reason = diagnostic(text, folders);
  if (http === "422" && /pull request already exists/i.test(text + "\n" + stderr))
    return new ExistingPullRequest(reason.code, reason.message);
  return reason;
}

function diagnostic(text: string, folders: string[]) {
  const cleaned = redact(text.replace(/\t/g, " ").replace(/(?!\n)\p{Cc}/gu, ""))
    .replace(/((?:proxy-)?authorization *[:=])[^\n]*(?:\n [^\n]*)*/gi, "$1 ***")
    .replace(/((?:basic|bearer|token|gh_token|github_token)[ :=]+)\S+/gi, "$1***");
  const message = cleaned.trim()
    ? gitMessage(cleaned, [], folders)
    : "GitHub failed without giving a reason.";
  return new MethodError(errorCode.forgeFailed, message);
}
