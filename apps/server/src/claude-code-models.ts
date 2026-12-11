import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, type ModelInfo } from "@anthropic-ai/claude-agent-sdk";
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

/** The first models of Claude Code's list, as many as the protocol allows. */
export function claudeCodeModels(list: readonly ModelInfo[]): ReportedModel[] {
  return list.slice(0, maxModels).map(claudeCodeModel);
}

export function claudeCodeModel(info: ModelInfo): ReportedModel {
  return {
    id: info.value,
    name: cutString(info.displayName, maxModelNameLength),
    description: info.description ? cutString(info.description, maxModelDescriptionLength) : null,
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
  /** Where the empty folder Claude Code runs in is made. */
  parent?: string;
}

/**
 * The models Claude Code offers, read from its answer to the Agent SDK's first request. It runs
 * in a new empty folder with the user's settings only and no session persistence, and sends no
 * message. Whatever happens, the process group ends and the folder is removed before it settles.
 */
export async function listClaudeCodeModels(options: ListingOptions): Promise<ReportedModel[]> {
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
  const listing = query({
    prompt: input,
    options: {
      cwd: folder,
      pathToClaudeCodeExecutable: program.command,
      env,
      settingSources: ["user"],
      persistSession: false,
      spawnClaudeCodeProcess: (spawn) => {
        let sdkProcess: SdkProcess | undefined;
        const lines = new LineSplitter(
          maxLine,
          (line) => sdkProcess?.stdout.write(`${line}\n`),
          () => {},
        );
        const started = spawnAgentProcess({
          command: program.command,
          args: [...program.args, ...spawn.args],
          env,
          folder,
          sessionId: "the model listing",
          log: () => {},
          rawLog: () => {},
          processes: options.processes,
          onOutput: (text) => lines.push(text),
          onExit: (exit) => {
            lines.end();
            sdkProcess?.end(exit);
          },
        });
        sdkProcess = new SdkProcess(started.stdin, () => started.close());
        const spawned = sdkProcess;
        started.started.catch((error: unknown) =>
          spawned.failToStart(error instanceof Error ? error : new Error(String(error))),
        );
        agent = started;
        return spawned;
      },
    },
  });
  try {
    if (signal.aborted) throw signal.reason;
    return claudeCodeModels(await Promise.race([listing.supportedModels(), aborted]));
  } finally {
    if (stop !== undefined) signal.removeEventListener("abort", stop);
    input.end();
    listing.close();
    await (agent as AgentProcess | undefined)?.close();
    await rm(folder, { recursive: true, force: true });
  }
}
