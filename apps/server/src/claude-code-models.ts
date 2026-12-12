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
import { LineSplitter, spawnAgentProcess, type AgentProcess } from "./agent-process.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { UserMessages } from "./claude-code-input.ts";
import { maxLine, SdkProcess } from "./claude-code-process.ts";
import { cutString } from "./item-size.ts";

/** The value of the row Claude Code runs when no model is chosen. */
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
  return list.slice(0, maxModels).map(claudeCodeModel);
}

export function claudeCodeModel(info: ModelInfo): ReportedModel {
  return {
    id: info.value,
    name: cutString(withoutControlCharacters(info.displayName), maxModelNameLength),
    description: info.description
      ? cutString(withoutControlCharacters(info.description), maxModelDescriptionLength)
      : null,
    default: info.value === defaultModelValue,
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
  let agent: AgentProcess | undefined;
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
        spawnClaudeCodeProcess: (spawn) => {
          let sdkProcess: SdkProcess | undefined;
          const lines = new LineSplitter(
            maxLine,
            (line) => sdkProcess?.writeLine(line),
            () => {},
          );
          const started = spawnAgentProcess({
            command: program.command,
            args: [...program.args, ...spawn.args],
            env,
            folder,
            sessionId: kind === "models" ? "the model listing" : "the plan limits reading",
            log: () => {},
            rawLog: () => {},
            processes: options.processes,
            onOutput: (text) => lines.push(text),
            onExit: (exit) => {
              lines.end();
              sdkProcess?.end(exit);
            },
          });
          sdkProcess = new SdkProcess(started);
          const spawned = sdkProcess;
          started.started.catch((error: unknown) =>
            spawned.failToStart(error instanceof Error ? error : new Error(String(error))),
          );
          agent = started;
          return spawned;
        },
      },
    });
    return await Promise.race([read(listing), aborted]);
  } finally {
    if (stop !== undefined) signal.removeEventListener("abort", stop);
    input.end();
    listing?.close();
    await (agent as AgentProcess | undefined)?.close();
    await rm(folder, { recursive: true, force: true });
  }
}
