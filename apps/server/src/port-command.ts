import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** What an agent runs beside the conversation, as its list of the background names it. */
export interface RunningCommand {
  id: string;
  /** The command in one line. */
  text: string;
}

/** Programs that run another one, whose name a person writes instead. */
export const runners = /^(?:node|nodejs|bun|deno|python[\d.]*|ruby|php|perl|tsx|sh|bash|dash|zsh)$/;

const mostParents = 32;

/** Field 4 of a `/proc/<pid>/stat` text, counted from after the name, which may hold anything. */
function parentOf(stat: string): number {
  return Number(
    stat
      .slice(stat.lastIndexOf(")") + 1)
      .trim()
      .split(/\s+/)[1],
  );
}

/** The forms in which a shell holds a command that it was given as one text. */
function given(argument: string, command: string): boolean {
  const quoted = `'${command.replaceAll("'", `'"'"'`)}'`;
  return argument === command || argument.includes(`eval ${quoted}`);
}

/** Whether a process with these arguments runs `command`: as its shell, or as the program itself. */
export function runsCommand(argv: readonly string[], command: string): boolean {
  const [program = "", ...rest] = argv;
  if (argv.slice(1).some((argument) => given(argument, command))) return true;
  const written = [argv.join(" "), [basename(program), ...rest].join(" ")];
  if (runners.test(basename(program)) && rest[0] !== undefined)
    written.push([basename(rest[0]), ...rest.slice(1)].join(" "));
  return written.includes(command);
}

/**
 * The one of `commands` that a process belongs to: the process or one of its parents runs it, and
 * they all run below the agent. Undefined when none or more than one could be it.
 */
export async function commandOf(
  pid: number,
  agent: number,
  commands: readonly RunningCommand[],
  proc = "/proc",
): Promise<string | undefined> {
  const found = new Set<string>();
  for (let at = pid, step = 0; step < mostParents; step++) {
    if (at === agent) return found.size === 1 ? [...found][0] : undefined;
    const [stat, line] = await Promise.all(
      ["stat", "cmdline"].map((name) => readFile(join(proc, String(at), name), "utf8")),
    ).catch(() => []);
    if (stat === undefined || line === undefined) return undefined;
    const parent = parentOf(stat);
    if (!(parent > 1)) return undefined;
    const argv = line.split("\0").filter(Boolean);
    for (const { id, text } of commands) if (runsCommand(argv, text)) found.add(id);
    at = parent;
  }
  return undefined;
}
