import {
  agentModelSchema,
  describeIssue,
  errorCode,
  maxModels,
  type AddedModel,
  type AgentModel,
} from "@whaleshark/protocol";
import type { AgentAdapter, AgentCheck } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export const listModelsMs = 30_000;
export const modelsCacheMs = 10 * 60_000;
/** How many dropped models of one listing are logged one by one. */
export const loggedModelDrops = 10;

export const turnedOffText =
  "This agent is turned off on this connection. Turn it on in Settings, Agents.";

export const listingFailedText =
  "Whaleshark could not list the agent's models. Try again in a moment.";

export interface AgentModelsOptions {
  /** It never rejects. */
  check: (adapter: AgentAdapter) => Promise<AgentCheck>;
  /** It never rejects. */
  environment: () => Promise<AgentEnvironment>;
  clock: SessionClock;
  log: (line: string) => void;
  /** The models a person added to an agent by id on this connection. */
  added?: (agent: string) => readonly AddedModel[];
}

interface Held {
  result: Promise<AgentModel[]>;
  listed: number | undefined;
}

/**
 * One listing of an agent runs at a time, a listing that succeeded is kept for 10 minutes, and
 * one that failed or passed 30 seconds is not kept.
 */
export class AgentModels {
  #options: AgentModelsOptions;
  #held = new Map<string, Held>();

  constructor(options: AgentModelsOptions) {
    this.#options = options;
  }

  /**
   * The agent's models, in its order, once its check found it ready, then the models added to it
   * by id that it does not list, marked `added`. It fails with `unsupported`
   * for an agent that offers no choice of model, `agent_unavailable` for one that is not ready or
   * whose listing failed, and `timed_out` for a listing that passed 30 seconds.
   */
  async list(adapter: AgentAdapter): Promise<AgentModel[]> {
    if (!adapter.capabilities.models) {
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(adapter.id, 64)} offers no choice of model`,
      );
    }
    const check = await this.#options.check(adapter);
    if (check.state !== "ready") throw new MethodError(errorCode.agentUnavailable, check.message);
    return withAdded(await this.#listing(adapter), this.#options.added?.(adapter.id) ?? []);
  }

  /**
   * Fails with `model_unavailable` unless the model is in the agent's list and the level, when
   * given, is one of the model's. A null model passes. The agent's alias for its default is
   * checked as the default model, and passes when the list marks none.
   */
  async checkChoice(
    adapter: AgentAdapter,
    model: string | null,
    thinkingLevel: string | null,
    fast = false,
  ) {
    if (model === null) return;
    const models = await this.list(adapter);
    const alias = model === adapter.defaultModelAlias;
    const offered = models.find((listed) => (alias ? listed.default : listed.id === model));
    if (offered === undefined) {
      if (alias) return;
      throw new MethodError(
        errorCode.modelUnavailable,
        `The agent ${quote(adapter.id, 64)} does not offer the model ${quote(model)}`,
      );
    }
    if (fast && !offered.fast)
      throw new MethodError(errorCode.modelUnavailable, "Fast mode is unavailable for this model");
    if (
      thinkingLevel !== null &&
      !offered.thinkingLevels.some((level) => level.id === thinkingLevel)
    ) {
      throw new MethodError(
        errorCode.modelUnavailable,
        `The model ${quote(model)} does not offer the thinking level ${quote(thinkingLevel)}`,
      );
    }
  }

  forget(id: string) {
    this.#held.delete(id);
  }

  #listing(adapter: AgentAdapter): Promise<AgentModel[]> {
    const { clock } = this.#options;
    const held = this.#held.get(adapter.id);
    if (
      held !== undefined &&
      (held.listed === undefined || clock.now() - held.listed < modelsCacheMs)
    ) {
      return held.result;
    }
    const next: Held = { result: this.#run(adapter), listed: undefined };
    this.#held.set(adapter.id, next);
    next.result.then(
      () => {
        next.listed = clock.now();
      },
      () => {
        if (this.#held.get(adapter.id) === next) this.#held.delete(adapter.id);
      },
    );
    return next.result;
  }

  async #run(adapter: AgentAdapter): Promise<AgentModel[]> {
    const { clock, environment, log } = this.#options;
    const controller = new AbortController();
    let timer: unknown;
    const timedOut = new Promise<"timed-out">((resolve) => {
      timer = clock.setTimeout(() => resolve("timed-out"), listModelsMs);
    });
    const listing = (async () =>
      adapter.listModels({ env: await environment(), signal: controller.signal }))();
    try {
      const reported = await Promise.race([listing, timedOut]);
      if (reported === "timed-out") {
        controller.abort();
        log(
          `The listing of the models of the agent ${adapter.id} did not finish within ${listModelsMs / 1000} seconds`,
        );
        throw new MethodError(
          errorCode.timedOut,
          `The agent did not list its models within ${listModelsMs / 1000} seconds`,
        );
      }
      return this.#read(adapter.id, reported);
    } catch (error) {
      if (error instanceof MethodError) throw error;
      log(
        `The listing of the models of the agent ${adapter.id} failed: ${quote(error instanceof Error ? error.message : String(error), 200)}`,
      );
      throw new MethodError(errorCode.agentUnavailable, listingFailedText);
    } finally {
      clock.clearTimeout(timer);
    }
  }

  #read(agent: string, reported: unknown): AgentModel[] {
    if (!Array.isArray(reported)) throw new Error("the listing is not a list");
    const kept: AgentModel[] = [];
    let drops = 0;
    const drop = (reason: string) => {
      drops++;
      if (drops <= loggedModelDrops) {
        this.#options.log(`Dropped a model the agent ${agent} listed: ${reason}`);
      }
    };
    for (const candidate of reported) {
      if (kept.length === maxModels) break;
      const parsed = agentModelSchema.safeParse(candidate);
      if (!parsed.success) drop(`it fails its schema at ${describeIssue(parsed.error)}`);
      else if (kept.some((model) => model.id === parsed.data.id)) drop("its id is already listed");
      else if (parsed.data.default && kept.some((model) => model.default)) {
        drop("a default model is already listed");
      } else kept.push(parsed.data);
    }
    const rest = drops - loggedModelDrops;
    if (rest > 0) {
      this.#options.log(
        `Dropped ${rest} more ${rest === 1 ? "model" : "models"} the agent ${agent} listed, past the first ${loggedModelDrops} it logged`,
      );
    }
    return kept;
  }
}

/**
 * Appends the added models the listing lacks, up to `maxModels` in all. An added model takes the
 * provider of the listed models whose ids share its prefix before a slash, when they agree on one.
 */
export function withAdded(listed: AgentModel[], added: readonly AddedModel[]): AgentModel[] {
  const models = [...listed];
  for (const model of added) {
    if (models.length >= maxModels) break;
    if (models.some((known) => known.id === model.id)) continue;
    const provider = sharedProvider(listed, model.id);
    models.push({
      id: model.id,
      name: model.name ?? model.id,
      description: null,
      ...(provider !== undefined && { provider }),
      default: false,
      added: true,
      thinkingLevels: [],
      defaultThinkingLevel: null,
    });
  }
  return models;
}

function sharedProvider(listed: AgentModel[], id: string): string | undefined {
  const slash = id.indexOf("/");
  if (slash <= 0) return undefined;
  const prefix = id.slice(0, slash + 1);
  const providers = new Set(
    listed.filter((model) => model.id.startsWith(prefix)).map((model) => model.provider),
  );
  const [only] = providers;
  return providers.size === 1 ? only : undefined;
}
