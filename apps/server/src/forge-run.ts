import { errorCode, redactForgeTokens as redact, stackMergeTimeoutMs } from "@whaleshark/protocol";
import { isUtf8 } from "node:buffer";
import type { AgentEnvironment, EnvironmentReader } from "./agent-environment.ts";
import { startTree, type ProgramTree } from "./program-tree.ts";
import { ProgramRefusal, programs, type Programs } from "./program.ts";
import { compareVersions, formatVersion, parseVersion, type Version } from "./agent-versions.ts";
import { ForgeSlots } from "./forge-slots.ts";
import {
  LogResponse,
  badLog,
  logDeadlineMs,
  logTimeout,
  maxStdout,
  outputOverflow,
} from "./forge-log-stream.ts";
import { GitHubToolNeeded, type GitHubTool } from "./forge-github-tool.ts";
import type { ForgeRequest, ForgeWriteRequest, LogSink } from "./forge.ts";
import { gitMessage } from "./git-run.ts";
import { decodeLine } from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import { isWithin, type SessionClock } from "./timeline.ts";

const minimum: Version = [2, 45, 0];
const missing =
  "GitHub's tool, gh, is not installed on the computer with the server, and Whaleshark has none for its processor. Install it there, then sign in.";
const doesNotStart = "GitHub's tool, gh, does not start on the computer with the server.";
const signedOut =
  "GitHub is not signed in on the computer with the server. Sign in to it in Whaleshark.";

/** GitHub could not be reached, or answered that it has a problem of its own. */
export class GitHubAway extends MethodError {
  /** Whether a change may have reached GitHub all the same. */
  readonly reached: boolean;

  constructor(message: string, reached: boolean) {
    super(errorCode.forgeFailed, message);
    this.reached = reached;
  }
}

// gh prints the error of Go's HTTP client, such as
// Get "https://api.github.com/user": dial tcp 192.0.2.1:443: connect: network is unreachable
const clientErrorPattern =
  /^(?:Get|Post|Patch|Put|Delete) "https:\/\/api\.github\.com\/[^"]*": (.*)$/m;

function away(http: string | undefined, stderr: string) {
  if (/^gh: HTTP 5\d\d$/m.test(stderr))
    return new GitHubAway(
      `GitHub has a problem of its own (HTTP ${http}). Try again in a few minutes.`,
      true,
    );
  const cause = http === undefined ? clientErrorPattern.exec(stderr)?.[1] : undefined;
  if (cause === undefined) return undefined;
  const reason = redact(cause.slice(cause.lastIndexOf(": ") + 1).trim());
  return new GitHubAway(
    `The computer with the server cannot reach GitHub: ${reason}. Check its internet connection, then try again.`,
    !/^(?:proxyconnect tcp|dial tcp)\b/.test(cause),
  );
}

/** GitHub refused the sign-in that its tool still keeps. */
export class GitHubSignInRefused extends MethodError {
  constructor() {
    super(errorCode.forgeSignedOut, signedOut);
  }
}

const gitProtocolArgs = ["config", "get", "git_protocol", "--host", "github.com"];
const timeLimitMs = 30_000;
const maxStderr = 16 * 1024;

const browserReads = [
  "listIssues",
  "readIssue",
  "listPullRequests",
  "watchState",
  "readPullRequestFull",
  "listChangedFiles",
  "readFileDiff",
  "readStartItem",
  "readItems",
  "listComments",
  "readComment",
  "listChoices",
  "listRuns",
  "runBranch",
  "readRun",
  "readJob",
  "downloadLog",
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

export class UncertainChange extends MethodError {}

const pullWrites = [
  "stackPath",
  "retarget",
  "requestReviews",
  "pullTarget",
  "threadTarget",
  "mergeText",
  "addLineComment",
  "reply",
  "review",
  "setThreadResolved",
  "editPullRequest",
  "revertPullRequest",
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
  | "approveRun"
  | "cancelRun"
  | (typeof browserReads)[number]
  | "account"
  | "findPullRequest"
  | "readPullRequest"
  | "createPullRequest"
  | "defaultBranch"
  | "listRepositories"
  | "repositoryOwners"
  | "createRepository"
  | "readRepository"
  | "gitProtocol"
  | "checks"
  | "statuses";

export interface GhOptions {
  system?: Programs;
  environment: EnvironmentReader;
  clock: SessionClock;
  /** Used when the environment has no `gh` of its own. */
  tool?: Pick<GitHubTool, "folder" | "path" | "available" | "renew">;
  log: (line: string) => void;
  /** Whether merge and squash messages lose the lines that credit an agent. */
  dropAgentCredit?: () => boolean;
  onSignedOut?: (reason: MethodError) => void;
  onRateLimit?: (reason: MethodError) => void;
}

export function tokenVariable(env: AgentEnvironment) {
  return ["GH_TOKEN", "GITHUB_TOKEN"].find((name) => env[name]);
}

export function grantScope(env: AgentEnvironment, scope: string) {
  const variable = tokenVariable(env);
  return variable
    ? `Renew ${variable} with ${scope} permission on the computer with the folder.`
    : `Run gh auth refresh -h github.com -s ${scope} on the computer with the folder.`;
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

/** The folders whose paths no message may show. */
export function configFolders(env: AgentEnvironment) {
  return [env.HOME, env.GH_CONFIG_DIR, env.XDG_CONFIG_HOME].filter(Boolean);
}

function timedOut() {
  return new MethodError(errorCode.timedOut, "GitHub did not answer within 30 seconds.");
}

export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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
    if (!refresh && this.#last && isWithin(clock, this.#last.at, 60_000)) return this.#last.value;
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
  readonly #system: Programs;
  #version = new MinuteCache<string | MethodError>();
  #slots = new ForgeSlots();
  #limit?: RateLimit;

  constructor(options: GhOptions) {
    this.#options = options;
    this.#system = options.system ?? programs;
  }

  restoreRateLimit(until: number) {
    const now = this.#options.clock.now();
    if (until > now && (!this.#limit || until > this.#limit.until))
      this.#limit = new RateLimit(now, until);
  }
  checkLimit() {
    if (this.#limit && this.#options.clock.now() < this.#limit.until) throw this.#limit;
  }

  stackStep(request: ForgeWriteRequest): ForgeWriteRequest {
    const reportBy = request.startedAt + stackMergeTimeoutMs - 15_000;
    const startedAt = this.#options.clock.now();
    if (startedAt + timeLimitMs > reportBy)
      throw new MethodError(
        errorCode.timedOut,
        "There is not enough time to start another step. Refresh the stack before continuing.",
      );
    return { ...request, startedAt };
  }

  async withinDeadline<T>(
    request: ForgeRequest,
    work: (signal: AbortSignal) => Promise<T>,
    kind: "api" | "download" | "local" = "api",
  ): Promise<T> {
    const { clock } = this.#options;
    request.signal.throwIfAborted();
    if (kind !== "local") this.checkLimit();
    const download = kind === "download";
    const remaining = request.startedAt + (download ? logDeadlineMs : timeLimitMs) - clock.now();
    const expired = download ? logTimeout : timedOut;
    if (remaining <= 0) throw expired();
    const controller = new AbortController();
    const timer = clock.setTimeout(() => controller.abort(expired()), remaining);
    try {
      return await work(AbortSignal.any([request.signal, controller.signal]));
    } finally {
      clock.clearTimeout(timer);
    }
  }

  checkJobDeadline(request: ForgeRequest) {
    if (this.#options.clock.now() >= request.startedAt + timeLimitMs) throw timedOut();
  }

  /** Looks for `gh` again at the next use. */
  forgetProgram() {
    this.#version.clear();
  }

  /**
   * The `gh` the reads use, with its environment. Throws when it is missing or too old: a
   * `GitHubToolNeeded` where the server can get one.
   */
  program(request: ForgeRequest): Promise<Program> {
    return this.withinDeadline(
      request,
      async (signal) => {
        const env = environment(await untilAborted(this.#options.environment(), signal));
        return { command: await this.#program(env, signal, configFolders(env)), env };
      },
      "local",
    );
  }

  /**
   * The `gh` Git may ask for the sign-in, and how the person set it to reach repositories.
   * Undefined when no `gh` can be used.
   */
  async cloneTool(
    request: ForgeRequest,
  ): Promise<{ command: string; protocol: "https" | "ssh" } | undefined> {
    try {
      const program = await this.program(request);
      const { stdout } = await this.withinDeadline(
        request,
        (signal) =>
          this.#logged("gitProtocol", () =>
            execute(this.#system, program, gitProtocolArgs, signal),
          ),
        "local",
      );
      return {
        command: program.command,
        protocol: decodeLine(stdout)?.trim() === "ssh" ? "ssh" : "https",
      };
    } catch (error) {
      if (error instanceof MethodError) return undefined;
      throw error;
    }
  }

  stream(request: ForgeRequest, endpoint: string, sink: LogSink) {
    return this.api(request, "downloadLog", endpoint, () => {}, undefined, undefined, sink);
  }

  api<T>(
    request: ForgeRequest,
    operation: Operation,
    endpoint: string,
    parse: (json: unknown) => T,
    body?: object,
    mutation?: Mutation,
    sink?: LogSink,
  ): Promise<T> {
    return this.withinDeadline(
      request,
      async (signal) => {
        const guard = mutation && request.writeGuard;
        if (guard) await guard.verify();
        signal.throwIfAborted();
        await this.#slots.acquire(signal, !!sink);
        try {
          this.checkLimit();
          const { clock } = this.#options;
          const env = environment(await untilAborted(this.#options.environment(), signal));
          const checkReady = () => {
            signal.throwIfAborted();
            this.checkLimit();
            const ms = request.startedAt + (sink ? logDeadlineMs : timeLimitMs) - clock.now();
            if (ms <= 0) throw sink ? logTimeout() : timedOut();
          };
          checkReady();
          const folders = [...(request.folders ?? []), ...configFolders(env)];
          const command = await this.#program(env, signal, folders);
          if (guard) {
            checkReady();
            await guard.verifyCheckout();
          }
          checkReady();
          mutation?.beforeSpawn();
          return await this.#logged(operation, async () => {
            const args = ["api", endpoint, "--hostname", "github.com", "--include"];
            if (mutation) args.push("--method", mutation.method);
            if (body) args.push("--input", "-");
            let sent = false;
            try {
              const output = await execute(
                this.#system,
                { command, env },
                args,
                signal,
                JSON.stringify(body),
                () => {
                  sent = true;
                  if (guard) guard.outcome.status = "sent";
                },
                sink &&
                  new LogResponse(async (chunk) => {
                    signal.throwIfAborted();
                    if (clock.now() >= request.startedAt + logDeadlineMs) throw logTimeout();
                    await sink(chunk);
                  }),
              );
              if (operation === "readJob") this.checkJobDeadline(request);
              if (sink && clock.now() >= request.startedAt + logDeadlineMs) throw logTimeout();
              const result = parse(
                apiReply(
                  output,
                  folders,
                  operation,
                  endpoint === "graphql",
                  clock.now(),
                  mutation,
                  () => {
                    sent = false;
                    if (guard) guard.outcome.status = undefined;
                  },
                ),
              );
              if (guard) guard.outcome.status = "accepted";
              return result;
            } catch (error) {
              if (error instanceof RateLimit && (!this.#limit || this.#limit.until < error.until)) {
                this.#limit = error;
                this.#slots.refuseWaiting(error);
                this.#options.onRateLimit?.(error);
              }
              if (
                operation !== "account" &&
                error instanceof MethodError &&
                error.code === errorCode.forgeSignedOut
              )
                this.#options.onSignedOut?.(error);
              if (mutation && sent && error instanceof MethodError)
                throw new UncertainChange(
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
          this.#slots.release(!!sink);
        }
      },
      sink ? "download" : "api",
    );
  }

  async #program(env: AgentEnvironment, signal: AbortSignal, folders: string[]) {
    const { clock, tool } = this.#options;
    const result = await this.#version.get(clock, signal, async (shared) => {
      const search = this.#system.folders(env);
      if (tool) search.push(tool.folder);
      const command = this.#system.find("gh", env, "agent", search);
      if (!command)
        return tool?.available
          ? new GitHubToolNeeded()
          : new MethodError(errorCode.forgeUnavailable, missing);
      const ours = command === tool?.path;
      const probe = { startedAt: clock.now(), signal: shared };
      try {
        return await this.#logged("version", async () => {
          const output = await this.withinDeadline(
            probe,
            (signal) => execute(this.#system, { command, env }, ["--version"], signal),
            "local",
          );
          checkVersion(output, folders);
          if (ours) tool.renew();
          return command;
        });
      } catch (error) {
        if (!(error instanceof MethodError) || error.code === errorCode.timedOut) throw error;
        if (ours && tool.available) return new GitHubToolNeeded();
        if (error.code === errorCode.forgeUnavailable) return error;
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
}

interface Output {
  streamed?: boolean;
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function checkVersion(output: Output, folders: string[]) {
  if (output.code !== 0) throw diagnostic(output.stderr, folders);
  const version = parseVersion(decodeLine(output.stdout) ?? "");
  if (!version)
    throw new MethodError(
      errorCode.forgeFailed,
      "The server cannot read the version of GitHub's tool.",
    );
  if (compareVersions(version, minimum) < 0) {
    throw new MethodError(
      errorCode.forgeUnavailable,
      `GitHub's tool, gh, is version ${formatVersion(version)} on the computer with the server. Whaleshark needs ${formatVersion(minimum)} or later. Update it there.`,
    );
  }
}

function execute(
  system: Programs,
  program: Program,
  args: string[],
  signal: AbortSignal,
  input?: string,
  onSpawn?: () => void,
  stream?: LogResponse,
): Promise<Output> {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new MethodError(errorCode.forgeUnavailable, doesNotStart));
    let tree: ProgramTree;
    try {
      const start = system.start(program.command, args, program.env);
      tree = startTree(
        system,
        start,
        {
          cwd: "/",
          env: program.env,
          detached: true,
        },
        { onExit: "force" },
      );
    } catch (error) {
      if (error instanceof ProgramRefusal)
        return reject(new MethodError(errorCode.forgeUnavailable, error.message));
      return failed();
    }
    const { child } = tree;
    child.once("error", failed);
    if (child.pid === undefined) return;
    onSpawn?.();

    const chunks: Buffer[] = [];
    let size = 0;
    let tail: Buffer = Buffer.alloc(0);
    let partialLine = false;
    let failure: MethodError | undefined;
    const stopGroup = () => tree.force();
    const stop = () => {
      stopGroup();
      child.stdout!.destroy();
      child.stderr!.destroy();
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
    const consume = async () => {
      try {
        const streamBytes: AsyncIterable<Buffer> = child.stdout!;
        for await (const chunk of streamBytes) {
          if (stream) await untilAborted(stream.push(chunk), signal);
          else {
            size += chunk.length;
            if (size > maxStdout) throw outputOverflow();
            chunks.push(chunk);
          }
        }
      } catch (error) {
        failure = error instanceof MethodError ? error : badLog();
        stop();
      }
    };
    const consumed = consume();
    child.stderr!.on("data", (chunk: Buffer) => {
      const bytes = chunk.length > maxStderr ? chunk : Buffer.concat([tail, chunk]);
      if (bytes.length > maxStderr) partialLine = bytes[bytes.length - maxStderr - 1] !== 10;
      tail = bytes.subarray(-maxStderr);
    });
    child.stderr!.on("error", () => {
      if (stream) {
        failure = badLog();
        stop();
      }
    });
    child.once("exit", stopGroup);
    child.once("close", (code) => {
      void consumed.then(() => {
        signal.removeEventListener("abort", stop);
        if (signal.aborted) reject(signal.reason);
        else if (failure) reject(failure);
        else {
          const start = partialLine ? tail.indexOf(10) + 1 : 0;
          const stderr = partialLine && start === 0 ? "" : tail.toString("utf8", start);
          resolve({
            code,
            stdout: stream?.output() ?? Buffer.concat(chunks),
            stderr,
            streamed: stream?.streamed,
          });
        }
      });
    });
  });
}

export { redact };

export class ExistingPullRequest extends MethodError {}

export class RateLimit extends MethodError {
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
        operation === "readJob" ||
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
  if (operation === "readJob" || operation === "downloadLog")
    return "GitHub has no such job or log, or this sign-in cannot see it.";
  if (
    operation === "readRun" ||
    operation === "rerunRun" ||
    operation === "approveRun" ||
    operation === "cancelRun"
  )
    return "GitHub has no such run, or this sign-in cannot see it.";
  if (operation === "createIssue" || operation === "issueLabels" || operation === "readRepository")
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
  { code, stdout, stderr, streamed }: Output,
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
    if (operation === "downloadLog") {
      if (!streamed) throw badLog();
      return;
    }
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
  if (http === "401") throw new GitHubSignInRefused();
  if (code === 4) throw new MethodError(errorCode.forgeSignedOut, signedOut);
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
  if (operation === "readItems" && graphError && http === "200") return json;
  if (
    http === "403" ||
    hasGraphError("FORBIDDEN") ||
    (operation === "repositoryOwners" && hasGraphError("INSUFFICIENT_SCOPES"))
  ) {
    const fallback = "This GitHub sign-in may not do that in this repository.";
    throw new MethodError(
      errorCode.forgeNoPermission,
      operation === "setAutoMerge" ? diagnosticText(message, folders, fallback) : fallback,
    );
  }
  if (
    operation === "revertPullRequest" &&
    (data?.data == null || record(data.data)?.revertPullRequest === null) &&
    (http === "409" ||
      hasGraphError("CONFLICT") ||
      hasGraphMessage(/conflict|(?:could not|cannot|couldn[’\x27]t|can[’\x27]t) (?:be )?revert/i))
  ) {
    refusedChange();
    throw new MethodError(
      errorCode.forgeConflict,
      "GitHub could not revert this pull request because of conflicts.",
    );
  }
  if (operation === "issueLabels" && hasGraphError("NOT_FOUND"))
    throw diagnostic(message || "A selected label does not exist in this repository.", folders);
  if ((http === "404" && operation !== "account") || hasGraphError("NOT_FOUND"))
    throw new MethodError(errorCode.notFound, missingMessage(operation, mutation));
  if (operation === "downloadLog" || operation === "readJob") {
    if (http === "410") throw new MethodError(errorCode.notFound, missingMessage(operation));
    throw badLog();
  }
  const absent = message ? undefined : away(http, stderr);
  if (absent && !absent.reached) refusedChange();
  if (absent) throw absent;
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

export function diagnosticText(text: string, folders: string[], fallback: string) {
  const cleaned = redact(text.replace(/\t/g, " ").replace(/(?!\n)\p{Cc}/gu, ""))
    .replace(/((?:proxy-)?authorization *[:=])[^\n]*(?:\n [^\n]*)*/gi, "$1 ***")
    .replace(/((?:basic|bearer|token|gh_token|github_token)[ :=]+)\S+/gi, "$1***");
  return cleaned.trim() ? gitMessage(cleaned, [], folders) : fallback;
}
