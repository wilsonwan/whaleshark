import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type ModelInfo, type Query } from "@anthropic-ai/claude-agent-sdk";
import {
  maxModelDescriptionLength,
  maxModelNameLength,
  maxModels,
  maxThinkingLevelNameLength,
  maxThinkingLevels,
  thinkingLevelIdSchema,
} from "@whaleshark/protocol";
import type { ReportedModel } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { UserMessages } from "./claude-code-input.ts";
import { isolatedClaudeProcess } from "./claude-code-process.ts";
import { cutString } from "./item-size.ts";
import type { SessionClock } from "./timeline.ts";

/** The value of the row that stands for the model Claude Code runs when none is chosen. */
export const defaultModelValue = "default";

export const thinkingLevelNames: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export function withoutControlCharacters(text: string): string {
  return text.replace(/\p{Cc}/gu, " ");
}

export function claudeCodeModels(list: readonly ModelInfo[]): ReportedModel[] {
  const pointer = list.find((info) => info.value === defaultModelValue);
  const models = list.filter((info) => info !== pointer).slice(0, maxModels);
  const preferred = pointer && pointedModel(pointer, models);
  return models.map((info) => claudeCodeModel(info, info === preferred));
}

const contextSuffix = /\[[^[\]]*\]$/;

function pointedModel(pointer: ModelInfo, models: readonly ModelInfo[]): ModelInfo | undefined {
  const target = pointer.resolvedModel;
  if (!target) return;
  const exact = models.find((info) => info.resolvedModel === target || info.value === target);
  if (exact) return exact;
  const plain = (id: string | undefined) => id?.replace(contextSuffix, "");
  const alike = models.filter((info) =>
    [info.resolvedModel, info.value].some((id) => plain(id) === plain(target)),
  );
  return alike.length === 1 ? alike[0] : undefined;
}

export function claudeCodeModel(info: ModelInfo, isDefault: boolean): ReportedModel {
  return {
    id: info.value,
    name: cutString(withoutControlCharacters(info.displayName), maxModelNameLength),
    description: info.description
      ? cutString(withoutControlCharacters(info.description), maxModelDescriptionLength)
      : null,
    default: isDefault,
    ...(info.supportsFastMode && { fast: true }),
    thinkingLevels: thinkingLevels(info.supportedEffortLevels ?? []),
    defaultThinkingLevel: null,
  };
}

function thinkingLevels(levels: readonly string[]): { id: string; name: string }[] {
  const ids = new Set<string>();
  for (const id of levels) {
    if (ids.size >= maxThinkingLevels) break;
    if (thinkingLevelIdSchema.safeParse(id).success) ids.add(id);
  }
  return [...ids].map((id) => ({
    id,
    name: thinkingLevelNames[id] ?? cutString(id, maxThinkingLevelNameLength),
  }));
}

export interface ListingOptions {
  program: { command: string; args: readonly string[] };
  env: AgentEnvironment;
  signal: AbortSignal;
  processes: AgentProcessRecorder;
  parent?: string;
  clock?: SessionClock;
}

/**
 * Read from Claude Code's answer to the Agent SDK's first request, without sending a message or
 * keeping a session. However it ends, the process group ends and the folder it ran in is removed
 * before it settles.
 */
export async function listClaudeCodeModels(options: ListingOptions): Promise<ReportedModel[]> {
  return isolatedQuery(options, "models", async (listing) =>
    claudeCodeModels(await listing.supportedModels()),
  );
}

export async function isolatedQuery<T>(
  options: ListingOptions,
  kind: "models" | "limits",
  read: (listing: Query) => Promise<T>,
): Promise<T> {
  const { program, env, signal } = options;
  signal.throwIfAborted();
  const folder = await mkdtemp(join(options.parent ?? tmpdir(), "whaleshark-models-"));
  const input = new UserMessages();
  const child = isolatedClaudeProcess(program, {
    env,
    folder,
    processes: options.processes,
    clock: options.clock,
  });
  let stop: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  aborted.catch(() => {});
  let listing: Query | undefined;
  try {
    signal.throwIfAborted();
    listing = query({
      prompt: input,
      options: {
        cwd: folder,
        pathToClaudeCodeExecutable: program.command,
        env,
        settingSources: kind === "models" ? ["user"] : [],
        ...(kind === "limits" && {
          strictMcpConfig: true,
          mcpServers: {},
          tools: [],
          hooks: {},
          settings: { disableAllHooks: true },
        }),
        persistSession: false,
        spawnClaudeCodeProcess: child.spawn,
      },
    });
    return await Promise.race([read(listing), aborted]);
  } finally {
    if (stop !== undefined) signal.removeEventListener("abort", stop);
    input.end();
    listing?.close();
    await child.close();
    await rm(folder, { recursive: true, force: true });
  }
}
