import {
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxCommandNameLength,
  maxCommands,
} from "@whaleshark/protocol";
import { cutString } from "./item-size.ts";

type Command = {
  name: string;
  description: string | null;
  hint: string | null;
};

/**
 * A command as Claude Code lists it, or undefined for one whose name is too long: a cut name would
 * run another command.
 */
export function claudeCodeCommand(slash: unknown): Command | undefined {
  if (typeof slash !== "object" || slash === null) return undefined;
  const { name, description, argumentHint } = slash as Record<string, unknown>;
  if (typeof name !== "string" || cutString(name, maxCommandNameLength) !== name) return undefined;
  return {
    name,
    description: filled(description) ? cutString(description, maxCommandDescriptionLength) : null,
    hint: filled(argumentHint) ? cutString(argumentHint, maxCommandHintLength) : null,
  };
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

export function claudeCodeCommands(
  list: readonly unknown[],
  terminal: ReadonlySet<string>,
): Command[] {
  const commands: Command[] = [];
  for (const slash of list) {
    if (commands.length >= maxCommands) break;
    const command = claudeCodeCommand(slash);
    if (command !== undefined && !terminal.has(command.name)) commands.push(command);
  }
  return commands;
}

export function terminalCommands(names: unknown): Set<string> {
  if (!Array.isArray(names)) return new Set();
  return new Set((names as unknown[]).filter((name): name is string => typeof name === "string"));
}
