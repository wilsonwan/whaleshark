import { errorCode, redactForgeTokens as redact } from "@whaleshark/protocol";
import { isUtf8 } from "node:buffer";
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

const browserReads = [
  "listIssues",
  "readIssue",
  "listPullRequests",
  "readPullRequestFull",
  "listChangedFiles",
  "readFileDiff",
  "readStartItem",
  "listComments",
  "readComment",
  "listChoices",
  "listRuns",
  "runBranch",
  "readRun",
] as const;

export type Mutation = {
  method: "POST" | "PATCH" | "DELETE" | "PUT";
  field?: string;
  status: 200 | 201 | 202;
  empty?: boolean;
  beforeSpawn: () => void;
  invalidate: () => void;
};

const issueReplies = [
  "issueTarget",
  "commentTarget",
  "createIssue",
  "editIssue",
  "setIssueState",
  "setLabels",
  "setAssignees",
  "setMilestone",
  "addSubIssue",
  "removeSubIssue",
] as const;

const pullWrites = [
  "pullTarget",
  "threadTarget",
  "addLineComment",
  "reply",
  "review",
  "setThreadResolved",
  "editPullRequest",
  "setDraft",
  "updateBranch",
  "merge",
  "setAutoMerge",
  "setPullRequestState",
] as const;

type Operation =
  | (typeof pullWrites)[number]
  | (typeof issueReplies)[number]
  | "issueLabels"
  | "addComment"
  | "rerunRun"
  | "cancelRun"
  | (typeof browserReads)[number]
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
  onSignedOut?: () => void;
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

  clear() {
    this.#last = undefined;
    this.#reading = undefined;
  }

  async get(
    clock: SessionClock,
    signal: AbortSignal,
    read: (signal: AbortSignal) => Promise<T>,
    refresh = false,
    onStore?: (value: T) => void,
  ): Promise<T> {
    signal.throwIfAborted();
    if (!refresh && this.#last && clock.now() - this.#last.at < 60_000) return this.#last.value;
    if (!this.#reading) {
      this.#last = undefined;
      const controller = new AbortController();
      const result = read(controller.signal)
        .then((value) => {
          if (this.#reading?.controller === controller) {
            this.#last = { at: clock.now(), value };
            onStore?.(value);
          }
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
      if (--reading.users === 0) {
        if (this.#reading === reading) this.#reading = undefined;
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
  #limit?: RateLimit;

  constructor(options: GhOptions) {
    this.#options = options;
  }

  #checkLimit() {
    if (this.#limit && this.#options.clock.now() < this.#limit.until) throw this.#limit;
  }

  async withinDeadline<T>(
    request: ForgeRequest,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { clock } = this.#options;
    request.signal.throwIfAborted();
    this.#checkLimit();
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
    mutation?: Mutation,
  ): Promise<T> {
    return this.withinDeadline(request, async (signal) => {
      await this.#acquire(signal);
      try {
        this.#checkLimit();
        const { clock } = this.#options;
        const env = environment(await untilAborted(this.#options.environment(), signal));
        const checkReady = () => {
          signal.throwIfAborted();
          this.#checkLimit();
          const ms = request.startedAt + timeLimitMs - clock.now();
          if (ms <= 0) throw timedOut();
        };
        checkReady();
        const folders = [
          ...(request.folders ?? []),
          env.HOME,
          env.GH_CONFIG_DIR,
          env.XDG_CONFIG_HOME,
        ].filter(Boolean);
        const command = await this.#program(env, signal, folders);
        checkReady();
        mutation?.beforeSpawn();
        return await this.#logged(operation, async () => {
          const args = ["api", endpoint, "--hostname", "github.com", "--include"];
          if (mutation) args.push("--method", mutation.method);
          if (body) args.push("--input", "-");
          let sent = false;
          try {
            const output = await execute(
              { command, env },
              args,
              signal,
              JSON.stringify(body),
              () => {
                sent = true;
              },
            );
            return parse(
              apiReply(
                output,
                folders,
                operation,
                endpoint === "graphql",
                clock.now(),
                mutation,
                () => {
                  sent = false;
                },
              ),
            );
          } catch (error) {
            if (error instanceof RateLimit && (!this.#limit || this.#limit.until < error.until))
              this.#limit = error;
            if (
              operation !== "account" &&
              error instanceof MethodError &&
              error.code === errorCode.forgeSignedOut
            )
              this.#options.onSignedOut?.();
            if (mutation && sent && error instanceof MethodError)
              throw new MethodError(
                error.code,
                (operation === "merge"
                  ? "The pull request may have merged. Load it again. "
                  : "The change may have happened. Load the item again. ") + error.message,
              );
            throw error;
          } finally {
            if (sent) mutation?.invalidate();
          }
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
  onSpawn?: () => void,
): Promise<Output> {
  return new Promise((resolve, reject) => {
    const child = spawn(program.command, args, { cwd: "/", env: program.env, detached: true });
    child.once("error", () => reject(new MethodError(errorCode.forgeUnavailable, missing)));
    if (child.pid === undefined) return;
    onSpawn?.();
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

export { redact };

export class ExistingPullRequest extends MethodError {}

class RateLimit extends MethodError {
  readonly until: number;

  constructor(now: number, reset: number) {
    const timed = Number.isSafeInteger(reset) && reset > now;
    const until = timed ? Math.min(reset, now + 3_600_000) : now + 60_000;
    const time = new Date(until).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    super(
      errorCode.forgeRateLimited,
      timed
        ? `GitHub's rate limit for this sign-in is used up until ${time}. Try again then.`
        : "GitHub's rate limit for this sign-in is used up. Try again in a few minutes.",
    );
    this.until = until;
  }
}

function exactId(key: string, value: unknown, context?: { source?: string }) {
  if (
    (key === "id" || key === "run_id" || key === "number") &&
    typeof value === "number" &&
    context?.source !== String(value)
  )
    return null;
  return value;
}

function response(stdout: Buffer, operation: Operation) {
  const headers = new Map<string, string>();
  const status = /^HTTP\/\d+(?:\.\d+)? (\d{3})\b/.exec(stdout.toString("latin1", 0, 32))?.[1];
  if (status) {
    const end = /\r?\n\r?\n/.exec(stdout.toString("latin1"));
    if (end) {
      const block = stdout.toString("latin1", 0, end.index);
      for (const [, name, value] of block.matchAll(
        /^(x-ratelimit-remaining|x-ratelimit-reset|retry-after):([^\r\n]*)/gim,
      )) {
        headers.set(name.toLowerCase(), value.trim());
      }
      stdout = stdout.subarray(end.index + end[0].length);
    }
  }
  try {
    const json: unknown = JSON.parse(
      decodeLine(stdout) ?? "",
      operation === "readRun" ||
        operation === "listRuns" ||
        operation === "readComment" ||
        pullWrites.some((reply) => reply === operation) ||
        issueReplies.some((reply) => reply === operation)
        ? exactId
        : undefined,
    );
    return { status, headers, json };
  } catch {
    return { status, headers, json: undefined, empty: stdout.length === 0 };
  }
}

function record(value: unknown) {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function fallbackStatus(data: Record<string, unknown> | undefined, stderr: string) {
  const status = data?.status;
  if ((typeof status === "number" || typeof status === "string") && /^\d{3}$/.test(String(status)))
    return String(status);
  const lines = stderr.trimEnd().split("\n");
  const reasonLine = lines.findLast((line) => /^(gh|fatal|error):/.test(line)) ?? lines.at(-1);
  return /\bHTTP (\d{3})\b/.exec(reasonLine ?? "")?.[1];
}

function milliseconds(header?: string) {
  return header && /^\d+$/.test(header) ? Number(header) * 1000 : NaN;
}

function missingMessage(operation: Operation, mutation?: Mutation) {
  if (operation === "readRun" || operation === "rerunRun" || operation === "cancelRun")
    return "GitHub has no such run, or this sign-in cannot see it.";
  if (operation === "createIssue" || operation === "issueLabels")
    return "GitHub has no such repository, or this sign-in cannot see it.";
  if (
    operation === "commentTarget" ||
    operation === "addComment" ||
    browserReads.some((read) => read === operation)
  )
    return "GitHub has no such issue or pull request, or this sign-in cannot see it.";
  if (pullWrites.some((reply) => reply === operation))
    return "GitHub has no such pull request, or this sign-in cannot see it.";
  if (operation === "issueTarget" || mutation)
    return "GitHub has no such issue, or this sign-in cannot see it.";
  return "GitHub has no such pull request, or this sign-in cannot see it.";
}

function refusedMutation(detail: unknown, http: string | undefined, field = "addComment") {
  const item = record(detail);
  const path = item?.path;
  if (path !== undefined && !(Array.isArray(path) && path.length === 1 && path[0] === field))
    return false;
  const code = item?.type ?? record(item?.extensions)?.code;
  return (
    code === "FORBIDDEN" || (http === "200" && code === "NOT_FOUND") || code === "RATE_LIMITED"
  );
}

function apiReply(
  { code, stdout, stderr }: Output,
  folders: string[],
  operation: Operation,
  graphql: boolean,
  now: number,
  mutation: Mutation | undefined,
  refusedChange: () => void,
) {
  if (
    !graphql &&
    (operation === "readFileDiff" || operation === "listChangedFiles") &&
    !isUtf8(stdout)
  ) {
    // Preserve literal U+FFFD. Lone surrogates mark undecodable bytes in JSON strings so the
    // file mapper can reject just that path or patch.
    const escaped = stdout.toString("latin1").replaceAll("\xef\xbf\xbd", "\\ufffd");
    stdout = Buffer.from(
      Buffer.from(escaped, "latin1").toString().replaceAll("�", "\\ud800\\ud800"),
    );
  }
  const { status, headers, json, empty } = response(stdout, operation);
  const data = record(json);
  const http = status ?? fallbackStatus(data, code === 0 ? "" : stderr);
  const errors = data?.errors;
  const graphError =
    graphql && errors !== undefined && !(Array.isArray(errors) && errors.length === 0);
  const negative = operation === "merge" && data?.merged === false;
  if (code === 0 && Number(http ?? 0) < 400 && !graphError && !negative) {
    if (mutation && status !== String(mutation.status))
      throw new MethodError(
        errorCode.forgeFailed,
        "GitHub gave an unexpected status for this change.",
      );
    if (json === undefined && !(mutation?.empty && empty))
      throw new MethodError(errorCode.forgeFailed, "GitHub gave an answer the server cannot read.");
    return json;
  }
  const details: unknown[] = Array.isArray(errors) ? errors : [];
  const restricted = http === "403" || http === "429";
  const graphRefusal =
    graphError &&
    (http === "200" || restricted) &&
    details.length > 0 &&
    details.every((detail) => refusedMutation(detail, http, mutation?.field));
  const clientError = http?.startsWith("4") && http !== "408";
  const refused = negative || code === 4 || clientError;
  if (graphError) {
    if (data?.data == null && (graphRefusal || (!mutation?.field && refused))) refusedChange();
  } else if (refused) refusedChange();
  if (code === 4 || http === "401") throw new MethodError(errorCode.forgeSignedOut, signedOut);
  const first = record(details[0])?.message ?? details[0];
  const message =
    typeof first === "string" ? first : typeof data?.message === "string" ? data.message : "";
  const hasGraphError = (type: string) =>
    graphError &&
    details.some((detail) => {
      const item = record(detail);
      return item?.type === type || record(item?.extensions)?.code === type;
    });
  const hasGraphMessage = (pattern: RegExp) =>
    graphError &&
    details.some((detail) => {
      const text = record(detail)?.message ?? detail;
      return typeof text === "string" && pattern.test(text);
    });
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const reason = message + "\n" + stderr;
  const limited = /rate limit|too many requests|abuse detection/i;
  if (
    http === "429" ||
    (restricted && (exhausted || limited.test(reason))) ||
    hasGraphError("RATE_LIMITED") ||
    hasGraphMessage(limited)
  ) {
    const secondaryLimit = /secondary|too many requests|abuse detection/i;
    const secondary =
      !exhausted && (restricted || secondaryLimit.test(reason) || hasGraphMessage(secondaryLimit));
    throw new RateLimit(
      now,
      secondary
        ? now + milliseconds(headers.get("retry-after"))
        : milliseconds(headers.get("x-ratelimit-reset")),
    );
  }
  if (http === "403" || hasGraphError("FORBIDDEN")) {
    const fallback = "This GitHub sign-in may not do that in this repository.";
    throw new MethodError(
      errorCode.forgeNoPermission,
      operation === "setAutoMerge" ? diagnosticText(message, folders, fallback) : fallback,
    );
  }
  if (operation === "issueLabels" && hasGraphError("NOT_FOUND"))
    throw diagnostic(message || "A selected label does not exist in this repository.", folders);
  if ((http === "404" && operation !== "account") || hasGraphError("NOT_FOUND"))
    throw new MethodError(errorCode.notFound, missingMessage(operation, mutation));
  const error = diagnostic(
    (mutation || http === "422" || graphError) && message ? message : stderr,
    folders,
  );
  if (operation === "merge") {
    if (http === "409")
      throw new MethodError(
        errorCode.forgeConflict,
        "New commits were pushed to this pull request since you opened it. Load it again before you merge.",
      );
    if (negative || clientError)
      throw new MethodError(
        errorCode.mergeRefused,
        "GitHub did not merge this pull request: " + error.message,
      );
  }
  if (http === "422" && /pull request already exists/i.test(reason))
    throw new ExistingPullRequest(error.code, error.message);
  throw error;
}

function diagnostic(text: string, folders: string[]) {
  return new MethodError(
    errorCode.forgeFailed,
    diagnosticText(text, folders, "GitHub failed without giving a reason."),
  );
}

function diagnosticText(text: string, folders: string[], fallback: string) {
  const cleaned = redact(text.replace(/\t/g, " ").replace(/(?!\n)\p{Cc}/gu, ""))
    .replace(/((?:proxy-)?authorization *[:=])[^\n]*(?:\n [^\n]*)*/gi, "$1 ***")
    .replace(/((?:basic|bearer|token|gh_token|github_token)[ :=]+)\S+/gi, "$1***");
  return cleaned.trim() ? gitMessage(cleaned, [], folders) : fallback;
}
