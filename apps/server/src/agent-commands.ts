import {
  agentCommandSchema,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxCommands,
  type AgentCommand,
  type SessionsCommandsResult,
} from "@whaleshark/protocol";
import { cutString } from "./item-size.ts";

export function commandFor(text: string, commands?: AgentCommand[]) {
  const match = /^\/([^\s]+)(?:\s+|$)/u.exec(text);
  if (match && commands?.some((command) => command.name === match[1]))
    return { name: match[1], text: text.slice(match[0].length) };
}

export const maxCommandSessions = 200;

export const commandsNotAListReason = "a list of commands that is not an array";
export const badCommandReason = "a command that breaks the rules for a command";
export const repeatedCommandReason = "a command whose name an earlier command has";
export const secretCommandReason = "a command with a secret in its name";
export const cutCommandsReason = `commands past the first ${maxCommands} of a list`;

/**
 * Reads the list an agent reported: the first `maxCommands` valid commands, in the agent's order. A command
 * that breaks the rules, and a command whose name an earlier one has, is dropped with its own
 * call of `drop`, and the commands past those, however many, with one. A value that is not an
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
 * process ends.
 */
export class SessionCommands {
  #lists = new Map<string, { commands: AgentCommand[]; skills: Set<string> }>();
  #hasOpenProcess: (sessionId: string) => boolean;

  constructor(hasOpenProcess: (sessionId: string) => boolean) {
    this.#hasOpenProcess = hasOpenProcess;
  }

  /**
   * Replaces the session's list with what the agent reported. When the session has none and
   * `maxCommandSessions` lists are held, the list reported longest ago among sessions with no open process is
   * let go, or the list reported longest ago when every session is open. A command whose name
   * `scrub` changes is dropped, because the agent knows it by no other name.
   */
  report(
    sessionId: string,
    reported: unknown,
    drop: (reason: string) => void,
    scrub: (text: string) => string,
  ): void {
    const read = readCommands(reported, drop);
    if (read === undefined) return;
    const list: AgentCommand[] = [];
    for (const { name, description, hint, skill } of read) {
      if (scrub(name) !== name) drop(secretCommandReason);
      else
        list.push({
          name,
          description: description && cutString(scrub(description), maxCommandDescriptionLength),
          hint: hint && cutString(scrub(hint), maxCommandHintLength),
          ...(skill && { skill }),
        });
    }
    const skills = this.#lists.get(sessionId)?.skills ?? new Set<string>();
    for (const command of list) if (command.skill) skills.add(command.name);
    if (!this.#lists.delete(sessionId) && this.#lists.size >= maxCommandSessions) this.#letGo();
    this.#lists.set(sessionId, { commands: list, skills });
  }

  knownSkills(sessionId: string): ReadonlySet<string> | undefined {
    return this.#lists.get(sessionId)?.skills;
  }

  clearWhere(matches: (sessionId: string) => boolean): void {
    for (const id of this.#lists.keys()) if (matches(id)) this.#lists.delete(id);
  }

  get(sessionId: string): SessionsCommandsResult {
    const commands = this.#lists.get(sessionId)?.commands;
    return commands === undefined ? { commands: [], known: false } : { commands, known: true };
  }

  #letGo(): void {
    let oldest: string | undefined;
    for (const sessionId of this.#lists.keys()) {
      oldest ??= sessionId;
      if (!this.#hasOpenProcess(sessionId)) {
        this.#lists.delete(sessionId);
        return;
      }
    }
    if (oldest !== undefined) this.#lists.delete(oldest);
  }
}
