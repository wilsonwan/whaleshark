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
import { cutString } from "./item-size.ts";
import type { SessionClock } from "./timeline.ts";

export const initializeTimeoutMs = 10_000;
export const requestTimeoutMs = 30_000;

export async function initialise(rpc: CodexRpc, session: boolean): Promise<void> {
  await rpc.request(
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
}

const names = new Map([
  ["none", "None"],
  ["minimal", "Minimal"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
]);

export interface CodexModel {
  listed: AgentModel;
  effort: string | null;
  images: boolean | undefined;
}

function label(value: unknown, limit: number): string {
  return typeof value === "string" ? cutString(value, limit).replace(/\p{Cc}/gu, " ") : "";
}

export function readModel(value: unknown): CodexModel | undefined {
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
  return structuredClone({
    listed: {
      id: id.data,
      name: label(value.displayName, maxModelNameLength) || id.data,
      description: label(value.description, maxModelDescriptionLength) || null,
      default: value.isDefault === true,
      thinkingLevels: [...levels].map((id) => ({ id, name: names.get(id) ?? id })),
      defaultThinkingLevel: effort !== null && levels.has(effort) ? effort : null,
    },
    effort,
    images: Array.isArray(value.inputModalities)
      ? value.inputModalities.includes("image")
      : undefined,
  });
}

export async function readModels(
  request: (params: Fields) => Promise<unknown>,
): Promise<CodexModel[]> {
  const models: CodexModel[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const answer = await request({ limit: maxModels, ...(cursor !== undefined && { cursor }) });
    if (!isFields(answer) || !Array.isArray(answer.data))
      throw new Error("Codex gave an unreadable model list");
    for (const entry of answer.data) {
      const model = readModel(entry);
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
  { env, signal }: CheckOptions,
  clock: SessionClock,
): Promise<AgentModel[]> {
  signal.throwIfAborted();
  const folder = await mkdtemp(join(tmpdir(), "whaleshark-models-"));
  let agent: AgentProcess | undefined;
  let startedThread = false;
  const rpc = new CodexRpc({
    clock,
    write: (text) => agent?.write(text),
    unreadBytes: () => agent?.stdin.writableLength ?? 0,
    onNotification: (method) => {
      if (method === "thread/started" || method === "turn/started") startedThread = true;
    },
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
      env,
      sessionId: "the model listing",
      processes: { add: () => {}, remove: () => {} },
      log: () => {},
      rawLog: () => {},
      onOutput: (text) => rpc.push(text),
      onExit: abort,
    });
    await initialise(rpc, false);
    const models = await readModels((params) =>
      rpc.request("model/list", params, requestTimeoutMs),
    );
    if (startedThread) throw new Error("Codex started a thread while listing models");
    return models.map((model) => model.listed);
  } finally {
    signal.removeEventListener("abort", abort);
    rpc.end();
    await agent?.close();
    await rm(folder, { recursive: true, force: true });
  }
}
