import { agentCommandSchema, maxCommands, type AgentCommand } from "@whaleshark/protocol";

/** How many sessions' lists the server keeps. */
export const maxCommandSessions = 200;

export const commandsNotAListReason = "a list of commands that is not an array";
export const badCommandReason = "a command that breaks the rules for a command";
export const repeatedCommandReason = "a command whose name an earlier command has";
export const cutCommandsReason = "commands past the first 500 of a list";

/**
 * Reads the list an agent reported: the first 500 valid commands, in the agent's order. A command
 * that breaks the rules, and a command whose name an earlier one has, is dropped with its own
 * call of `drop`, and the commands past the 500th, however many, with one. A value that is not an
 * array gives undefined and one call. Work is linear in the entries read, and no text of a
 * command reaches a reason.
 */
export function readCommands(
  reported: unknown,
  drop: (reason: string) => void,
): AgentCommand[] | undefined {
  if (!Array.isArray(reported)) {
    drop(commandsNotAListReason);
    return undefined;
  }
  const kept: AgentCommand[] = [];
  const names = new Set<string>();
  for (const entry of reported as unknown[]) {
    if (kept.length >= maxCommands) {
      drop(cutCommandsReason);
      break;
    }
    const parsed = agentCommandSchema.safeParse(entry);
    if (!parsed.success) drop(badCommandReason);
    else if (names.has(parsed.data.name)) drop(repeatedCommandReason);
    else {
      names.add(parsed.data.name);
      kept.push(parsed.data);
    }
  }
  return kept;
}

/**
 * The latest list of commands for each session, in memory. A list stays when its session's agent
 * process ends. It holds the lists of at most `limit` sessions, ordered by when each was reported,
 * longest ago first.
 */
export class SessionCommands {
  #lists = new Map<string, AgentCommand[]>();
  #isOpen: (sessionId: string) => boolean;
  #limit: number;

  /** `isOpen` tells whether the session has an open agent process now. */
  constructor(isOpen: (sessionId: string) => boolean, limit = maxCommandSessions) {
    this.#isOpen = isOpen;
    this.#limit = limit;
  }

  /**
   * Replaces the session's list with what the agent reported. When the session has none and
   * `limit` lists are held, the list reported longest ago among sessions with no open process is
   * let go, or the list reported longest ago when every session is open.
   */
  report(sessionId: string, reported: unknown, drop: (reason: string) => void): void {
    const list = readCommands(reported, drop);
    if (list === undefined) return;
    if (!this.#lists.delete(sessionId) && this.#lists.size >= this.#limit) this.#letGo();
    this.#lists.set(sessionId, list);
  }

  /** The list, in the agent's order, and whether the agent has reported one. */
  get(sessionId: string): { commands: AgentCommand[]; known: boolean } {
    const commands = this.#lists.get(sessionId);
    return commands === undefined ? { commands: [], known: false } : { commands, known: true };
  }

  #letGo(): void {
    let oldest: string | undefined;
    for (const sessionId of this.#lists.keys()) {
      oldest ??= sessionId;
      if (!this.#isOpen(sessionId)) {
        this.#lists.delete(sessionId);
        return;
      }
    }
    if (oldest !== undefined) this.#lists.delete(oldest);
  }
}
