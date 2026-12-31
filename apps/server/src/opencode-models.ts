import type { ProgramTree } from "./program-tree.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  maxModelDescriptionLength,
  maxModelNameLength,
  maxModels,
  maxThinkingLevelNameLength,
  maxThinkingLevels,
  maxSetupProviderName,
  maxSetupProviders,
  modelIdSchema,
  setupProviderId,
  thinkingLevelIdSchema,
  type AgentModel,
  type SetupProviderList,
} from "@whaleshark/protocol";
import type { CheckOptions } from "./adapter.ts";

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
  constructor(text = modelRefusal) {
    super(text);
  }
}
/** This OpenCode does not list the model. */
export class ModelUnlisted extends ModelRefused {}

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

/** How long OpenCode may load before its list counts as complete without its word for it. */
export const loadingMs = 20_000;
/** How long an account's models may follow the event that ends OpenCode's loading. */
export const lateModelsMs = 1000;

export class OpenCodeModels {
  #http: OpenCodeHttp;
  #clock: SessionClock;
  #clean: TextCleaner;
  #complete?: number;
  #loaded = false;
  #waiting = new Set<() => void>();
  constructor(http: OpenCodeHttp, clock: SessionClock, clean: TextCleaner) {
    this.#clean = clean;
    this.#http = http;
    this.#clock = clock;
  }

  /** Ends every wait, so that each one reads the list or its own reason to stop again. */
  updated() {
    for (const wake of this.#waiting) wake();
  }

  /**
   * Takes an event of OpenCode's folder. OpenCode loads the folder at its first use, lists the
   * models of one provider after the other, and sends `plugin.updated` once at the end.
   */
  event(type: unknown) {
    if (type === "location.shutdown") {
      this.#loaded = false;
      this.#complete = undefined;
    } else if (type === "plugin.updated" && !this.#loaded) {
      this.#loaded = true;
      this.#complete = this.#clock.now() + lateModelsMs;
    } else if (type !== "model.updated") return;
    this.updated();
  }

  #left() {
    this.#complete ??= this.#clock.now() + loadingMs;
    return Math.max(this.#complete - this.#clock.now(), 0);
  }

  #change(ms: number) {
    let wake!: () => void;
    const changed = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const timer = this.#clock.setTimeout(wake, ms);
    this.#waiting.add(wake);
    const cancel = () => {
      this.#clock.clearTimeout(timer);
      this.#waiting.delete(wake);
      wake();
    };
    return { changed: changed.finally(cancel), cancel };
  }

  async #read() {
    const reply = await this.#http.get("/model");
    const initial = await this.#http.get("/model/default");
    if (
      !fields(reply) ||
      !Array.isArray(reply.data) ||
      !fields(initial) ||
      !(initial.data === null || fields(initial.data))
    )
      throw new OpenCodeError("OpenCode could not list its models.");
    return openCodeModels(reply.data, initial.data, await this.#http.get("/config"), this.#clean);
  }

  async #settled(current: () => boolean) {
    // OpenCode starts to load only when something asks for the folder.
    if (this.#left()) await this.#http.get("/model");
    for (let left = this.#left(); left && current(); left = this.#left())
      await this.#change(left).changed;
  }

  /** The whole list. It fails when OpenCode did not finish loading in time. */
  async list(current: () => boolean) {
    await this.#settled(current);
    const rows = await this.#read();
    if (!this.#loaded) throw new OpenCodeError("OpenCode did not finish loading its models.");
    return rows;
  }

  /** The model, or OpenCode's default for null. It is missing only from a complete list. */
  async find(model: string | null, current: () => boolean) {
    if (model === null) {
      await this.#settled(current);
      return (await this.#read()).find((row) => row.model.default);
    }
    for (;;) {
      const left = this.#left();
      const change = this.#change(left);
      try {
        const found = (await this.#read()).find((row) => row.model.id === model);
        if (found || !left || !current()) return found;
        await change.changed;
      } finally {
        change.cancel();
      }
    }
  }

  async resolve(
    model: string | null,
    level: string | null,
    needsImages: () => boolean,
    current: () => boolean,
    inherited = false,
  ) {
    const choice = await this.find(model, current);
    if (!choice && current() && model === null)
      throw new ModelRefused("OpenCode has no default model. Choose a model, then try again.");
    if (!choice && current())
      throw new ModelUnlisted(
        `OpenCode does not offer the model ${this.#clean.line(model!, maxModelNameLength)} now. Choose another model, then try again.`,
      );
    if (!choice || (needsImages() && !choice.images) || !current()) throw new ModelRefused();
    const missingLevel = level !== null && !choice.model.thinkingLevels.some((v) => v.id === level);
    if (missingLevel && !inherited) throw new ModelRefused();
    const slash = choice.model.id.indexOf("/");
    const providerID = choice.model.id.slice(0, slash);
    const id = choice.model.id.slice(slash + 1);
    const variant =
      (missingLevel ? null : level) ?? choice.model.defaultThinkingLevel ?? unsetVariant;
    return { model: { providerID, id, variant }, images: choice.images, missingLevel };
  }

  async apply(
    session: string,
    model: string | null,
    level: string | null,
    needsImages: () => boolean,
    current: () => boolean,
  ) {
    const choice = await this.resolve(model, level, needsImages, current);
    const { providerID, id, variant } = choice.model;
    const path = "/session/" + session;
    try {
      await this.#http.empty(path + "/model", { model: choice.model });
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

/** Every model of a server that was just started, with the events it sends from its start. */
export async function readOpenCodeModels(
  http: OpenCodeHttp,
  events: PrivateServer["events"],
  clock: SessionClock,
  clean: TextCleaner,
) {
  const models = new OpenCodeModels(http, clock, clean);
  let ended = false;
  void readEvents(
    events,
    (line) => {
      const event = http.parse(line);
      if (fields(event)) models.event(event.type);
    },
    () => {},
  )
    .catch(() => {})
    .finally(() => {
      ended = true;
      models.updated();
    });
  return models.list(() => !ended);
}

/** Runs a private server that serves no session and no MCP server, only for what `read` asks. */
export async function withListingServer<T>(
  program: OpenCodeProgram,
  { env, signal, clean }: CheckOptions,
  clock: SessionClock,
  read: (server: PrivateServer) => Promise<T>,
) {
  signal.throwIfAborted();
  const folder = mkdtempSync(join(tmpdir(), "whaleshark-opencode-"));
  let tree: ProgramTree | undefined;
  let server: PrivateServer | undefined;
  const cleanup = () => {
    tree?.force();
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
        sessionId: "the OpenCode listing",
        env: { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [], policies }) },
        processes: {
          needsTree: true,
          add: (_pid, _mark, started) => {
            tree = started;
          },
          remove: () => {
            tree = undefined;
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
    return await read(server);
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
    await server?.process.close();
    process.off("exit", cleanup);
    cleanup();
  }
}

export function listOpenCodeModels(
  program: OpenCodeProgram,
  options: CheckOptions,
  clock: SessionClock,
) {
  const { clean } = options;
  return withListingServer(program, options, clock, async ({ http, events }) => {
    const listed = (await readOpenCodeModels(http, events, clock, clean)).map((row) => row.model);
    return nameProviders(listed, await http.get("/provider").catch(() => undefined), clean);
  });
}

/** The providers a person can sign in to. One that only reads a variable has nothing to enter. */
function openCodeProviders(reply: unknown, clean: TextCleaner): SetupProviderList {
  if (!fields(reply) || !Array.isArray(reply.data))
    throw new OpenCodeError("OpenCode could not list its providers.");
  const providers = new Map<string, SetupProviderList[number]>();
  for (const row of reply.data as unknown[]) {
    if (!fields(row) || !Array.isArray(row.methods)) continue;
    const id = setupProviderId.safeParse(row.id).data;
    const types = (row.methods as unknown[]).map((method) => fields(method) && method.type);
    const account = types.includes("oauth") || types.includes("external");
    const apiKey = types.includes("key");
    if (!id || providers.has(id) || !(account || apiKey)) continue;
    const name =
      typeof row.name === "string" ? clean.line(row.name, maxSetupProviderName).trim() : "";
    providers.set(id, { id, ...(name && { name }), account, apiKey, removable: false });
  }
  return [...providers.values()].slice(0, maxSetupProviders);
}

export function listOpenCodeProviders(
  program: OpenCodeProgram,
  options: CheckOptions,
  clock: SessionClock,
) {
  return withListingServer(program, options, clock, async ({ http, events }) => {
    await readOpenCodeModels(http, events, clock, options.clean);
    return openCodeProviders(await http.get("/integration"), options.clean);
  });
}
