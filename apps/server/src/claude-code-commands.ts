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

/** The commands of Claude Code's list, without the ones bound to a terminal. */
export function claudeCodeCommands(
  list: readonly unknown[],
  terminal: ReadonlySet<string>,
): Command[] {
  return list
    .slice(0, maxCommands)
    .flatMap((slash) => claudeCodeCommand(slash) ?? [])
    .filter((command) => !terminal.has(command.name));
}

/** The names of the commands an `init` message marks as bound to a terminal. */
export function terminalCommands(names: unknown): Set<string> {
  if (!Array.isArray(names)) return new Set();
  return new Set(
    (names as unknown[])
      .slice(0, maxCommands)
      .filter((name): name is string => typeof name === "string"),
  );
}
