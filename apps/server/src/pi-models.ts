import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  maxAgentTextLength,
  maxModelNameLength,
  maxThinkingLevels,
  modelIdSchema,
  thinkingLevelIdSchema,
  type AgentModel,
} from "@whaleshark/protocol";
import type { CheckOptions, ModelSwitch } from "./adapter.ts";
import { killProcessGroup, startAgentProcess, type AgentProcess } from "./agent-process.ts";
import { cutString } from "./item-size.ts";
import type { PiProgram } from "./pi-program.ts";
import { dialog, fields, PiLines, PiRpc, type Fields } from "./pi-rpc.ts";
import { piError } from "./pi-turn.ts";
import { providerName } from "./provider-names.ts";
import type { SessionClock } from "./timeline.ts";

export function modelParts(id: string) {
  const slash = id.indexOf("/");
  if (
    slash < 1 ||
    slash === id.length - 1 ||
    id.startsWith("-") ||
    !modelIdSchema.safeParse(id).success
  )
    throw new Error("Invalid Pi model.");
  return { provider: id.slice(0, slash), modelId: id.slice(slash + 1) };
}

function identity(value: unknown) {
  if (
    !fields(value) ||
    typeof value.provider !== "string" ||
    !value.provider ||
    value.provider.includes("/") ||
    value.provider.startsWith("-") ||
    typeof value.id !== "string" ||
    !value.id
  )
    return;
  const id = modelIdSchema.safeParse(`${value.provider}/${value.id}`).data;
  if (!id) return;
  const name =
    typeof value.name === "string" && value.name
      ? cutString(value.name, maxModelNameLength).replace(/\p{Cc}/gu, " ")
      : id;
  return { id, name, images: Array.isArray(value.input) && value.input.includes("image") };
}

export function selection(data: unknown, drop?: (reason: string) => void) {
  if (!fields(data)) return;
  const model = identity(data.model);
  if (data.model != null && !model) drop?.("an invalid Pi usage model");
  const level = thinkingLevelIdSchema.safeParse(data.thinkingLevel).data;
  if (model && level) return { ...model, level };
}
export type Selection = NonNullable<ReturnType<typeof selection>>;

function thinkingLevels(values: unknown[]) {
  const levels = new Set<string>();
  for (const value of values) {
    const level = thinkingLevelIdSchema.safeParse(value).data;
    if (level && !level.startsWith("-")) levels.add(level);
    if (levels.size === maxThinkingLevels) break;
  }
  return [...levels].map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }));
}

function definedLevels(row: Fields) {
  const map = fields(row.thinkingLevelMap) ? row.thinkingLevelMap : {};
  const defined = ["off", "minimal", "low", "medium", "high"].filter(
    (level) => map[level] !== null,
  );
  for (const extra of ["xhigh", "max"]) if (typeof map[extra] === "string") defined.push(extra);
  return thinkingLevels(defined);
}

export function piModels(rows: unknown[], state: Fields, offered: unknown[]): AgentModel[] {
  const start = identity(state.model);
  const models: AgentModel[] = [];
  const startingLevels = thinkingLevels(offered);
  for (const row of rows) {
    const model = identity(row);
    if (!model || !fields(row) || typeof row.reasoning !== "boolean") continue;
    const { id, name } = model;
    const initial = id === start?.id;
    const levels = !row.reasoning
      ? [{ id: "off", name: "Off" }]
      : initial
        ? startingLevels
        : definedLevels(row);
    models.push({
      id,
      name,
      description: `Provider: ${id.slice(0, id.indexOf("/"))}`,
      provider: providerName(id.slice(0, id.indexOf("/"))),
      default: initial,
      thinkingLevels: levels,
      defaultThinkingLevel: !row.reasoning
        ? "off"
        : initial &&
            typeof state.thinkingLevel === "string" &&
            levels.some((level) => level.id === state.thinkingLevel)
          ? state.thinkingLevel
          : null,
    });
  }
  return models;
}

const listings = new Map<string, number | undefined>();

function stopListings() {
  for (const pid of listings.values()) if (pid !== undefined) killProcessGroup(pid);
  for (const folder of listings.keys()) {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      continue;
    }
  }
}

async function probe<T>(
  program: PiProgram,
  { env, signal }: CheckOptions,
  clock: SessionClock,
  model: string | null,
  inspect: (rpc: PiRpc, state: Fields) => Promise<T>,
) {
  signal.throwIfAborted();
  const folder = mkdtempSync(join(tmpdir(), "whaleshark-pi-"));
  let agent: AgentProcess | undefined;
  let rpc: PiRpc | undefined;
  const abort = () => rpc?.close();
  if (!listings.size) process.once("exit", stopListings);
  listings.set(folder, undefined);
  const lines = new PiLines((line) => {
    try {
      const record: unknown = JSON.parse(line);
      if (!fields(record)) return;
      if (record.type === "response") rpc?.receive(record);
      if (dialog(record)) {
        if (typeof record.id !== "string" || !record.id || record.id.length > 1024) return abort();
        rpc?.cancel(record.id);
      }
    } catch {
      abort();
    }
  }, abort);
  try {
    signal.throwIfAborted();
    if (model !== null) modelParts(model);
    agent = await startAgentProcess({
      command: program.command,
      args: [
        ...program.args,
        "--mode",
        "rpc",
        "--no-session",
        "--no-approve",
        "--no-mcp",
        "--no-context-files",
        ...(model === null ? [] : ["--model", model]),
      ],
      folder,
      env,
      sessionId: "the Pi model listing",
      clock,
      processes: {
        add: (pid) => listings.set(folder, pid),
        remove: () => listings.set(folder, undefined),
      },
      log: () => {},
      rawLog: () => {},
      onOutput: (text) => lines.push(text),
      onExit: abort,
    });
    rpc = new PiRpc(agent.stdin, clock, abort);
    signal.addEventListener("abort", abort, { once: true });
    signal.throwIfAborted();
    const result = await rpc.request("get_state");
    if (!result.success || !fields(result.data)) throw new Error("Pi could not report its model.");
    return await inspect(rpc, result.data);
  } finally {
    signal.removeEventListener("abort", abort);
    rpc?.close();
    await agent?.close();
    try {
      await rm(folder, { recursive: true, force: true });
    } finally {
      listings.delete(folder);
      if (!listings.size) process.off("exit", stopListings);
    }
  }
}

export function titleModel(state: Fields, rows: unknown[]) {
  const start = identity(state.model);
  if (!start) return;
  const { provider } = modelParts(start.id);
  let best: { id: string; output: number; input: number } | undefined;
  for (const row of rows) {
    if (!fields(row) || row.provider !== provider || !fields(row.cost)) continue;
    if (row.input !== undefined && (!Array.isArray(row.input) || !row.input.includes("text")))
      continue;
    const model = identity(row);
    if (!model) continue;
    const { output, input } = row.cost;
    if (
      typeof output !== "number" ||
      typeof input !== "number" ||
      !Number.isFinite(output) ||
      !Number.isFinite(input) ||
      output < 0 ||
      input < 0
    )
      continue;
    if (!best || output < best.output || (output === best.output && input < best.input))
      best = { id: model.id, output, input };
  }
  return best?.id;
}

export async function available(rpc: PiRpc) {
  const { data, success } = await rpc.request("get_available_models");
  if (!success || !fields(data) || !Array.isArray(data.models))
    throw new Error("Pi could not list its models.");
  return data.models as unknown[];
}

export function piImageModels(program: PiProgram, options: CheckOptions, clock: SessionClock) {
  return probe(program, options, clock, null, async (rpc) => {
    const ids = new Set<string>();
    for (const row of await available(rpc)) {
      const model = identity(row);
      if (model?.images) ids.add(model.id);
    }
    return ids;
  });
}

/** The level Pi starts with when the person has set none. */
const unsetLevel = "medium";

/**
 * Asks Pi for the level it gives each model: the person's own for the model or for all, lowered or
 * raised to one the model offers. A switch falls back to the level before it, so each one starts
 * from the level a new session would.
 */
async function readStartingLevels(rpc: PiRpc, models: readonly AgentModel[]) {
  const starting = new Map<string, string>();
  const base = models.find((model) => model.thinkingLevels.some(({ id }) => id === unsetLevel));
  if (!base) return starting;
  for (const { id, thinkingLevels, defaultThinkingLevel } of models) {
    if (defaultThinkingLevel !== null || thinkingLevels.length < 2) continue;
    const ready =
      (await rpc.request("set_model", modelParts(base.id))).success &&
      (await rpc.request("set_thinking_level", { level: unsetLevel })).success &&
      (await rpc.request("set_model", modelParts(id))).success;
    if (!ready) continue;
    const state = selection((await rpc.request("get_state")).data);
    if (state?.id === id) starting.set(id, state.level);
  }
  return starting;
}

export function listPiModels(program: PiProgram, options: CheckOptions, clock: SessionClock) {
  return probe(program, options, clock, null, async (rpc, state) => {
    const rows = await available(rpc);
    let offered: unknown[] = [];
    if (identity(state.model)) {
      const levels = await rpc.request("get_available_thinking_levels");
      if (!levels.success || !fields(levels.data) || !Array.isArray(levels.data.levels))
        throw new Error("Pi could not list its thinking levels.");
      offered = levels.data.levels;
    }
    const models = piModels(rows, state, offered);
    const starting = await readStartingLevels(rpc, models);
    return models.map((model) => {
      const level = starting.get(model.id);
      return model.thinkingLevels.some(({ id }) => id === level)
        ? { ...model, defaultThinkingLevel: level! }
        : model;
    });
  });
}

class PiModelRefusal extends Error {}

export function piDefaults(
  program: PiProgram,
  options: CheckOptions,
  clock: SessionClock,
  model: string | null,
) {
  return probe(program, options, clock, model, async (_, state) => {
    const defaults = selection(state);
    if (!defaults || (model !== null && model !== defaults.id))
      throw new PiModelRefusal("Pi could not select the requested model.");
    return defaults;
  });
}

const mismatch = "Pi could not use the requested model and thinking level.";
type Pair = Pick<Selection, "id" | "level">;
interface Change {
  previous?: Selection;
  changed: boolean;
}

export class PiSelection {
  current?: Selection;
  #change?: Change;
  #rpc: PiRpc;
  #failed: (error: string) => void;
  constructor(rpc: PiRpc, failed: (error: string) => void) {
    this.#rpc = rpc;
    this.#failed = failed;
  }

  get switching() {
    return this.#change !== undefined;
  }

  async #apply(pair: Pair, change: Change) {
    const model = await this.#rpc.request("set_model", modelParts(pair.id), (record) => {
      if (!record.success || change !== this.#change) return;
      change.changed = true;
      const actual = identity(record.data);
      this.current = actual && { ...actual, level: pair.level };
    });
    if (!model.success) return piError(model.error, mismatch);
    if (change !== this.#change || this.current?.id !== pair.id) return mismatch;
    const thinking = await this.#rpc.request("set_thinking_level", { level: pair.level });
    if (!thinking.success) return piError(thinking.error, mismatch);
    if (change !== this.#change) return mismatch;
    let confirmed = false;
    await this.#rpc.request("get_state", {}, (record) => {
      if (!record.success || change !== this.#change) return;
      const selected = selection(record.data);
      this.current = selected;
      confirmed = selected?.id === pair.id && selected.level === pair.level;
    });
    if (!confirmed) return mismatch;
  }

  async switch(target: Pair | Promise<Selection>): Promise<ModelSwitch> {
    const previous = this.#change ? this.#change.previous : this.current && { ...this.current };
    const change = { previous, changed: !!this.#change };
    this.#change = change;
    try {
      let pair: Pair;
      try {
        pair = target instanceof Promise ? await target : target;
      } catch (error) {
        if (change === this.#change && change.changed) this.#failed(mismatch);
        return error instanceof PiModelRefusal
          ? { outcome: "refused", text: error.message }
          : { outcome: "failed", text: "Pi could not read its default model and thinking level." };
      }
      if (change !== this.#change) return { outcome: "refused", text: mismatch };
      const refusal = await this.#apply(pair, change);
      if (change !== this.#change) return { outcome: "refused", text: mismatch };
      if (!refusal) return { outcome: "switched" };
      if (change.changed) {
        const failed = !previous || (await this.#apply(previous, change));
        if (failed && change === this.#change)
          this.#failed("Pi could not restore the previous model and thinking level.");
      }
      return { outcome: "refused", text: cutString(refusal, maxAgentTextLength) };
    } catch {
      return { outcome: "failed", text: "Pi stopped answering during the model switch." };
    } finally {
      if (this.#change === change) this.#change = undefined;
    }
  }
}
