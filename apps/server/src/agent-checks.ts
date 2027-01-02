import { maxAgentTextLength, maxAgents, type Agent } from "@whaleshark/protocol";
import type { AgentAdapter, AgentCheck } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { programs, type Programs } from "./program.ts";
import type { AgentModes } from "./agent-modes.ts";
import { setupOffer } from "./agent-setup/commands.ts";
import { agentEnvironment, MissingSecretError, type AgentVariablesReader } from "./variables.ts";
import { cutString } from "./item-size.ts";
import { quote } from "./log.ts";
import { hasSideChats } from "./side-chats/agent.ts";
import { isWithin, type SessionClock } from "./timeline.ts";

export const checkMs = 10_000;
export const checkCacheMs = 10_000;

export const checkFailedMessage = "Whaleshark could not check this agent. Try again in a moment.";
export const checkTimedOutMessage = `Whaleshark could not check this agent within ${checkMs / 1000} seconds. Try again in a moment.`;

export type CheckedAgent = AgentCheck & { program?: { command: string; args: readonly string[] } };

export type SignInEnvironment = (
  agent: string,
  inherited: AgentEnvironment,
) => {
  env: Record<string, string>;
  lookup: AgentEnvironment;
};

export interface AgentChecksOptions {
  adapters: readonly AgentAdapter[];
  modes: AgentModes;
  autoRefresh?: () => boolean;
  /** Never rejects. */
  environment: (reason?: "check") => Promise<AgentEnvironment>;
  system?: Programs;
  variables?: AgentVariablesReader;
  signInEnvironment?: SignInEnvironment;
  cacheMs: number;
  clock: SessionClock;
  log: (line: string) => void;
}

interface Held {
  forgotten?: boolean;
  result: Promise<CheckedAgent>;
  settled: number | undefined;
  /** Whether the program itself said that someone is signed in. */
  signedIn?: boolean;
}

/**
 * One check of an agent runs at a time, its result is kept for `cacheMs`, and a check that
 * passes 10 seconds is aborted and read as `unknown`. A check that throws is read as `unknown`
 * too. Every text it gives is cut to the protocol's limit.
 */
export class AgentChecks {
  #options: AgentChecksOptions;
  #running = new Set<AbortController>();
  #held = new Map<string, Held>();
  #seen = new Map<string, "signed-in" | "signed-out">();

  constructor(options: AgentChecksOptions) {
    this.#options = options;
  }

  forget(id: string): void {
    this.#seen.delete(id);
    this.#forgetCheck(id);
  }

  /** What a sign-in or a turn has shown. It holds until the agent is forgotten or shows otherwise. */
  saw(id: string, seen: "signed-in" | "signed-out"): void {
    if (this.#seen.get(id) === seen) return;
    this.#seen.set(id, seen);
    if (seen === "signed-out" || !this.#held.get(id)?.signedIn) this.#forgetCheck(id);
  }

  #forgetCheck(id: string) {
    const held = this.#held.get(id);
    if (held) held.forgotten = true;
  }

  refresh(adapter: AgentAdapter) {
    this.#forgetCheck(adapter.id);
    return this.get(adapter);
  }

  /** Never rejects. */
  get(adapter: AgentAdapter): Promise<CheckedAgent> {
    const held = this.#held.get(adapter.id);
    if (
      held !== undefined &&
      !held.forgotten &&
      (held.settled === undefined || this.#fresh(held.settled))
    ) {
      return held.result;
    }
    const result =
      held && held.settled === undefined
        ? held.result.then(() => this.#look(adapter))
        : this.#look(adapter);
    const next: Held = { result, settled: undefined };
    this.#held.set(adapter.id, next);
    void next.result.then((check) => {
      next.settled = this.#options.clock.now();
      next.signedIn = check.state === "ready" && !check.signInUnknown;
    });
    return next.result;
  }

  /** At most 64 agents, in the server's order. */
  list(): Promise<Agent[]> {
    return Promise.all(
      this.#options.adapters.slice(0, maxAgents).map(async (adapter) => {
        const check = await this.get(adapter);
        const env = adapter.setup && (await this.#options.environment());
        return {
          id: adapter.id,
          name: cutString(adapter.name, maxAgentTextLength),
          state: check.state,
          ...(check.state === "ready" && check.signInUnknown && { signInUnknown: true as const }),
          version: check.version,
          message: check.message ?? null,
          tools: adapter.tools !== undefined,
          canWriteTitles: adapter.title !== undefined,
          ...(adapter.setup &&
            env && {
              setup: setupOffer(
                adapter.setup,
                this.#options.signInEnvironment?.(adapter.id, env).lookup ?? env,
                check.state,
                check.program,
                (this.#options.system ?? programs).windows,
              ),
            }),
          permissionModes: this.#options.modes.offered(adapter.id),
          capabilities: { ...adapter.capabilities, sideChat: hasSideChats(adapter) },
        };
      }),
    );
  }

  close() {
    for (const controller of this.#running) controller.abort();
  }

  #fresh(settled: number): boolean {
    return isWithin(this.#options.clock, settled, this.#options.cacheMs);
  }

  async #look(adapter: AgentAdapter): Promise<CheckedAgent> {
    const check = await this.#run(adapter);
    if (check.state === "signed-out") this.#seen.delete(adapter.id);
    if (check.state !== "ready") return check;
    const seen = this.#seen.get(adapter.id);
    const { signInUnknown, message, ...found } = check;
    const ready = { ...found, ...(message && !signInUnknown && { message }) };
    if (seen === "signed-out")
      return signInUnknown
        ? { ...ready, state: "signed-out", message: signedOutText(adapter.name) }
        : { ...ready, signInUnknown: true };
    return seen === "signed-in" ? ready : check;
  }

  async #run(adapter: AgentAdapter): Promise<CheckedAgent> {
    const { clock, environment, variables, log, system } = this.#options;
    const controller = new AbortController();
    this.#running.add(controller);
    let scrub = (text: string) => text;
    let timer: unknown;
    const timedOut = new Promise<CheckedAgent>((resolve) => {
      controller.signal.addEventListener(
        "abort",
        () => resolve({ state: "unknown", version: null, message: checkTimedOutMessage }),
        { once: true },
      );
      timer = clock.setTimeout(() => {
        controller.abort();
        log(`The check of the agent ${adapter.id} did not finish within ${checkMs / 1000} seconds`);
      }, checkMs);
    });
    let program: CheckedAgent["program"];
    const checked = (async () => {
      const run = agentEnvironment(
        await environment("check"),
        adapter.id,
        variables,
        undefined,
        system,
      );
      scrub = run.scrub;
      controller.signal.throwIfAborted();
      program = adapter.setup?.signIn?.program(run.env, system);
      return adapter.check({
        system,
        env: run.env,
        clean: run.clean,
        signal: controller.signal,
        refreshCatalogue: this.#options.autoRefresh?.(),
      });
    })();
    try {
      const check = await Promise.race([checked, timedOut]);
      if (check.state === "unknown" && !controller.signal.aborted) {
        log(`The check of the agent ${adapter.id} could not tell whether it can start a session`);
      }
      return { ...limit(check, scrub), ...(program && { program }) };
    } catch (error) {
      if (error instanceof MissingSecretError) {
        log(`The check of the agent ${adapter.id} could not read a secret environment variable`);
        return { state: "unknown", version: null, message: error.message };
      }
      log(
        `The check of the agent ${adapter.id} failed: ${quote(scrub(error instanceof Error ? error.message : String(error)), 200)}`,
      );
      return { state: "unknown", version: null, message: checkFailedMessage };
    } finally {
      this.#running.delete(controller);
      clock.clearTimeout(timer);
    }
  }
}

function signedOutText(name: string) {
  return cutString(`You are not signed in to ${name}.`, maxAgentTextLength);
}

function limit(check: AgentCheck, scrub: (text: string) => string): AgentCheck {
  const version = check.version === null ? null : cutString(check.version, maxAgentTextLength);
  const text = (message: string) => cutString(scrub(message), maxAgentTextLength);
  return check.state === "ready"
    ? {
        state: "ready",
        version,
        ...(check.signInUnknown && { signInUnknown: true }),
        ...(check.message && { message: text(check.message) }),
      }
    : { state: check.state, version, message: text(check.message) };
}
