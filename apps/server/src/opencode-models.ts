import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  maxModelDescriptionLength,
  maxModelNameLength,
  maxModels,
  maxThinkingLevelNameLength,
  maxThinkingLevels,
  modelIdSchema,
  thinkingLevelIdSchema,
  type AgentModel,
} from "@whaleshark/protocol";
import type { CheckOptions } from "./adapter.ts";
import { killProcessGroup } from "./agent-process.ts";
import type { TextCleaner } from "./clean-text.ts";
import { fields, OpenCodeError, readEvents, type OpenCodeHttp } from "./opencode-http.ts";
import { startOpenCode, type OpenCodeProgram, type PrivateServer } from "./opencode-process.ts";
import { providerName } from "./provider-names.ts";
import type { SessionClock } from "./timeline.ts";

const levels = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** The variant OpenCode runs when none is set. A model can define it, and few do. */
const unsetVariant = "default";
export const modelRefusal = "OpenCode could not use the requested model and thinking level.";
export class ModelRefused extends OpenCodeError {
  constructor() {
    super(modelRefusal);
  }
}

export function openCodeModelId(value: unknown) {
  if (
    !fields(value) ||
    typeof value.providerID !== "string" ||
    !value.providerID ||
    value.providerID.includes("/") ||
    typeof value.id !== "string" ||
    !value.id
  )
    return;
  return modelIdSchema.safeParse(value.providerID + "/" + value.id).data;
}

function variants(rows: unknown[], clean: TextCleaner) {
  const distinct = new Map<string, string>();
  for (const value of rows) {
    if (!fields(value)) continue;
    const id = thinkingLevelIdSchema.safeParse(value.id).data;
    if (!id || distinct.has(id)) continue;
    distinct.set(
      id,
      typeof value.name === "string" && value.name
        ? clean.line(value.name, maxThinkingLevelNameLength)
        : id[0]!.toUpperCase() + id.slice(1),
    );
    if (distinct.size === maxThinkingLevels) break;
  }
  const order = (id: string) => (levels.includes(id) ? levels.indexOf(id) : levels.length);
  return [...distinct]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => order(a.id) - order(b.id));
}

export function openCodeModels(
  rows: unknown[],
  initial: unknown,
  config: unknown,
  clean: TextCleaner,
) {
  const primary = openCodeModelId(initial);
  let preferred: unknown = fields(initial) ? initial.variant : undefined;
  if (Array.isArray(config))
    for (const entry of config as unknown[]) {
      if (!fields(entry) || !fields(entry.info) || !fields(entry.info.model)) continue;
      const { model, providerID, variant } = entry.info.model;
      if (openCodeModelId({ id: model, providerID }) === primary) preferred = variant;
    }
  const result: { model: AgentModel; images: boolean }[] = [];
  for (const row of rows) {
    const id = openCodeModelId(row);
    if (
      !id ||
      !fields(row) ||
      row.enabled === false ||
      (row.type !== undefined && row.type !== "chat") ||
      typeof row.name !== "string" ||
      !row.name ||
      !Array.isArray(row.variants)
    )
      continue;
    const thinkingLevels = variants(row.variants, clean);
    const level = (primary === id ? preferred : undefined) ?? unsetVariant;
    result.push({
      model: {
        id,
        name: clean.line(row.name, maxModelNameLength),
        description:
          typeof row.description === "string" && row.description
            ? clean.line(row.description, maxModelDescriptionLength)
            : null,
        default: primary === id,
        thinkingLevels,
        defaultThinkingLevel:
          typeof level === "string" && thinkingLevels.some((v) => v.id === level) ? level : null,
      },
      images:
        fields(row.capabilities) &&
        Array.isArray(row.capabilities.input) &&
        row.capabilities.input.includes("image"),
    });
  }
  return result;
}

/**
 * Each model with its provider's name, in the order OpenCode lists its providers, as its order of
 * models differs between runs. A provider missing from the reply comes last, by name.
 */
export function nameProviders(
  models: readonly AgentModel[],
  reply: unknown,
  clean: TextCleaner,
): AgentModel[] {
  const names = new Map<string, string>();
  if (fields(reply) && Array.isArray(reply.data))
    for (const row of reply.data as unknown[])
      if (fields(row) && typeof row.id === "string")
        names.set(
          row.id,
          typeof row.name === "string" && row.name
            ? clean.line(row.name, maxModelNameLength)
            : providerName(row.id),
        );
  const order = [...names.keys()];
  const place = (id: string) => (names.has(id) ? order.indexOf(id) : order.length);
  return models
    .slice(0, maxModels)
    .map((model) => {
      const id = model.id.slice(0, model.id.indexOf("/"));
      return { place: place(id), model: { ...model, provider: names.get(id) ?? providerName(id) } };
    })
    .sort(
      (a, b) =>
        a.place - b.place ||
        (a.place === order.length ? a.model.provider.localeCompare(b.model.provider) : 0),
    )
    .map(({ model }) => model);
}

export class OpenCodeModels {
  #http: OpenCodeHttp;
  #clock: SessionClock;
  #clean: TextCleaner;
  #resolve!: () => void;
  #ready = new Promise<void>((resolve) => {
    this.#resolve = resolve;
  });
  constructor(http: OpenCodeHttp, clock: SessionClock, clean: TextCleaner) {
    this.#clean = clean;
    this.#http = http;
    this.#clock = clock;
  }
  updated() {
    this.#resolve();
  }

  async list() {
    const http = this.#http;
    let reply = await http.get("/model");
    if (fields(reply) && Array.isArray(reply.data) && !reply.data.length) {
      // OpenCode can return an empty snapshot until its providers have loaded.
      const timer = this.#clock.setTimeout(() => this.updated(), 5000);
      await this.#ready;
      this.#clock.clearTimeout(timer);
      reply = await http.get("/model");
    }
    const initial = await http.get("/model/default");
    if (
      !fields(reply) ||
      !Array.isArray(reply.data) ||
      !fields(initial) ||
      !(initial.data === null || fields(initial.data))
    )
      throw new OpenCodeError("OpenCode could not list its models.");
    return openCodeModels(reply.data, initial.data, await http.get("/config"), this.#clean);
  }

  async apply(
    session: string,
    model: string | null,
    level: string | null,
    needsImages: () => boolean,
    current: () => boolean,
  ) {
    const choice = (await this.list()).find((row) =>
      model === null ? row.model.default : row.model.id === model,
    );
    if (
      !choice ||
      (needsImages() && !choice.images) ||
      (level !== null && !choice.model.thinkingLevels.some((v) => v.id === level)) ||
      !current()
    )
      throw new ModelRefused();
    const slash = choice.model.id.indexOf("/");
    const providerID = choice.model.id.slice(0, slash);
    const id = choice.model.id.slice(slash + 1);
    const variant = level ?? choice.model.defaultThinkingLevel ?? unsetVariant;
    const path = "/session/" + session;
    try {
      await this.#http.empty(path + "/model", { model: { providerID, id, variant } });
    } catch (error) {
      if (error instanceof OpenCodeError && [400, 403, 404, 409, 422].includes(error.status))
        throw new ModelRefused();
      throw error;
    }
    const reply = await this.#http.get(path);
    const data = fields(reply) && fields(reply.data) ? reply.data : undefined;
    if (
      data?.id !== session ||
      !fields(data.model) ||
      data.model.id !== id ||
      data.model.providerID !== providerID ||
      (data.model.variant ?? unsetVariant) !== variant ||
      !current()
    )
      throw new OpenCodeError("OpenCode did not confirm the model and thinking level.");
    return choice.images;
  }
}

export async function listOpenCodeModels(
  program: OpenCodeProgram,
  { env, signal, clean }: CheckOptions,
  clock: SessionClock,
) {
  signal.throwIfAborted();
  const folder = mkdtempSync(join(tmpdir(), "whaleshark-opencode-"));
  let pid: number | undefined;
  let server: PrivateServer | undefined;
  const cleanup = () => {
    if (pid !== undefined) killProcessGroup(pid);
    rmSync(folder, { recursive: true, force: true });
  };
  process.once("exit", cleanup);
  const abort = () => server?.http.close();
  try {
    const policies = [{ action: "mcp.use", resource: "*", effect: "deny" }];
    server = await startOpenCode(
      program,
      {
        folder,
        clean,
        sessionId: "the OpenCode model listing",
        env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [], policies }) },
        processes: {
          add: (value) => {
            pid = value;
          },
          remove: () => {
            pid = undefined;
          },
        },
        log: () => {},
        drop: () => {},
        rawLog: () => {},
        report: () => {},
      },
      clock,
      abort,
      signal,
    );
    signal.addEventListener("abort", abort, { once: true });
    signal.throwIfAborted();
    const { http, events } = server;
    const models = new OpenCodeModels(http, clock, clean);
    void readEvents(
      events,
      (line) => {
        const event = http.parse(line);
        if (fields(event) && event.type === "model.updated") models.updated();
      },
      () => {},
    )
      .catch(() => {})
      .finally(() => models.updated());
    const listed = (await models.list()).map((row) => row.model);
    return nameProviders(listed, await http.get("/provider").catch(() => undefined), clean);
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
    await server?.process.close();
    process.off("exit", cleanup);
    cleanup();
  }
}
