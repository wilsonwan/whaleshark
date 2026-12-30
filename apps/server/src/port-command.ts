import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { maxPortProgramLength } from "@whaleshark/protocol";

/** What an agent runs beside the conversation, as its list of the background names it. */
export interface RunningCommand {
  id: string;
  /** The command in one line. */
  text: string;
}

/** Programs that run another one, whose name a person writes instead. */
export const runners = /^(?:node|nodejs|bun|deno|python[\d.]*|ruby|php|perl|tsx|sh|bash|dash|zsh)$/;

/** A short program name from a Linux command line, without command text or arguments. */
export function programName(command: string): string | undefined {
  const [first = "", ...rest] = command.split("\0");
  let name = basename(first.split(" ")[0] ?? "");
  if (runners.test(name)) {
    const at = rest.findIndex(
      (arg) => !/^(?:--inspect(?:-brk)?(?:=.*)?|--enable-source-maps|-u|-B|-O)$/.test(arg),
    );
    const script = rest[at];
    if (script === "-m" && name.startsWith("python") && /^[\w.]+$/.test(rest[at + 1] ?? ""))
      name = rest[at + 1]!;
    else if (script && !script.startsWith("-") && !/\s/.test(script))
      name = basename(script, extname(script)) || name;
  }
  const shown = Array.from(name.replace(/[\p{Cc}\p{Cs}]/gu, "")).slice(0, maxPortProgramLength);
  return shown.join("").trim() || undefined;
}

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

export const shellName = /^(?:sh|bash|dash|zsh|ash|ksh|fish|csh|tcsh|nu)$/;

/** Whether a process with these arguments runs `command`: as its shell, or as the program itself. */
export function runsCommand(argv: readonly string[], command: string): boolean {
  const [program = "", ...rest] = argv;
  const name = basename(program);
  if (shellName.test(name)) {
    for (const [index, option] of rest.entries()) {
      if (!option.startsWith("-") || option === "--") break;
      if (option === "--command" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(option)) {
        if (given(rest[index + 1] ?? "", command)) return true;
        break;
      }
    }
  }
  const written = [argv.join(" "), [name, ...rest].join(" ")];
  if (runners.test(name) && rest[0] !== undefined && !rest[0].startsWith("-"))
    written.push([basename(rest[0]), ...rest.slice(1)].join(" "));
  return written.includes(command);
}

/**
 * The one of `commands` that a process belongs to: the process or one of its parents runs it, and
 * they run below the agent or share its inherited launch mark after detaching. Undefined when
 * none or more than one could be it.
 */
export async function commandOf(
  pid: number,
  agent: number,
  commands: readonly RunningCommand[],
  proc = "/proc",
  inheritedMark?: string,
): Promise<string | undefined> {
  const found = new Set<string>();
  const one = () => (found.size === 1 ? [...found][0] : undefined);
  for (let at = pid, step = 0; step < mostParents; step++) {
    if (at === agent) return one();
    if (inheritedMark && at !== pid) {
      const env = await readFile(join(proc, String(at), "environ"), "latin1").catch(() => "");
      if (!env.split("\0").includes(inheritedMark)) return one();
    }
    const [stat, line] = await Promise.all(
      ["stat", "cmdline"].map((name) => readFile(join(proc, String(at), name), "utf8")),
    ).catch(() => []);
    if (stat === undefined || line === undefined) return undefined;
    const parent = parentOf(stat);
    const argv = line.split("\0").filter(Boolean);
    for (const { id, text } of commands) if (runsCommand(argv, text)) found.add(id);
    if (!(parent > 1)) return inheritedMark ? one() : undefined;
    at = parent;
  }
  return undefined;
}
