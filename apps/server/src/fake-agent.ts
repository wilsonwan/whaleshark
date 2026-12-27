import { maxSubagents, omittedSubagents, SubagentProgress } from "./subagent-progress.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PermissionMode } from "@whaleshark/protocol";
import type {
  AdapterEvent,
  AgentAdapter,
  CheckOptions,
  ModeSwitch,
  ModelSwitch,
  ReportedModel,
  SubagentStop,
  TitleOptions,
} from "./adapter.ts";
import { LineSplitter, startAgentProcess } from "./agent-process.ts";
import { titleModelChoice } from "./title-model.ts";
import type { TitleAnswer } from "./test-title.ts";
import { fakeLimits, fakeAuthor, fakeModels, fakeModes } from "./fake-scripts.ts";

export const fakeProgramPath = fileURLToPath(new URL("./fake-agent-program.ts", import.meta.url));

const maxLine = 8 * 1024 * 1024;

const eventTypes = new Set([
  "item-added",
  "item-changed",
  "text-appended",
  "turn-ended",
  "reference",
  "conversation-gone",
  "request",
  "request-withdrawn",
  "message-taken",
  "context",
  "usage",
  "limits",
  "commands",
  "prompt-suggestion",
]);

async function fakeTitle(
  { text, folder, signal, processes, env, model, thinkingLevel }: TitleOptions,
  answer: TitleAnswer,
  operation: "--title" | "--pull-request" | "--commit" | "--clean-up",
  { clock, models }: FakeOptions,
): Promise<string> {
  signal.throwIfAborted();
  if (model !== undefined || thinkingLevel !== undefined)
    titleModelChoice(models ?? fakeModels, { model, thinkingLevel });
  let chunks: string[] | undefined = [];
  let bytes = 0;
  let finish: (code: number | null) => void;
  const exited = new Promise<number | null>((resolve) => {
    finish = resolve;
  });
  const agent = await startAgentProcess({
    command: process.execPath,
    args: [
      "--disable-sigusr1",
      fakeProgramPath,
      operation,
      answer,
      model ?? fakeModels[0].id,
      thinkingLevel ?? "",
    ],
    env,
    folder,
    processes,
    clock,
    sessionId: "a title",
    log: () => {},
    rawLog: () => {},
    onOutput: (part) => {
      bytes += Buffer.byteLength(part);
      if (bytes > 64 * 1024) chunks = undefined;
      else chunks?.push(part);
    },
    onExit: ({ code }) => finish(code),
  });
  const abort = () => void agent.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    agent.stdin.end(JSON.stringify(text) + "\n");
    if ((await exited) !== 0 || !chunks) throw new Error("The fake agent could not write a title");
    return chunks.join("");
  } finally {
    signal.removeEventListener("abort", abort);
    await agent.close();
  }
}

export interface FakeOptions {
  onTurn?: (text: string) => void;
  clock?: SessionClock;
  /** Overrides whether scripted turns sleep between chunks; inherits `WHALESHARK_FAKE_PACED` when omitted. */
  paced?: boolean;
  limits?: "limits" | "limits-fail" | "limits-slow" | "spend-reset";
  titleAnswer?: TitleAnswer;
  /** The models it lists. The fake's own two when absent. */
  models?: readonly ReportedModel[];
  /** Runs before each listing returns, to make it slow or make it fail. */
  listing?: (options: CheckOptions) => Promise<void>;
}

/**
 * The adapter of the scripted fake agent: deterministic, spending no model usage, run as a child
 * process like a real agent.
 */
export function fakeAdapterWith(options: FakeOptions): AgentAdapter {
  let banked = 2;
  return {
    id: "fake",
    name: fakeAuthor,
    permissionModes: fakeModes.map((mode) => ({ mode, enforcedBy: "agent" })),
    capabilities: {
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      audio: false,
      commands: true,
    },
    skills: {
      folders: (home, _env, within) =>
        [home, ...within].map((folder) => join(folder, ".fake/skills")),
    },
    agentDesktops: true,
    tools: "http",
    title: (request) => fakeTitle(request, options.titleAnswer ?? "normal", "--title", options),
    cleanUp: (request) =>
      fakeTitle(request, options.titleAnswer ?? "normal", "--clean-up", options),
    pullRequestText: (request) =>
      fakeTitle(request, options.titleAnswer ?? "normal", "--pull-request", options),
    commitText: (request) =>
      fakeTitle(request, options.titleAnswer ?? "normal", "--commit", options),
    check: async () => ({ state: "ready", version: null }),
    async readLimits({ signal }) {
      if (options.limits === "limits-fail")
        throw new Error("The fake agent cannot read plan limits");
      if (options.limits === "limits-slow") {
        signal.throwIfAborted();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        signal.throwIfAborted();
      }
      return { ...fakeLimits(), banked };
    },
    async spendReset() {
      if (!banked) throw new Error("The fake agent has no banked resets");
      banked--;
    },
    async listModels(listing) {
      await options.listing?.(listing);
      return options.models ?? fakeModels;
    },
    async open({
      sessionId,
      folder,
      mode,
      model,
      thinkingLevel,
      trusted,
      reference,
      tools,
      report,
      drop,
      rawLog,
      log,
      env,
      processes,
    }) {
      let switching: ((result: ModeSwitch) => void) | undefined;
      let switchingModel: ((result: ModelSwitch) => void) | undefined;
      let started = 0;
      const running = new Map<string, SubagentProgress>();
      const stopping = new Map<string, (result: SubagentStop) => void>();
      function play(event: AdapterEvent) {
        if (event.type === "turn-ended") {
          if (started > maxSubagents) report(omittedSubagents(started - maxSubagents));
          started = 0;
          for (const progress of running.values()) progress.cancel();
          running.clear();
          for (const resolve of stopping.values())
            resolve({ outcome: "failed", text: "The turn ended" });
          stopping.clear();
        }
        if (
          (event.type === "item-added" || event.type === "item-changed") &&
          event.content.kind === "subagent"
        ) {
          if (event.type === "item-added") {
            if (++started > maxSubagents) return;
            running.set(event.key, new SubagentProgress(options.clock ?? systemSessionClock));
          } else {
            const progress = running.get(event.key);
            if (!progress) return;
            if (event.content.status === "running") return progress.update(() => report(event));
            progress.cancel();
            running.delete(event.key);
            stopping.get(event.key)?.({ outcome: "stopped" });
            stopping.delete(event.key);
          }
        }
        report(event);
      }
      const lines = new LineSplitter(
        maxLine,
        (line) => {
          rawLog(line);
          const modelReply = parseModelReply(line);
          if (modelReply !== undefined) {
            const settle = switchingModel;
            switchingModel = undefined;
            settle?.(
              modelReply
                ? { outcome: "switched" }
                : { outcome: "refused", text: "The fake agent refuses to run that model" },
            );
            return;
          }
          const reply = parseModeReply(line);
          if (reply !== undefined) {
            const settle = switching;
            switching = undefined;
            settle?.(
              reply.switched
                ? { outcome: "switched" }
                : { outcome: "refused", text: `The fake agent has no mode ${reply.mode}` },
            );
            return;
          }
          const event = parseEvent(line);
          if (event) play(event);
          else drop("a line from the fake agent that is not an event");
        },
        () => {
          rawLog("(a line over 8 MiB was left out)");
          drop("a line from the fake agent over 8 MiB");
        },
      );
      const agent = await startAgentProcess({
        command: process.execPath,
        args: [
          "--disable-sigusr1",
          fakeProgramPath,
          sessionId,
          mode,
          trusted ? "trusted" : "untrusted",
          model ?? "",
          thinkingLevel ?? "",
          ...(reference === undefined ? [] : [reference]),
        ],
        env:
          options.paced === undefined
            ? env
            : { ...env, WHALESHARK_FAKE_PACED: options.paced ? "1" : "0" },
        folder,
        sessionId,
        log,
        rawLog,
        processes,
        clock: options.clock,
        onOutput: (text) => lines.push(text),
        onExit: (exit) => {
          lines.end();
          for (const progress of running.values()) progress.cancel();
          for (const resolve of stopping.values())
            resolve({ outcome: "failed", text: "The fake agent exited" });
          switching?.({ outcome: "failed", text: "The fake agent ended before it switched" });
          switching = undefined;
          switchingModel?.({ outcome: "failed", text: "The fake agent ended before it switched" });
          switchingModel = undefined;
          report({ type: "exited", ...exit });
        },
      });
      if (tools !== undefined) {
        tools.confirmServers?.(tools.servers.map((server) => server.name));
        agent.write(
          `${JSON.stringify({ type: "tools", url: tools.url, token: tools.token, servers: tools.servers })}\n`,
        );
      }
      return {
        startTurn: (text, attachments) => {
          options.onTurn?.(text);
          return agent.write(`${JSON.stringify({ type: "turn", text, attachments })}\n`);
        },
        compact: () => agent.write(`${JSON.stringify({ type: "compact" })}\n`),
        stopSubagent: (key) =>
          new Promise((resolve) => {
            if (!running.has(key))
              return resolve({ outcome: "failed", text: "The subagent ended" });
            stopping.set(key, resolve);
            agent.write(JSON.stringify({ type: "stop-subagent", key }) + "\n");
          }),
        interrupt: () => agent.write(`${JSON.stringify({ type: "interrupt" })}\n`),
        steer: (key, text, attachments) =>
          agent.write(`${JSON.stringify({ type: "steer", key, text, attachments })}\n`),
        answer: (key, answer) =>
          agent.write(`${JSON.stringify({ type: "answer", key, answer })}\n`),
        setMode: (next: PermissionMode) =>
          new Promise<ModeSwitch>((resolve) => {
            switching = resolve;
            agent.write(`${JSON.stringify({ type: "mode", mode: next })}\n`);
          }),
        setModel: (next, level) =>
          new Promise<ModelSwitch>((resolve) => {
            switchingModel = resolve;
            agent.write(
              `${JSON.stringify({ type: "model", model: next, thinkingLevel: level })}\n`,
            );
          }),
        close: () => agent.close(),
      };
    },
  };
}

export const fakeAdapter = fakeAdapterWith({});

function parseModelReply(line: string): boolean | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { type, switched } = value as { type?: unknown; switched?: unknown };
  return type === "model-reply" && typeof switched === "boolean" ? switched : undefined;
}

function parseModeReply(line: string): { mode: string; switched: boolean } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { type, mode, switched } = value as { type?: unknown; mode?: unknown; switched?: unknown };
  return type === "mode-reply" && typeof mode === "string" && typeof switched === "boolean"
    ? { mode, switched }
    : undefined;
}

function parseEvent(line: string): AdapterEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && eventTypes.has(type) ? (value as AdapterEvent) : undefined;
}
