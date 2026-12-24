import { readdir, readFile, readlink, realpath } from "node:fs/promises";
import { basename, extname, join, sep } from "node:path";
import { maxPortProgramLength, maxSessionPorts, type SessionPort } from "@whaleshark/protocol";
import { commandOf, runners, type RunningCommand } from "./port-command.ts";

/** The local addresses, as `/proc/net/tcp` and `tcp6` write them, that a stream connects to. */
const reachable = new Set([
  "00000000",
  "0100007F",
  "00000000000000000000000000000000",
  "00000000000000000000000001000000",
  "0000000000000000FFFF00000100007F",
]);
const listening = "0A";

/** The listening ports of one `/proc/net` table, by the inode of their socket. */
export function listeningPorts(table: string): Map<string, number> {
  const ports = new Map<string, number>();
  for (const line of table.split("\n").slice(1)) {
    const [, local, , state, , , , , , inode] = line.trim().split(/\s+/);
    const [address, port] = local?.split(":") ?? [];
    if (state !== listening || !address || !port || !inode || !reachable.has(address)) continue;
    ports.set(inode, parseInt(port, 16));
  }
  return ports;
}

/** A name for people from the text of `/proc/<pid>/cmdline`. */
export function programName(command: string): string | undefined {
  const [first = "", ...rest] = command.split("\0").filter(Boolean);
  // A program that gives itself a title writes it, spaces included, over its arguments.
  let name = basename(first.split(" ")[0] ?? "");
  if (runners.test(name)) {
    const module = rest[0] === "-m" ? rest[1] : undefined;
    const script = rest.find((argument) => !argument.startsWith("-"));
    const run = module ?? (script && basename(script, extname(script)));
    if (run) name = run;
  }
  const shown = Array.from(name.replace(/[\p{Cc}\p{Cs}]/gu, "")).slice(0, maxPortProgramLength);
  return shown.join("").trim() || undefined;
}

const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

export interface PortSearch {
  /** The session's working folder. */
  folder: string;
  /** Holds a file named by the process id of each agent that the server runs. */
  agents: string;
  /** The process of the session's agent, and the commands that it runs in the background. */
  background?: { agent: number; commands: readonly RunningCommand[] };
  proc?: string;
}

/**
 * The ports of the programs that work in the folder, by what Linux says in `/proc`. Agents are left
 * out: some serve their own interface on a port. A port that surely belongs to a command in the
 * background names it. Empty where there is no `/proc`.
 */
export async function listSessionPorts(search: PortSearch): Promise<SessionPort[]> {
  const { proc = "/proc", background } = search;
  const none = () => [] as string[];
  const [folder, tables, names, agents] = await Promise.all([
    realpath(search.folder).catch(() => search.folder),
    Promise.all(
      ["tcp", "tcp6"].map((name) => readFile(join(proc, "net", name), "utf8").catch(() => "")),
    ),
    readdir(proc).catch(none),
    readdir(search.agents).catch(none),
  ]);
  const ports = new Map(tables.flatMap((table) => [...listeningPorts(table)]));
  if (!ports.size) return [];
  const left = new Set(agents);
  const found = await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name) && !left.has(name))
      .map(async (pid) => {
        const process = join(proc, pid);
        const works = await readlink(join(process, "cwd")).catch(() => undefined);
        if (works === undefined || !inside(works, folder)) return [];
        const files = await readdir(join(process, "fd")).catch(none);
        const links = await Promise.all(
          files.map((file) => readlink(join(process, "fd", file)).catch(() => "")),
        );
        const held = links.flatMap((link) => {
          const port = ports.get(/^socket:\[(\d+)\]$/.exec(link)?.[1] ?? "");
          return port === undefined ? [] : [port];
        });
        if (!held.length) return [];
        const command = await readFile(join(process, "cmdline"), "utf8").catch(() => "");
        const program = programName(command);
        const runs =
          background?.commands.length &&
          (await commandOf(Number(pid), background.agent, background.commands, proc));
        return held.map((port) => ({
          port,
          ...(program && { program }),
          ...(runs && { background: runs }),
        }));
      }),
  );
  const byPort = new Map<number, SessionPort>();
  for (const entry of found.flat()) if (!byPort.has(entry.port)) byPort.set(entry.port, entry);
  return [...byPort.values()].sort((a, b) => a.port - b.port).slice(0, maxSessionPorts);
}
