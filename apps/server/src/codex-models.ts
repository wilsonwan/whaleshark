import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  maxModelDescriptionLength,
  maxModelNameLength,
  maxModels,
  maxThinkingLevels,
  modelIdSchema,
  thinkingLevelIdSchema,
  type AgentModel,
} from "@whaleshark/protocol";
import type { CheckOptions } from "./adapter.ts";
import { startAgentProcess, type AgentProcess } from "./agent-process.ts";
import { serverApp } from "./app.ts";
import type { CodexProgram } from "./codex.ts";
import { CodexRpc, isFields, type Fields } from "./codex-rpc.ts";
import type { TextCleaner } from "./clean-text.ts";
import type { SessionClock } from "./timeline.ts";

export const initializeTimeoutMs = 10_000;
export const requestTimeoutMs = 30_000;

/** Resolves with the user agent Codex names, or an empty string when it names none. */
export async function initialise(rpc: CodexRpc, session: boolean): Promise<string> {
  const result = await rpc.request(
    "initialize",
    {
      clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
      capabilities: session
        ? { experimentalApi: true, requestAttestation: false, requiredHumanApproval: true }
        : null,
    },
    initializeTimeoutMs,
  );
  rpc.notify("initialized");
  return isFields(result) && typeof result.userAgent === "string" ? result.userAgent : "";
}

const names = new Map([
  ["none", "None"],
  ["minimal", "Minimal"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
  ["ultra", "Ultra"],
  ["persistent", "Persistent"],
]);

export function lowestCodexEffort(model: AgentModel) {
  for (const effort of names.keys()) {
    if (model.thinkingLevels.some(({ id }) => id === effort)) return effort;
  }
}

export interface CodexModel {
  listed: AgentModel;
  fastTier?: string;
  effort: string | null;
  images: boolean | undefined;
  /** Whether it takes recordings, from its `inputModalities`. */
  audio: boolean;
}

function label(value: unknown, limit: number, clean: TextCleaner): string {
  return typeof value === "string" ? clean.line(value, limit) : "";
}

export function readModel(value: unknown, clean: TextCleaner): CodexModel | undefined {
  if (!isFields(value) || value.hidden === true) return;
  const id = modelIdSchema.safeParse(value.model);
  if (!id.success) return;
  const levels = new Set<string>();
  if (Array.isArray(value.supportedReasoningEfforts)) {
    for (const entry of value.supportedReasoningEfforts) {
      if (!isFields(entry)) continue;
      const level = thinkingLevelIdSchema.safeParse(entry.reasoningEffort);
      if (level.success) levels.add(level.data);
      if (levels.size === maxThinkingLevels) break;
    }
  }
  const effort = thinkingLevelIdSchema.safeParse(value.defaultReasoningEffort).data ?? null;
  const tier: unknown = Array.isArray(value.serviceTiers)
    ? value.serviceTiers.find(
        (item) => isFields(item) && (item.id === "fast" || item.id === "priority"),
      )
    : undefined;
  const fastTier =
    isFields(tier) && typeof tier.id === "string"
      ? tier.id
      : Array.isArray(value.additionalSpeedTiers) && value.additionalSpeedTiers.includes("fast")
        ? "fast"
        : undefined;
  const audio = Array.isArray(value.inputModalities) && value.inputModalities.includes("audio");
  return structuredClone({
    ...(fastTier && { fastTier }),
    listed: {
      ...(fastTier && { fast: true }),
      ...(audio && { audio }),
      id: id.data,
      name: label(value.displayName, maxModelNameLength, clean) || id.data,
      description: label(value.description, maxModelDescriptionLength, clean) || null,
      default: value.isDefault === true,
      thinkingLevels: [...levels].map((id) => ({ id, name: names.get(id) ?? id })),
      defaultThinkingLevel: effort !== null && levels.has(effort) ? effort : null,
    },
    effort,
    images: Array.isArray(value.inputModalities)
      ? value.inputModalities.includes("image")
      : undefined,
    audio,
  });
}

/** Codex's own resolved configuration, or undefined when Codex does not give it. */
export async function readConfig(rpc: CodexRpc, cwd?: string): Promise<Fields | undefined> {
  const answer = await rpc
    .request(
      "config/read",
      { ...(cwd !== undefined && { cwd }), includeLayers: true },
      requestTimeoutMs,
    )
    .catch(() => undefined);
  return isFields(answer) ? answer : undefined;
}

/** With the model and the level the person set in Codex's configuration as the defaults. */
export function configuredModels(models: readonly CodexModel[], answer?: Fields): CodexModel[] {
  const config = isFields(answer?.config) ? answer.config : {};
  const { model, model_reasoning_effort: effort } = config;
  return models.map((entry) => {
    const level = entry.listed.thinkingLevels.find(({ id }) => id === effort)?.id;
    return {
      ...entry,
      ...(level && { effort: level }),
      listed: {
        ...entry.listed,
        ...(typeof model === "string" && { default: entry.listed.id === model }),
        ...(level && { defaultThinkingLevel: level }),
      },
    };
  });
}

export async function readModels(
  request: (params: Fields) => Promise<unknown>,
  clean: TextCleaner,
): Promise<CodexModel[]> {
  const models: CodexModel[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const answer = await request({ limit: maxModels, ...(cursor !== undefined && { cursor }) });
    if (!isFields(answer) || !Array.isArray(answer.data))
      throw new Error("Codex gave an unreadable model list");
    for (const entry of answer.data) {
      const model = readModel(entry, clean);
      if (model) models.push(model);
      if (models.length === maxModels) return models;
    }
    const next = answer.nextCursor;
    if (next === null) return models;
    if (typeof next !== "string" || next.length > 4096 || seen.has(next)) {
      throw new Error("Codex gave an invalid model list cursor");
    }
    cursor = structuredClone(next);
    seen.add(cursor);
  }
  return models;
}

export async function listCodexModels(
  program: CodexProgram,
  check: CheckOptions,
  clock: SessionClock,
): Promise<AgentModel[]> {
  return isolatedCodex(program, check, clock, "models", async (rpc) => {
    const models = await readModels(
      (params) => rpc.request("model/list", params, requestTimeoutMs),
      check.clean,
    );
    return configuredModels(models, await readConfig(rpc)).map((model) => model.listed);
  });
}

export async function isolatedCodex<T>(
  program: CodexProgram,
  { env, signal, clean }: CheckOptions,
  clock: SessionClock,
  purpose: "models" | "limits" | "conversations",
  work: (rpc: CodexRpc) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const folder = await mkdtemp(join(tmpdir(), `whaleshark-${purpose}-`));
  let agent: AgentProcess | undefined;
  let unexpected = false;
  let result: T;
  const fail = () => {
    unexpected = true;
    rpc.end();
  };
  const rpc = new CodexRpc({
    clean,
    clock,
    write: (text) => agent?.write(text),
    unreadBytes: () => agent?.stdin.writableLength ?? 0,
    onNotification: (method) => {
      if (
        method === "thread/started" ||
        method === "turn/started" ||
        (purpose === "limits" && method === "mcpServer/startupStatus/updated")
      )
        fail();
    },
    onRequest:
      purpose === "limits"
        ? () => {
            fail();
            return true;
          }
        : undefined,
    drop: () => {},
    rawLog: () => {},
  });
  const abort = () => rpc.end();
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    agent = await startAgentProcess({
      command: program.command,
      args: [...program.args, "app-server", "--listen", "stdio://"],
      folder,
      env:
        purpose === "models"
          ? env
          : { ...env, CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "1" },
      sessionId:
        purpose === "models"
          ? "the model listing"
          : purpose === "limits"
            ? "plan limits"
            : "the conversation list",
      processes: { add: () => {}, remove: () => {} },
      clock,
      log: () => {},
      rawLog: () => {},
      onOutput: (text) => rpc.push(text),
      onExit: abort,
    });
    signal.throwIfAborted();
    await initialise(rpc, false);
    signal.throwIfAborted();
    if (unexpected) throw new Error("Codex started unexpected work");
    result = await work(rpc);
  } finally {
    signal.removeEventListener("abort", abort);
    rpc.end();
    await agent?.close();
    await rm(folder, { recursive: true, force: true });
  }
  signal.throwIfAborted();
  if (unexpected) throw new Error("Codex started unexpected work");
  return result;
}
