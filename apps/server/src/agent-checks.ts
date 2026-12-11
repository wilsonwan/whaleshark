import { maxAgentTextLength, maxAgents, type Agent } from "@whaleshark/protocol";
import type { AgentAdapter, AgentCheck } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { cutString } from "./item-size.ts";
import { quote } from "./log.ts";
import type { SessionClock } from "./timeline.ts";

/** How long a settled check is kept, and how long a check has before it counts as unknown. */
export const checkMs = 10_000;

export const checkFailedMessage = "Whaleshark could not check this agent. Try again in a moment.";
export const checkTimedOutMessage = `Whaleshark could not check this agent within ${checkMs / 1000} seconds. Try again in a moment.`;

export interface AgentChecksOptions {
  /** The agents the server offers, in its order. */
  adapters: readonly AgentAdapter[];
  /** The environment agents start with. It never rejects. */
  environment: () => Promise<AgentEnvironment>;
  clock: SessionClock;
  log: (line: string) => void;
}

interface Held {
  result: Promise<AgentCheck>;
  /** When the check settled, or undefined while it runs. */
  settled: number | undefined;
}

/**
 * Runs the adapters' checks. One check of an agent runs at a time, its result is kept for 10
 * seconds, and a check that passes 10 seconds is aborted and read as `unknown`. A check that
 * throws is read as `unknown` too. Every text it gives is cut to the protocol's limit.
 */
export class AgentChecks {
  #options: AgentChecksOptions;
  #held = new Map<string, Held>();

  constructor(options: AgentChecksOptions) {
    this.#options = options;
  }

  /** The agent's check: the kept one, the one running, or a new one. It never rejects. */
  get(adapter: AgentAdapter): Promise<AgentCheck> {
    const held = this.#held.get(adapter.id);
    if (held !== undefined && (held.settled === undefined || this.#fresh(held.settled))) {
      return held.result;
    }
    const next: Held = { result: this.#run(adapter), settled: undefined };
    this.#held.set(adapter.id, next);
    void next.result.then(() => {
      next.settled = this.#options.clock.now();
    });
    return next.result;
  }

  /** Every agent the server offers, in its order, at most 64, each checked at once. */
  list(): Promise<Agent[]> {
    return Promise.all(
      this.#options.adapters.slice(0, maxAgents).map(async (adapter) => {
        const check = await this.get(adapter);
        return {
          id: adapter.id,
          name: cutString(adapter.name, maxAgentTextLength),
          state: check.state,
          version: check.version,
          message: "message" in check ? check.message : null,
        };
      }),
    );
  }

  #fresh(settled: number): boolean {
    return this.#options.clock.now() - settled < checkMs;
  }

  async #run(adapter: AgentAdapter): Promise<AgentCheck> {
    const { clock, environment, log } = this.#options;
    const controller = new AbortController();
    let timer: unknown;
    const timedOut = new Promise<AgentCheck>((resolve) => {
      timer = clock.setTimeout(() => {
        controller.abort();
        log(`The check of the agent ${adapter.id} did not finish within ${checkMs / 1000} seconds`);
        resolve({ state: "unknown", version: null, message: checkTimedOutMessage });
      }, checkMs);
    });
    const checked = (async () =>
      adapter.check({ env: await environment(), signal: controller.signal }))();
    try {
      const check = await Promise.race([checked, timedOut]);
      if (check.state === "unknown" && !controller.signal.aborted) {
        log(`The check of the agent ${adapter.id} could not tell whether it can start a session`);
      }
      return limit(check);
    } catch (error) {
      log(
        `The check of the agent ${adapter.id} failed: ${quote(error instanceof Error ? error.message : String(error), 200)}`,
      );
      return { state: "unknown", version: null, message: checkFailedMessage };
    } finally {
      clock.clearTimeout(timer);
    }
  }
}

function limit(check: AgentCheck): AgentCheck {
  const version = check.version === null ? null : cutString(check.version, maxAgentTextLength);
  return check.state === "ready"
    ? { state: "ready", version }
    : { state: check.state, version, message: cutString(check.message, maxAgentTextLength) };
}
