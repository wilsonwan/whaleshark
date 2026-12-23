import { permissionModes, type OfferedMode, type PermissionMode } from "@whaleshark/protocol";
import type { AgentAdapter } from "./adapter.ts";
import { ExitError, exitCode } from "./exit.ts";
import { quote } from "./log.ts";

const maxLoggedRefusal = 200;

function ladderIndex(mode: string): number {
  return (permissionModes as readonly string[]).indexOf(mode);
}

/**
 * Checks the modes every adapter declares, for a server that is starting. It throws an
 * `ExitError` naming the agent and the problem when an adapter offers no mode, a mode off the
 * ladder, a mode twice or out of ladder order, or `auto` enforced by the app.
 */
export function checkAdapterModes(adapters: readonly AgentAdapter[]): void {
  for (const adapter of adapters) {
    const refuse = (problem: string): never => {
      throw new ExitError(exitCode.failed, `The agent ${adapter.id} ${problem}`);
    };
    if (adapter.capabilities.stopSubagent && !adapter.capabilities.subagents) {
      refuse("offers to stop subagents without reporting them");
    }
    if (adapter.permissionModes.length === 0) refuse("offers no permission mode");
    let previous = -1;
    for (const { mode, enforcedBy } of adapter.permissionModes) {
      const index = ladderIndex(mode);
      if (index === -1) refuse(`offers the mode ${quote(mode, 64)}, which is not on the ladder`);
      if (index === previous) refuse(`offers the mode ${mode} twice`);
      if (index < previous) refuse(`offers the mode ${mode} out of the ladder's order`);
      if (mode === "auto" && enforcedBy !== "agent") {
        refuse("offers the mode auto enforced by the app, and only the agent may enforce it");
      }
      previous = index;
    }
  }
}

export class AgentModes {
  #declared = new Map<string, readonly OfferedMode[]>();
  #refused = new Map<string, Set<PermissionMode>>();
  #log: (line: string) => void;

  constructor(adapters: readonly AgentAdapter[], log: (line: string) => void) {
    this.#log = log;
    for (const adapter of adapters) this.#declared.set(adapter.id, adapter.permissionModes);
  }

  /** The modes the agent offers now, in ladder order. None for an agent the server lacks. */
  offered(agentId: string): OfferedMode[] {
    const refused = this.#refused.get(agentId);
    return (this.#declared.get(agentId) ?? []).filter((offer) => !refused?.has(offer.mode));
  }

  offers(agentId: string, mode: PermissionMode): boolean {
    return this.offered(agentId).some((offer) => offer.mode === mode);
  }

  /**
   * Stops offering a mode the agent refused, until the server restarts, and logs one line the
   * first time. A mode the agent does not declare is ignored.
   */
  narrow(agentId: string, mode: PermissionMode, text: string): void {
    if (!this.offers(agentId, mode)) return;
    const refused = this.#refused.get(agentId) ?? new Set<PermissionMode>();
    refused.add(mode);
    this.#refused.set(agentId, refused);
    this.#log(
      `Stopped offering the mode ${mode} of the agent ${agentId}: the agent refused it with ${quote(text, maxLoggedRefusal)}`,
    );
  }
}

/**
 * The mode a session starts in: the preferred mode when offered, else the most permissive offered
 * mode below it on the ladder. It is undefined when neither is offered.
 */
export function chooseMode(
  offered: readonly PermissionMode[],
  preferred: PermissionMode,
): PermissionMode | undefined {
  const index = ladderIndex(preferred);
  return permissionModes
    .filter((mode) => offered.includes(mode) && ladderIndex(mode) <= index)
    .at(-1);
}

/** The least permissive offered mode, or undefined when nothing is offered. */
export function leastPermissive(offered: readonly PermissionMode[]): PermissionMode | undefined {
  return permissionModes.find((mode) => offered.includes(mode));
}
