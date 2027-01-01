import { programDir } from "@whaleshark/server-release";
export { programDir } from "@whaleshark/server-release";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { protocolMajor } from "@whaleshark/protocol";
import { describeProgram } from "./bundle/unit-program.ts";
import { endpointPath, localSystem } from "../../../packages/local-server/src/local-server.ts";
import { checkServer } from "./check.ts";
import { holdsDevice, wayPlaces } from "./guests/way/places.ts";
import { entryPath, socketPathFor } from "./paths.ts";
import { journalTag, stopSeconds, unitName, unitText, unusableExecutable } from "./unit.ts";

export interface ServiceContext {
  /** The environment of the command, passed on to `systemctl` and `loginctl`. */
  env: NodeJS.ProcessEnv;
  uid: number;
  username: string;
  home: string;
  /** The folder that holds each user's runtime folder, `/run/user` on Linux. */
  runtimeBase: string;
  nodePath: string;
  entryPath: string;
  out(line: string): void;
  err(line: string): void;
}

export function defaultServiceContext(): ServiceContext {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("The user service exists only on Linux");
  return {
    env: process.env,
    uid,
    username: userInfo().username,
    home: homedir(),
    runtimeBase: "/run/user",
    nodePath: process.execPath,
    entryPath,
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  };
}

/** The user's systemd configuration folder for user units. */
export function unitDir(context: Pick<ServiceContext, "env" | "home">): string {
  const configured = context.env.XDG_CONFIG_HOME;
  const config = configured && isAbsolute(configured) ? configured : join(context.home, ".config");
  return join(config, "systemd", "user");
}

export function unitPath(context: Pick<ServiceContext, "env" | "home">): string {
  return join(unitDir(context), unitName);
}

export const logCommand = `journalctl --user -u ${journalTag}`;

interface CommandResult {
  ok: boolean;
  stdout: string;
  /** What went wrong, for a message: the command's own error output, or why it did not run. */
  problem: string;
}

/**
 * Reaches the user's service manager through `systemctl --user` and `loginctl`. When
 * `XDG_RUNTIME_DIR` is not set, as in a Tailscale SSH session, it is set for those commands to
 * the user's runtime folder, when that folder exists and belongs to the user.
 */
export class ServiceManager {
  #env: NodeJS.ProcessEnv;
  #uid: number;

  constructor(context: ServiceContext) {
    this.#uid = context.uid;
    this.#env = { ...context.env };
    if (!this.#env.XDG_RUNTIME_DIR) {
      const runtimeDir = join(context.runtimeBase, String(context.uid));
      if (ownedFolder(runtimeDir, context.uid)) this.#env.XDG_RUNTIME_DIR = runtimeDir;
    }
  }

  systemctl(...args: string[]): CommandResult {
    return this.#run("systemctl", ["--user", ...args]);
  }

  loginctl(...args: string[]): CommandResult {
    return this.#run("loginctl", ["--no-ask-password", ...args]);
  }

  /** Why the user's service manager cannot be reached, or undefined when it can. */
  unreachable(): string | undefined {
    const probe = this.systemctl("show", "--property=Version");
    return probe.ok ? undefined : probe.problem;
  }

  isActive(): boolean {
    return this.systemctl("is-active", unitName).stdout.trim() === "active";
  }

  isEnabled(): boolean {
    return this.systemctl("is-enabled", unitName).stdout.trim() === "enabled";
  }

  /** Whether the user's service manager starts with the machine and outlives their last session. */
  lingering(): boolean | undefined {
    const result = this.loginctl("show-user", String(this.#uid), "--property=Linger", "--value");
    if (!result.ok) return undefined;
    const value = result.stdout.trim();
    return value === "yes" ? true : value === "no" ? false : undefined;
  }

  #run(command: string, args: string[]): CommandResult {
    const result = spawnSync(command, args, {
      env: this.#env,
      encoding: "utf8",
      timeout:
        args.includes("stop") || args.includes("restart") ? (stopSeconds + 10) * 1000 : 60_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) {
      return {
        ok: false,
        stdout: "",
        problem: `${command} could not run: ${result.error.message}`,
      };
    }
    const output = (result.stderr || result.stdout).trim();
    return {
      ok: result.status === 0,
      stdout: result.stdout,
      problem: output || `${command} ${args.join(" ")} exited with code ${result.status}`,
    };
  }
}

function ownedFolder(path: string, uid: number): boolean {
  try {
    const stats = statSync(path);
    return stats.isDirectory() && stats.uid === uid;
  } catch {
    return false;
  }
}

export function unreachableMessage(problem: string): string {
  return `Cannot reach your user service manager (systemctl --user): ${problem}`;
}

function writeUnit(path: string, text: string): boolean {
  let previous: string | undefined;
  try {
    previous = readFileSync(path, "utf8");
  } catch {
    previous = undefined;
  }
  if (previous === text) {
    chmodSync(path, 0o644);
    return false;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o644 });
  chmodSync(temporary, 0o644);
  renameSync(temporary, path);
  return true;
}

function yesNo(value: boolean | undefined): string {
  return value === undefined ? "unknown" : value ? "yes" : "no";
}

export type ServiceAction = "started" | "restarted" | "left running";

export interface ApplyOptions {
  /** Whether the program the unit runs changed, so that a running server must be restarted. */
  programChanged: boolean;
  /** Called once the service is started, before the unit's lines are printed. */
  announce?: (action: ServiceAction) => void;
}

/**
 * Writes, enables and starts the unit, turns on lingering and reports. A running server is
 * restarted only when the unit's text or the program changed; otherwise it is left running.
 */
export function applyUnit(
  context: ServiceContext,
  manager: ServiceManager,
  text: string,
  { programChanged, announce }: ApplyOptions,
): number {
  const path = unitPath(context);
  const wasInstalled = existsSync(path);
  const wasActive = wasInstalled && manager.isActive();
  let changed: boolean;
  try {
    changed = writeUnit(path, text);
  } catch (error) {
    context.err(`Cannot write the unit ${path}: ${(error as Error).message}`);
    return 1;
  }
  const restart = wasActive && (changed || programChanged);
  const steps: string[][] = [
    ["daemon-reload"],
    ["enable", unitName],
    [restart ? "restart" : "start", unitName],
  ];
  for (const step of steps) {
    const result = manager.systemctl(...step);
    if (!result.ok) {
      context.err(`systemctl --user ${step.join(" ")} failed: ${result.problem}`);
      return 1;
    }
  }
  announce?.(restart ? "restarted" : wasActive ? "left running" : "started");

  let lingering = manager.lingering();
  let lingerProblem: string | undefined;
  if (lingering !== true) {
    const result = manager.loginctl("enable-linger");
    lingering = result.ok ? manager.lingering() : false;
    if (!result.ok) lingerProblem = result.problem;
  }

  context.out(`Wrote the unit to ${path}`);
  context.out(`Running: ${yesNo(manager.isActive())}`);
  context.out(`Starts with this computer: ${yesNo(lingering)}`);
  context.out(`Log: ${logCommand}`);
  if (lingering !== true) {
    context.err(
      `Warning: the server could not be set to keep running${lingerProblem ? ` (${lingerProblem})` : ""}. ` +
        "The server will start only at your first login and stop at your last logout. " +
        `A person with administrator rights can fix this with: sudo loginctl enable-linger ${context.username}`,
    );
  }
  return 0;
}

/** Installs the user unit for the context's Node and entry, as `applyUnit` does. */
export function install(context: ServiceContext): number {
  const badNode = unusableExecutable(context.nodePath);
  if (badNode !== undefined) {
    context.err(`Cannot install the user service with this Node: ${badNode}`);
    return 1;
  }
  const manager = new ServiceManager(context);
  const problem = manager.unreachable();
  if (problem !== undefined) {
    context.err(unreachableMessage(problem));
    return 1;
  }
  return applyUnit(context, manager, unitText(context), { programChanged: false });
}

const stillSignedIn =
  "This computer is still signed in to Tailscale, for guests from outside. To end that, remove the device whaleshark-guests on https://login.tailscale.com/admin/machines.";

/** Stops and removes the user unit. It leaves the data folder and the lingering setting alone. */
export function uninstall(context: ServiceContext, dataDir: string): number {
  const path = unitPath(context);
  if (!existsSync(path)) {
    context.out(`The user service is not installed: there is no ${path}`);
    return 0;
  }
  const manager = new ServiceManager(context);
  const problem = manager.unreachable();
  if (problem !== undefined) {
    context.err(unreachableMessage(problem));
    return 1;
  }
  for (const step of [
    ["stop", unitName],
    ["disable", unitName],
  ]) {
    const result = manager.systemctl(...step);
    if (!result.ok) {
      context.err(`systemctl --user ${step.join(" ")} failed: ${result.problem}`);
      return 1;
    }
  }
  try {
    unlinkSync(path);
  } catch (error) {
    context.err(`Cannot remove the unit ${path}: ${(error as Error).message}`);
    return 1;
  }
  const reload = manager.systemctl("daemon-reload");
  if (!reload.ok) {
    context.err(`systemctl --user daemon-reload failed: ${reload.problem}`);
    return 1;
  }
  context.out(`Stopped the user service and removed ${path}`);
  context.out(
    "The program folder, the data folder and the setting that keeps the server running after you log out are unchanged.",
  );
  if (holdsDevice(wayPlaces(dataDir).own)) context.out(stillSignedIn);
  return 0;
}

/**
 * Reports the user service and whether a server answers on the socket: whether, within
 * `answerMs` (2 seconds by default), it exchanges hellos and replies to `ping`. It never starts
 * anything. The exit code is 0 when a server answers, and 1 otherwise, including when the server
 * is incompatible.
 */
export async function status(
  context: ServiceContext,
  dataDir: string,
  answerMs = 2000,
): Promise<number> {
  const path = unitPath(context);
  context.out(`Installed: ${existsSync(path) ? `yes, ${path}` : "no"}`);
  context.out(`Program: ${describeProgram(path, programDir(context))}`);
  const manager = new ServiceManager(context);
  const problem = manager.unreachable();
  if (problem === undefined) {
    const enabled = manager.isEnabled();
    const lingering = manager.lingering();
    context.out(`Enabled: ${yesNo(enabled)}`);
    context.out(`Running: ${yesNo(manager.isActive())}`);
    context.out(`Starts with this computer: ${startsWithMachine(enabled, lingering)}`);
  } else {
    const unknown = `unknown, the user service manager cannot be reached (${problem})`;
    context.out(`Enabled: ${unknown}`);
    context.out(`Running: ${unknown}`);
    context.out(`Starts with this computer: ${unknown}`);
  }
  return serverStatus(
    dataDir,
    (line) => context.out(line),
    localSystem(process.platform),
    answerMs,
  );
}

export async function serverStatus(
  dataDir: string,
  out: (line: string) => void,
  system = localSystem(process.platform),
  answerMs = 2000,
) {
  const check = await checkServer(dataDir, answerMs, system);
  if (system.platform === "win32") out("Discovery file: " + endpointPath(dataDir, system.platform));
  else out("Socket: " + socketPathFor(dataDir));
  switch (check.kind) {
    case "answers":
      out("Server answers: yes");
      out(`Server version: ${check.hello.app.version}`);
      out(`Server protocol: ${check.hello.protocol}`);
      return 0;
    case "incompatible":
      out("Server answers: no, the server is incompatible");
      out(`Server version: ${check.hello.app.version}`);
      out(
        `Server protocol: ${check.hello.protocol}, and this command speaks protocol ${protocolMajor}`,
      );
      return 1;
    case "no_answer":
      out("Server answers: no");
      return 1;
  }
}

function startsWithMachine(enabled: boolean, lingering: boolean | undefined): string {
  if (lingering === false) return "no, it stops when you log out";
  if (!enabled) return "no, the service is not enabled";
  return yesNo(lingering);
}
