import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, readlinkSync, statSync } from "node:fs";
import { readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  errorCode,
  maxSessionPorts,
  sessionServersFeature,
  type SessionPort,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { MethodError } from "./method-error.ts";
import type { Call, Handlers } from "./methods.ts";
import { commandOf, programName, type RunningCommand } from "./port-command.ts";
import { PortLaunches, type PortLaunch } from "./port-launches.ts";
import { parseProcessStat } from "./process-stat.ts";
import { replacedShell } from "./terminals/foreground.ts";

export { programName };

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

interface Owner {
  pid: number;
  ports: number[];
  start?: string;
  folder?: string;
  program?: string;
  launch?: PortLaunch;
  protected: boolean;
  file: string;
}

interface Listener {
  port: number;
  inode: string;
  owners: Owner[];
}

interface Observed {
  row: SessionPort;
  command?: { agent: number; identity: string };
  target?: { owner: Owner; inode: string; port: number; launch: PortLaunch; start: string };
}

const stale = () =>
  new MethodError(errorCode.changed, "The listener changed. Check the refreshed list.");
const unsupported = () =>
  new MethodError(errorCode.unsupported, "Finding local servers requires a Linux host.");
const failed = () =>
  new MethodError(errorCode.internal, "Could not look up local servers. Try again.");

async function listeners(
  proc: string,
  agents: string,
  launches: PortLaunches,
  active = () => true,
) {
  const names = await readdir(proc).catch((error: unknown) => {
    if (isSystemError(error) && error.code === "ENOENT") throw unsupported();
    throw failed();
  });
  if (!active()) return [];
  const [roots, tables] = await Promise.all([
    readdir(agents).catch((error: unknown) => {
      if (isSystemError(error) && error.code === "ENOENT") return [];
      throw failed();
    }),
    Promise.all(
      ["tcp", "tcp6"].map(async (family) => {
        try {
          return listeningPorts(await readFile(join(proc, "net", family), "utf8"));
        } catch (error) {
          if (family === "tcp6" && isSystemError(error) && error.code === "ENOENT")
            return new Map<string, number>();
          throw failed();
        }
      }),
    ),
  ]);
  const sockets = new Map<string, Listener>();
  for (const table of tables) {
    for (const [inode, port] of table)
      if (inode !== "0" && port > 0 && port <= 65535)
        sockets.set(inode, { inode, port, owners: [] });
  }
  if (!sockets.size) return [];
  const excluded = new Set(roots);
  excluded.add(String(process.pid));
  const inspect = async (name: string) => {
    const pid = Number(name);
    const dir = join(proc, name);
    const files = await readdir(join(dir, "fd")).catch(() => []);
    const held = new Map<Listener, string>();
    await Promise.all(
      files.map(async (file) => {
        const path = join(dir, "fd", file);
        const link = await readlink(path).catch(() => "");
        const socket = sockets.get(/^socket:\[(\d+)\]$/.exec(link)?.[1] ?? "");
        if (socket) held.set(socket, path);
      }),
    );
    if (!held.size) return;
    const [folder, text, command, environment, details] = await Promise.all([
      readlink(join(dir, "cwd")).catch(() => undefined),
      readFile(join(dir, "stat"), "utf8").catch(() => ""),
      readFile(join(dir, "cmdline"), "utf8").catch(() => ""),
      readFile(join(dir, "environ"), "latin1").catch(() => ""),
      stat(dir).catch(() => undefined),
    ]);
    const launch = launches.identify(environment);
    const excludedRoot =
      launch?.root === pid &&
      !launch.command &&
      (launch.source === "agent" || !(await replacedShell(dir, launch.shellExecutable)));
    const program = programName(command);
    const start = parseProcessStat(text)?.start;
    const protectedProcess =
      !details ||
      details.uid !== process.getuid?.() ||
      pid <= 1 ||
      excluded.has(name) ||
      excludedRoot;
    const ports = Array.from(held.keys(), (socket) => socket.port);
    for (const [socket, file] of held) {
      socket.owners.push({
        pid,
        ports,
        start,
        folder,
        program,
        launch,
        protected: protectedProcess,
        file,
      });
    }
  };
  const pids = names.filter((name) => /^\d+$/.test(name));
  for (let i = 0; i < pids.length; i += 32) {
    if (!active()) return [];
    await Promise.all(pids.slice(i, i + 32).map(inspect));
  }
  return [...sockets.values()].sort((a, b) => a.port - b.port);
}

async function forSession(
  sockets: Listener[],
  { folder, background, proc }: PortSearch,
  session?: string,
  controlPort?: (port: number) => boolean,
) {
  const byPort = new Map<number, Listener[]>();
  for (const socket of sockets) {
    const listeners = byPort.get(socket.port) ?? [];
    listeners.push(socket);
    byPort.set(socket.port, listeners);
  }
  const rows: Observed[] = [];
  for (const [port, listeners] of byPort) {
    if (rows.length === maxSessionPorts) break;
    const owners = listeners.flatMap((socket) => socket.owners);
    if (owners.some((owner) => owner.protected || (controlPort && owner.ports.some(controlPort))))
      continue;
    const eligible = owners
      .filter(({ launch, folder: cwd }) =>
        launch ? launch.session === session : cwd && inside(cwd, folder),
      )
      .sort((a, b) => a.pid - b.pid);
    const launch = eligible[0]?.launch;
    const verified =
      launch &&
      listeners.every(
        (socket) =>
          socket.owners.length > 0 && socket.owners.every((holder) => holder.launch === launch),
      );
    const owner = verified
      ? eligible[0]
      : eligible.find(({ folder: cwd }) => cwd && inside(cwd, folder));
    if (!owner) continue;
    const { pid, start, program } = owner;
    const row: SessionPort = { port, ...(program && { program }) };
    const entry: Observed = { row };
    rows.push(entry);
    if (verified) {
      row.source = launch.source;
      if (launch.terminal) row.terminal = launch.terminal;
    }
    if (!listeners.every((socket) => socket.owners.length === 1 && socket.owners[0]?.pid === pid))
      continue;
    if (verified && start && listeners.length === 1 && (launch.root !== pid || launch.command))
      entry.target = { owner, inode: listeners[0]!.inode, port, launch, start };
    if (
      background?.commands.length &&
      (!launch || (launch.source === "agent" && launch.root === background.agent))
    ) {
      if (verified && start)
        entry.command = {
          agent: background.agent,
          identity: JSON.stringify([
            launch.mark,
            pid,
            start,
            port,
            listeners.map((socket) => socket.inode),
          ]),
        };
      const id = await commandOf(pid, background.agent, background.commands, proc, launch?.mark);
      if (id) row.background = id;
    }
  }
  return rows;
}

/** The legacy folder listing, without permission to stop any program. */
export async function listSessionPorts(search: PortSearch): Promise<SessionPort[]> {
  const { proc = "/proc", agents } = search;
  try {
    const folder = await realpath(search.folder).catch(() => search.folder);
    const found = await listeners(proc, agents, new PortLaunches());
    return (await forSession(found, { ...search, folder })).map(({ row }) => row);
  } catch (error) {
    if (error instanceof MethodError && error.code === errorCode.unsupported) return [];
    throw error;
  }
}

type Target = NonNullable<Observed["target"]>;

interface Options {
  agents: string;
  enabled(): boolean;
  folder(session: string): Promise<string>;
  background(session: string): PortSearch["background"];
  controlPort?(port: number): boolean;
  checkControl(session: string): void;
  proc?: string;
  terminate?: (pid: number) => void;
}

function token(key: Buffer, { owner, start, launch, port, inode }: Target) {
  return createHmac("sha256", key)
    .update(JSON.stringify([launch.session, launch.mark, owner.pid, start, port, inode]))
    .digest("base64url");
}

function stillOwns(proc: string, launches: PortLaunches, target: Target) {
  const {
    owner: { pid, file },
    inode,
    port,
    launch,
    start,
  } = target;
  if (pid <= 1 || pid === process.pid) return false;
  const dir = join(proc, String(pid));
  try {
    if (statSync(dir).uid !== process.getuid?.()) return false;
    if (launches.identify(readFileSync(join(dir, "environ"), "latin1")) !== launch) return false;
    let listens = false;
    for (const family of ["tcp", "tcp6"]) {
      let table: string;
      try {
        table = readFileSync(join(proc, "net", family), "utf8");
      } catch (error) {
        if (family === "tcp6" && isSystemError(error) && error.code === "ENOENT") continue;
        return false;
      }
      for (const [socket, number] of listeningPorts(table)) {
        if (number !== port) continue;
        if (socket !== inode || listens) return false;
        listens = true;
      }
    }
    return (
      listens &&
      readlinkSync(file) === `socket:[${inode}]` &&
      parseProcessStat(readFileSync(join(dir, "stat"), "utf8"))?.start === start
    );
  } catch {
    return false;
  }
}

export async function confirmProcessEnded(proc: string, pid: number, start: string) {
  const deadline = performance.now() + 1200;
  while (performance.now() < deadline) {
    const stat = await readFile(join(proc, String(pid), "stat"), "utf8").catch((error: unknown) => {
      if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ESRCH"))
        return undefined;
      throw new MethodError(errorCode.internal, "Could not confirm that the program stopped.");
    });
    if (stat === undefined) return;
    const current = parseProcessStat(stat);
    if (!current)
      throw new MethodError(errorCode.internal, "Could not confirm that the program stopped.");
    if (current.start !== start || stat[stat.lastIndexOf(")") + 2] === "Z") return;
    await wait(40);
  }
  throw new MethodError(errorCode.busy, "The program is still running. Try again.");
}

export class SessionServers {
  readonly launches = new PortLaunches();
  readonly #options: Options;
  readonly #proc: string;
  readonly #stopping = new Set<string>();
  readonly #commands = new Map<string, Map<string, string>>();
  #key = randomBytes(32);
  #pending?: { key: Buffer; result: Promise<Listener[]> };

  constructor(options: Options) {
    this.#options = options;
    this.#proc = options.proc ?? "/proc";
  }

  clear() {
    this.#key = randomBytes(32);
    this.#commands.clear();
  }

  readonly #isControlPort = (port: number) => this.#options.controlPort?.(port) ?? false;

  async #lookup(session: string, key: Buffer, fresh: boolean) {
    const options = this.#options;
    const active = () => options.enabled() && key === this.#key;
    if (!active()) return [];
    if (process.platform !== "linux") throw unsupported();
    const path = await options.folder(session);
    const resolved = await realpath(path).catch(() => path);
    if (this.#pending && (fresh || key !== this.#pending.key))
      await this.#pending.result.catch(() => []);
    if (!active()) return [];
    this.#pending ??= {
      key,
      result: listeners(this.#proc, options.agents, this.launches, active).finally(() => {
        this.#pending = undefined;
      }),
    };
    const sockets = await this.#pending.result;
    if (!active()) return [];
    const found = await forSession(
      sockets,
      {
        folder: resolved,
        agents: options.agents,
        background: options.background(session),
        proc: this.#proc,
      },
      session,
      this.#isControlPort,
    );
    if (!active()) return [];
    const current = options.background(session);
    const remembered = this.#commands.get(session);
    const definite = new Map<string, string>();
    for (const { row, command } of found) {
      if (row.background && !current?.commands.some((command) => command.id === row.background))
        delete row.background;
      if (!current || !command || command.agent !== current.agent) continue;
      const { identity } = command;
      const id = row.background ?? remembered?.get(identity);
      if (id && current.commands.some((command) => command.id === id)) {
        row.background = id;
        definite.set(identity, id);
      }
    }
    if (definite.size) this.#commands.set(session, definite);
    else this.#commands.delete(session);
    return found;
  }

  readonly handlers = {
    "ports.list": async (
      { session },
      call: Pick<Call, "features">,
    ): Promise<{ ports: SessionPort[] }> => {
      const modern = call.features?.includes(sessionServersFeature);
      const key = this.#key;
      let found: Observed[];
      try {
        found = await this.#lookup(session, key, false);
      } catch (error) {
        if (key !== this.#key || !this.#options.enabled()) return { ports: [] };
        if (!modern && error instanceof MethodError && error.code === errorCode.unsupported)
          return { ports: [] };
        throw error;
      }
      if (key !== this.#key || !this.#options.enabled()) return { ports: [] };
      let control = modern;
      if (control && found.some((entry) => entry.target)) {
        try {
          this.#options.checkControl(session);
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          control = false;
        }
      }
      const ports = found
        .filter(({ row, target }) =>
          target ? !target.owner.ports.some(this.#isControlPort) : !this.#isControlPort(row.port),
        )
        .map(({ row: { source, terminal, ...port }, target }) => ({
          ...port,
          ...(modern && source && { source }),
          ...(modern && terminal && { terminal }),
          ...(control && target && { stopToken: token(key, target) }),
        }));
      return { ports };
    },
    "ports.stop": async ({ session, stopToken }, call: Pick<Call, "features">) => {
      if (!call.features?.includes(sessionServersFeature))
        throw new MethodError(errorCode.unsupported, "Update the app to stop local servers.");
      if (!this.#options.enabled())
        throw new MethodError(errorCode.notAllowed, "Find local servers is off.");
      this.#options.checkControl(session);
      if (this.#stopping.has(stopToken))
        throw new MethodError(errorCode.busy, "This server is already stopping.");
      this.#stopping.add(stopToken);
      let processKey: string | undefined;
      try {
        const key = this.#key;
        const found = await this.#lookup(session, key, true);
        const target = found.find(
          ({ target }) => target && token(key, target) === stopToken,
        )?.target;
        if (!target || key !== this.#key || !this.#options.enabled()) throw stale();
        this.#options.checkControl(session);
        const identity = `${target.owner.pid}/${target.start}`;
        if (this.#stopping.has(identity))
          throw new MethodError(errorCode.busy, "This server is already stopping.");
        if (
          target.owner.ports.some(this.#isControlPort) ||
          !stillOwns(this.#proc, this.launches, target)
        )
          throw stale();
        processKey = identity;
        this.#stopping.add(identity);
        try {
          if (this.#options.terminate) this.#options.terminate(target.owner.pid);
          else process.kill(target.owner.pid, "SIGTERM");
        } catch (error) {
          if (isSystemError(error) && error.code === "ESRCH") throw stale();
          throw new MethodError(errorCode.notAllowed, "Could not ask this program to stop.");
        }
        await confirmProcessEnded(this.#proc, target.owner.pid, target.start);
        return {};
      } finally {
        if (processKey) this.#stopping.delete(processKey);
        this.#stopping.delete(stopToken);
      }
    },
  } satisfies Pick<Handlers, "ports.list" | "ports.stop">;
}
