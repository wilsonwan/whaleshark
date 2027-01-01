import type { z } from "zod";
import type { BrowserShares } from "../browser-shares.ts";
import type { AgentDevices } from "../devices/agent-devices.ts";
import type { Screenshots } from "../devices/screenshots.ts";
import type { Recordings } from "../recordings/recordings.ts";
import type { Terminals } from "../terminals/terminals.ts";
import type { VisualChecks } from "../visual-checks.ts";
import type { SessionClock } from "../timeline.ts";
import { cutString } from "../item-size.ts";
import {
  maxResultBytes,
  type Catalogue,
  type ToolEntry,
  type ToolOutcome,
  type ToolSessions,
} from "./catalogue.ts";
import type { ForgeTools } from "./forge-tools.ts";
import type { Conversation } from "./session-tools.ts";
import { callsPerMinute, maxRunningCalls, type Grant, type RunningCall } from "./tokens.ts";

export const agentClosedText = "The session's agent was closed, so this tool call ended.";
export const stoppingText = "The Whaleshark server is stopping, so this tool call ended.";
export const turnStoppedText = "The turn was stopped, so this tool call ended.";
export const turnEndedText = "The turn ended, so this tool call ended.";
export const needsTurnText = "This tool works only during a turn, and no turn is running.";
export const tooManyRunningText = `Too many tool calls are running: at most ${maxRunningCalls} run at once. Wait for one to end and call again.`;
export const tooLargeText = tooLarge(maxResultBytes);
function tooLarge(limit: number) {
  return `The tool's result was over ${limit} bytes, so the call failed.`;
}
export const failedText = "The tool failed. Try again later.";
export const cancelledText = "The tool call was cancelled.";

const maxNamedPaths = 3;
const maxPathLength = 100;
const maxUnknownNameLength = 64;

export function waitText(seconds: number): string {
  return `Too many tool calls: at most ${callsPerMinute} a minute. Wait ${seconds} ${seconds === 1 ? "second" : "seconds"} and call again.`;
}

/** Names at most the first three failing paths, each cut to 100 characters, and never a value. */
export function invalidInputText(issues: readonly { path: readonly PropertyKey[] }[]): string {
  const paths = issues
    .slice(0, maxNamedPaths)
    .map((issue) =>
      issue.path.length === 0
        ? "the input itself"
        : cutString(issue.path.map(String).join("."), maxPathLength),
    );
  return `The input does not fit the tool's schema at: ${paths.join(", ")}.`;
}

/** The input with JSON read from the fields that came as text where another type belongs, if any. */
function withReadText(input: unknown, issues: readonly z.core.$ZodIssue[]): object | undefined {
  const given = input as Record<string, unknown>;
  const read = new Map<string, unknown>();
  for (const { code, path } of issues) {
    const [field] = path;
    if (code !== "invalid_type" || path.length !== 1 || typeof field !== "string") continue;
    const text = given[field];
    if (typeof text !== "string") continue;
    try {
      read.set(field, JSON.parse(text));
    } catch {
      continue;
    }
  }
  return read.size === 0 ? undefined : { ...given, ...Object.fromEntries(read) };
}

/** An agent that has not seen a schema sends lists, numbers and booleans as JSON text. */
function parseInput({ input }: ToolEntry, args: unknown) {
  const parsed = input.safeParse(args);
  if (parsed.success) return parsed;
  const read = withReadText(args, parsed.error.issues);
  return read ? input.safeParse(read) : parsed;
}

const cancellationCodes = new Map([
  [agentClosedText, "agent_closed"],
  [stoppingText, "server_stopping"],
  [turnStoppedText, "turn_stopped"],
  [turnEndedText, "turn_ended"],
]);

type Ending = ["ok"] | ["error" | "refused", string];

export type CallResult = ToolOutcome | { unknownTool: string };

export interface CallRequest {
  name: string;
  args: unknown;
  /** Fires when the agent closes the connection or cancels the call: the result is dropped. */
  signal: AbortSignal;
  /** Resolves once the answer was written or the connection closed. */
  answered?: Promise<void>;
  scrubGrant?: (text: string) => string;
  load: (names: readonly string[]) => void;
}

export interface ToolCallsOptions {
  catalogue: Catalogue;
  sessions: () => ToolSessions;
  browserDisabled?: (session: string) => Grant["browserDisabled"];
  browser?: () => BrowserShares;
  visuals?: () => VisualChecks;
  terminals?: () => Terminals;
  devices?: () => AgentDevices;
  screenshots?: () => Screenshots;
  recordings?: () => Recordings;
  conversation?: () => Conversation;
  forge?: () => ForgeTools;
  clock: SessionClock;
  log: (line: string) => void;
}

/** Runs a call only within its token's rate and concurrency limits. */
export class ToolCalls {
  #options: ToolCallsOptions;

  constructor(options: ToolCallsOptions) {
    this.#options = options;
  }

  async call(grant: Grant, request: CallRequest): Promise<CallResult> {
    const { catalogue, clock, sessions } = this.#options;
    const started = clock.now();
    const entry = catalogue.entries.get(request.name);
    let logDetail: string | undefined;
    const end = (result: CallResult, ...[ending, code]: Ending): CallResult => {
      const detail = code && logDetail ? `${code} (${logDetail})` : (code ?? logDetail);
      this.#options.log(
        `Tool call in session ${grant.session}: ${entry?.name ?? "an unknown tool"}, ${ending} in ${clock.now() - started} ms${detail === undefined ? "" : `: ${detail}`}`,
      );
      return result;
    };
    if (grant.revoked) return end({ error: agentClosedText }, "refused", "agent_closed");
    const wait = grant.bucket.take(started);
    if (wait > 0) return end({ error: waitText(wait) }, "refused", "rate_limited");
    if (grant.running.size >= maxRunningCalls)
      return end({ error: tooManyRunningText }, "refused", "too_many_running");
    if (
      grant.browserDisabled &&
      (request.name.startsWith("browser_") ||
        (request.name === "record_start" &&
          request.args &&
          typeof request.args === "object" &&
          "browser" in request.args))
    ) {
      const scope = grant.browserDisabled;
      return end(
        {
          error: `not_allowed: Agent browser access is off for this ${scope}. The person can change it in this ${scope}’s settings. Changes apply when the agent next starts. If suitable, check the local server’s response with an ordinary HTTP request.`,
        },
        "refused",
        "not_allowed",
      );
    }
    if (entry === undefined) {
      return end(
        { unknownTool: cutString(request.name, maxUnknownNameLength) },
        "refused",
        "unknown_tool",
      );
    }
    const parsed = parseInput(entry, request.args ?? {});
    if (!parsed.success) {
      if (
        (entry.area === "sessions" || entry.area === "schedules" || entry.area === "subagents") &&
        !entry.core
      ) {
        const bound = parsed.error.issues.find(
          (issue) => issue.code === "too_big" || issue.code === "too_small",
        );
        if (bound) {
          const field = bound.path.filter((part) => typeof part === "string").join(".");
          logDetail =
            bound.code === "too_big"
              ? `maximum for ${field} ${bound.maximum}`
              : `minimum for ${field} ${bound.minimum}`;
        }
      }
      return end(
        { error: entry.invalidInput ?? invalidInputText(parsed.error.issues) },
        "refused",
        "invalid_params",
      );
    }
    if (entry.needsTurn && !sessions().turnRunning(grant.session)) {
      return end({ error: needsTurnText }, "refused", "needs_turn");
    }
    const running: RunningCall = {
      controller: new AbortController(),
      needsTurn: entry.needsTurn,
      ...(request.answered && { answered: request.answered }),
    };
    let warning = "";
    const { signal } = running.controller;
    const dropped = () => running.controller.abort();
    request.signal.addEventListener("abort", dropped, { once: true });
    if (request.signal.aborted) dropped();
    grant.running.add(running);
    try {
      const outcome = await Promise.race([
        Promise.resolve().then(() =>
          entry.run({
            session: grant.session,
            input: parsed.data,
            signal,
            sessions: sessions(),
            browser: this.#options.browser?.(),
            visuals: this.#options.visuals?.(),
            terminals: this.#options.terminals?.(),
            devices: this.#options.devices?.(),
            screenshots: this.#options.screenshots?.(),
            recordings: this.#options.recordings?.(),
            conversation: this.#options.conversation?.(),
            forge: this.#options.forge?.(),
            scrubGrant: request.scrubGrant,
            onDispatch: (message) => {
              warning = message;
            },
            logDetail: (detail) => {
              logDetail = detail;
            },
            started,
            now: () => clock.now(),
            load: request.load,
          }),
        ),
        new Promise<undefined>((resolve) => {
          signal.addEventListener("abort", () => resolve(undefined), { once: true });
          if (signal.aborted) resolve(undefined);
        }),
      ]);
      if (signal.aborted || outcome === undefined) {
        return end(
          { error: (running.reason ?? cancelledText) + warning },
          "error",
          cancellationCodes.get(running.reason ?? cancelledText) ?? "cancelled",
        );
      }
      if ("error" in outcome)
        return end({ error: outcome.error }, "error", outcome.code ?? "tool_error");
      const bytes = Buffer.byteLength(outcome.text);
      if (bytes > catalogue.maxResultBytes) {
        return end(
          { error: tooLarge(catalogue.maxResultBytes) },
          "error",
          `result_too_large: its result was ${bytes} bytes, over ${catalogue.maxResultBytes}`,
        );
      }
      return end(outcome, "ok");
    } catch {
      return end({ error: failedText }, "error", "handler_failed");
    } finally {
      grant.running.delete(running);
      request.signal.removeEventListener("abort", dropped);
    }
  }
}

/** Ends running calls with a tool error that gives the reason; `only` picks which. */
export function endCalls(
  grant: Grant,
  reason: string,
  only: (call: RunningCall) => boolean = () => true,
): void {
  for (const call of grant.running) {
    if (!only(call) || call.controller.signal.aborted) continue;
    call.reason = reason;
    call.controller.abort(reason);
  }
}
