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
import { z } from "zod";
import type { ReportedModel } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { TextCleaner } from "./clean-text.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { UserMessages } from "./claude-code-input.ts";
import { isolatedClaudeProcess } from "./claude-code-process.ts";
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

export interface InEffect {
  /** The model that runs when none is chosen, which can be one the person saved. */
  model?: string;
  /** By the model's value, the level that runs when none is chosen. */
  levels: ReadonlyMap<string, string>;
}

export function claudeCodeModels(
  list: readonly ModelInfo[],
  clean: TextCleaner,
  inEffect?: InEffect,
): ReportedModel[] {
  const pointer = list.find((info) => info.value === defaultModelValue);
  const models = list.filter((info) => info !== pointer).slice(0, maxModels);
  const preferred = resolvedTo(inEffect?.model ?? pointer?.resolvedModel, models);
  return models.map((info) =>
    claudeCodeModel(info, info === preferred, clean, inEffect?.levels.get(info.value)),
  );
}

const contextSuffix = /\[[^[\]]*\]$/;

function resolvedTo(
  target: string | undefined,
  models: readonly ModelInfo[],
): ModelInfo | undefined {
  if (!target) return;
  const exact = models.find((info) => info.resolvedModel === target || info.value === target);
  if (exact) return exact;
  const plain = (id: string | undefined) => id?.replace(contextSuffix, "");
  const alike = models.filter((info) =>
    [info.resolvedModel, info.value].some((id) => plain(id) === plain(target)),
  );
  return alike.length === 1 ? alike[0] : undefined;
}

export function claudeCodeModel(
  info: ModelInfo,
  isDefault: boolean,
  clean: TextCleaner,
  level?: string,
): ReportedModel {
  const levels = thinkingLevels(info.supportedEffortLevels ?? [], clean);
  return {
    id: info.value,
    resolvedModel: info.resolvedModel,
    name: clean.line(info.displayName, maxModelNameLength),
    description: info.description ? clean.line(info.description, maxModelDescriptionLength) : null,
    default: isDefault,
    ...(info.supportsFastMode && { fast: true }),
    thinkingLevels: levels,
    defaultThinkingLevel: levels.find(({ id }) => id === level)?.id ?? null,
  };
}

function thinkingLevels(
  levels: readonly string[],
  clean: TextCleaner,
): { id: string; name: string }[] {
  const ids = new Set<string>();
  for (const id of levels) {
    if (ids.size >= maxThinkingLevels) break;
    if (thinkingLevelIdSchema.safeParse(id).success) ids.add(id);
  }
  return [...ids].map((id) => ({
    id,
    name: thinkingLevelNames[id] ?? clean.cut(id, maxThinkingLevelNameLength),
  }));
}

const modelVariable = "ANTHROPIC_MODEL";

const settingsSchema = z.object({
  applied: z.object({ model: z.string(), effort: z.string().nullish().catch(null) }),
  effective: z
    .object({
      model: z.string().optional().catch(undefined),
      effortLevel: z.string().optional().catch(undefined),
      env: z.object({ [modelVariable]: z.string().optional() }).catch({}),
      modelSettings: z
        .record(z.string(), z.object({ effortLevel: z.string().optional() }).catch({}))
        .catch({}),
    })
    .catch({ env: {}, modelSettings: {} }),
});

/**
 * What Claude Code would use for the next message. The installed Agent SDK has this request and
 * leaves it out of its types. Undefined when Claude Code does not answer it in a known shape.
 */
async function readSettings(session: Query) {
  const { getSettings } = session as Query & { getSettings?: () => Promise<unknown> };
  if (!getSettings) return;
  try {
    return settingsSchema.safeParse(await getSettings.call(session)).data;
  } catch {
    return;
  }
}

/**
 * The model a session opened without one runs, when the person saved one. Claude Code ignores it
 * when a running session goes back to no model.
 */
export async function savedModel(
  session: Query,
  env: AgentEnvironment,
): Promise<string | undefined> {
  const effective = (await readSettings(session))?.effective;
  return effective?.env[modelVariable] || env[modelVariable] || effective?.model;
}

/** The level the person saved in Claude Code for the session's current model. */
export async function savedEffort(session: Query): Promise<string | undefined> {
  const settings = await readSettings(session);
  if (!settings) return;
  const { modelSettings, effortLevel } = settings.effective;
  const own = modelSettings[settings.applied.model.replace(contextSuffix, "")]?.effortLevel;
  return own ?? effortLevel;
}

/**
 * Asks what runs for each model. `setModel` would send a request to Anthropic to check the id, and
 * the flag settings do not.
 */
async function readInEffect(
  listing: Query,
  list: readonly ModelInfo[],
): Promise<InEffect | undefined> {
  const start = await readSettings(listing);
  if (!start) return;
  const levels = new Map<string, string>();
  for (const { value, supportedEffortLevels } of list.slice(0, maxModels + 1)) {
    if (value === defaultModelValue || !supportedEffortLevels?.length) continue;
    try {
      await listing.applyFlagSettings({ model: value });
    } catch {
      continue;
    }
    const effort = (await readSettings(listing))?.applied.effort;
    if (effort) levels.set(value, effort);
  }
  return { model: start.applied.model, levels };
}

export interface ListingOptions {
  clean: TextCleaner;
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
  return isolatedQuery(options, "models", async (listing) => {
    const list = await listing.supportedModels();
    return claudeCodeModels(list, options.clean, await readInEffect(listing, list));
  });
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
          settingsDelivery: "argv",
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
