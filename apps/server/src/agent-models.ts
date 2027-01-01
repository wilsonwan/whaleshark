import {
  agentModelSchema,
  describeIssue,
  errorCode,
  maxModels,
  type AddedModel,
  withAddedModels,
  type ModelsRefresh,
  type AgentModel,
  type AgentPreferences,
} from "@whaleshark/protocol";
import type { AgentAdapter, AgentCheck, CliOptions } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import {
  agentEnvironment,
  MissingSecretError,
  scrubbedError,
  type AgentVariablesReader,
} from "./variables.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import { isWithin, type SessionClock } from "./timeline.ts";

export const listModelsMs = 30_000;
export const modelsCacheMs = 10 * 60_000;
/** The oldest kept list a request that asks for a recent one gets. */
export const recentModelsMs = 60_000;
/** How many dropped models of one listing are logged one by one. */
export const loggedModelDrops = 10;

export const listingFailedText =
  "Whaleshark could not list the agent's models. Try again in a moment.";

export interface AgentModelsOptions {
  autoRefresh?: () => boolean;
  /** It never rejects. */
  check: (adapter: AgentAdapter) => Promise<AgentCheck>;
  /** It never rejects. */
  environment: () => Promise<AgentEnvironment>;
  variables?: AgentVariablesReader;
  clock: SessionClock;
  log: (line: string) => void;
  /** The models a person added to an agent by id on this connection. */
  added?: (agent: string) => readonly AddedModel[];
  /** Told when an agent listed no model and none is added to it. */
  noModels?: (agent: string) => void;
}

/** The agents whose models added by id differ between two versions of the agents' settings. */
export function agentsWithOtherModels(before: AgentPreferences = {}, after: AgentPreferences = {}) {
  const added = (preferences: AgentPreferences, agent: string) =>
    JSON.stringify(preferences[agent]?.added ?? []);
  const agents = new Set([...Object.keys(before), ...Object.keys(after)]);
  return new Set([...agents].filter((agent) => added(before, agent) !== added(after, agent)));
}

interface Kept {
  models: AgentModel[];
  listed: number;
}

/**
 * One listing of an agent runs at a time, and one that succeeded is kept for 10 minutes. One that
 * failed or passed 30 seconds is not kept, and leaves the list that was kept before it.
 */
export class AgentModels {
  #options: AgentModelsOptions;
  #kept = new Map<string, Kept>();
  #running = new Map<string, Promise<AgentModel[]>>();

  constructor(options: AgentModelsOptions) {
    this.#options = options;
  }

  /**
   * The agent's models, in its order, once its check found it ready, then the models added to it
   * by id that it does not list, marked `added`. It fails with `unsupported`
   * for an agent that offers no choice of model, `agent_unavailable` for one that is not ready or
   * whose listing failed, and `timed_out` for a listing that passed 30 seconds.
   */
  async list(adapter: AgentAdapter, refresh?: ModelsRefresh): Promise<AgentModel[]> {
    const inspect = adapter.dynamicModels && refresh === "now";
    if (!adapter.capabilities.models && !inspect) {
      throw new MethodError(
        errorCode.unsupported,
        `The agent ${quote(adapter.id, 64)} offers no choice of model`,
      );
    }
    const check = await this.#options.check(adapter);
    if (check.state !== "ready" && !(inspect && check.state === "signed-out"))
      throw new MethodError(errorCode.agentUnavailable, check.message);
    return withAddedModels(
      await this.#listing(adapter, refresh),
      this.#options.added?.(adapter.id) ?? [],
    );
  }

  /**
   * Returns the matching model.
   * Fails with `model_unavailable` unless the model is in the agent's list and the level, when
   * given, is one of the model's. A null model passes. The agent's alias for its default is
   * checked as the default model, and passes when the list marks none.
   */
  async checkChoice(
    adapter: AgentAdapter,
    model: string | null,
    thinkingLevel: string | null,
    fast = false,
    refresh?: ModelsRefresh,
  ) {
    if (model === null) return;
    const models = await this.list(adapter, refresh);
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
    return offered;
  }

  async forConversation(adapter: AgentAdapter, options: CliOptions, id: string) {
    if (!adapter.capabilities.models) return;
    const reported =
      options.checkedModels ??
      (await adapter.listModels({ ...options, refreshCatalogue: this.#options.autoRefresh?.() }));
    const listed = this.#read(adapter.id, reported);
    const exact = listed.find((model) => model.id === id);
    if (exact || adapter.id !== "claudecode") return exact;
    const alias = reported.find((row) => row.resolvedModel === id);
    return (
      listed.find((model) => model.id === alias?.id) ??
      withAddedModels(listed, this.#options.added?.(adapter.id) ?? []).find(
        (model) => model.id === id,
      )
    );
  }

  /** Drops the kept list. A listing that runs answers only those who already wait for it. */
  forget(id: string) {
    this.#kept.delete(id);
    this.#running.delete(id);
  }

  #listing(adapter: AgentAdapter, refresh?: ModelsRefresh): Promise<AgentModel[]> {
    const { clock } = this.#options;
    const kept = this.#kept.get(adapter.id);
    const oldest = refresh === "recent" ? recentModelsMs : modelsCacheMs;
    if (kept && refresh !== "now" && isWithin(clock, kept.listed, oldest))
      return Promise.resolve(kept.models);
    const running = this.#running.get(adapter.id);
    if (running) return running;
    const next = this.#run(adapter, refresh === "now");
    this.#running.set(adapter.id, next);
    const ended = () => {
      if (this.#running.get(adapter.id) !== next) return false;
      return this.#running.delete(adapter.id);
    };
    next.then((models) => {
      if (!ended()) return;
      this.#kept.set(adapter.id, { models, listed: clock.now() });
      const { added, noModels } = this.#options;
      if (!adapter.dynamicModels && !models.length && !added?.(adapter.id).length)
        noModels?.(adapter.id);
    }, ended);
    return next;
  }

  async #run(adapter: AgentAdapter, refresh: boolean): Promise<AgentModel[]> {
    const { clock, environment, variables, log } = this.#options;
    const controller = new AbortController();
    let timer: unknown;
    let scrub = (text: string) => text;
    const timedOut = new Promise<"timed-out">((resolve) => {
      timer = clock.setTimeout(() => resolve("timed-out"), listModelsMs);
    });
    const listing = (async () => {
      const run = agentEnvironment(await environment(), adapter.id, variables);
      scrub = run.scrub;
      return adapter.listModels(
        {
          env: run.env,
          clean: run.clean,
          signal: controller.signal,
          addedModelIds: this.#options.added?.(adapter.id)?.map((row) => row.id),
          refreshCatalogue: refresh || this.#options.autoRefresh?.() !== false,
        },
        refresh,
      );
    })();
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
      if (error instanceof MethodError || error instanceof MissingSecretError)
        throw scrubbedError(error, scrub);
      log(
        `The listing of the models of the agent ${adapter.id} failed: ${quote(scrub(error instanceof Error ? error.message : String(error)), 200)}`,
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
