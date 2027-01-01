import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { delimiter, win32 } from "node:path";
import { homedir, userInfo } from "node:os";
import { describeExit, killProcessGroup } from "./agent-process.ts";
import { hostPathKey } from "@whaleshark/protocol";
import { z } from "zod";
import { localWindowsFolder } from "./agent-program.ts";
import { programs as systemPrograms, type Programs } from "./program.ts";
import { phoneVariable } from "./attach.ts";
import { agentVariable } from "./agent-programs.ts";
import { terminalLaunchVariable, terminalVariable } from "./terminals/host-protocol.ts";
import { osReason } from "./exit.ts";
import { isWithin, systemSessionClock, type SessionClock } from "./timeline.ts";

export type AgentEnvironment = Readonly<Record<string, string>>;

/** Reads the environment that agents start with. It rejects with a reason for people. */
export type EnvironmentReader = () => Promise<AgentEnvironment>;

/** Variables Claude Code sets for the programs it starts, as Claude Code 2.1.345 does. */
export const inheritedAgentVariables: readonly string[] = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_TASK_LIST_ID",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_PROJECT_DIR",
  "CLAUDE_ENV_FILE",
];

const notForAgents = new Set([
  ...inheritedAgentVariables,
  phoneVariable,
  agentVariable,
  terminalVariable,
  terminalLaunchVariable,
]);

const readLimitMs = 10_000;
const retryAfterMs = 60_000;
const registryCacheMs = 60_000;
const maxOutputBytes = 4 * 1024 * 1024;

/** The user's shell: `SHELL` when set, else the account's shell, else `/bin/sh`. */
export function userShell(env: NodeJS.ProcessEnv, accountShell: () => string | undefined): string {
  if (env.SHELL) return env.SHELL;
  try {
    return accountShell() || "/bin/sh";
  } catch {
    return "/bin/sh";
  }
}

export interface LoginShellOptions {
  shell: string;
  env: NodeJS.ProcessEnv;
  folder: string;
  clock: SessionClock;
  /** How long the shell has, 10 seconds unless given. */
  timeoutMs?: number;
}

/**
 * Runs the shell as a login shell with no terminal and no input, and reads the environment it
 * ends up with, without the variables of `notForAgents`. Whatever the shell's start
 * files print before it is ignored, and values keep their line breaks. It rejects with a reason
 * for people that holds no environment value and no command line.
 */
export function readLoginShellEnvironment(options: LoginShellOptions): Promise<AgentEnvironment> {
  const { clock, timeoutMs = readLimitMs } = options;
  const marker = `whaleshark-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    const child = spawn(options.shell, ["-l", "-c", `printf '%s' ${marker}; exec env -0`], {
      cwd: options.folder,
      env: options.env,
      detached: true,
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    const killGroup = () => {
      killProcessGroup(child.pid as number);
    };
    const timer = clock.setTimeout(() => {
      fail("the login shell did not finish within 10 seconds", true);
    }, timeoutMs);
    const fail = (reason: string, kill: boolean) => {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timer);
      if (kill && child.pid !== undefined) killGroup();
      reject(new Error(reason));
    };
    child.once("error", (error) => {
      fail(`the login shell could not be started: ${osReason(error)}`, false);
    });
    child.stdout.on("error", () => fail("the login shell's output could not be read", true));
    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > maxOutputBytes) fail("the login shell printed more than 4 MiB", true);
      else chunks.push(chunk);
    });
    child.once("exit", (code, signal) => {
      exit = { code, signal };
    });
    child.once("close", () => {
      if (settled) return;
      if (exit === undefined || exit.code !== 0) {
        fail(
          `the login shell exited with ${describeExit(exit ?? { code: null, signal: null })}`,
          false,
        );
        return;
      }
      const environment = parseEnvironment(Buffer.concat(chunks).toString("utf8"), marker);
      if (environment === undefined) {
        fail("the login shell's output could not be read", false);
        return;
      }
      settled = true;
      clock.clearTimeout(timer);
      resolve(withoutInherited(environment));
    });
  });
}

function parseEnvironment(output: string, marker: string): Record<string, string> | undefined {
  const start = output.indexOf(marker);
  if (start === -1) return undefined;
  const entries = output.slice(start + marker.length).split("\0");
  entries.pop();
  const environment: Record<string, string> = {};
  for (const entry of entries) {
    const equals = entry.indexOf("=");
    if (equals > 0) environment[entry.slice(0, equals)] = entry.slice(equals + 1);
  }
  return environment;
}

function withoutInherited(
  environment: Readonly<Record<string, string | undefined>>,
  system = systemPrograms,
): AgentEnvironment {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !notForAgents.has(system.windows ? name.toUpperCase() : name))
      kept[name] = value;
  }
  return kept;
}

const registryScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Read-Path($root, $subkey) {
  $key = $null
  try {
    $key = $root.OpenSubKey($subkey)
    if ($null -eq $key) { return $null }
    $value = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
    if ($null -eq $value) { return $null }
    return @{ kind = $key.GetValueKind('Path').ToString(); value = $value }
  } catch {
    return $false
  } finally {
    if ($null -ne $key) { $key.Dispose() }
  }
}
$machine = Read-Path ([Microsoft.Win32.Registry]::LocalMachine) 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
$user = Read-Path ([Microsoft.Win32.Registry]::CurrentUser) 'Environment'
ConvertTo-Json -Compress -InputObject @($machine, $user)
`;

const registryValue = z.union([
  z.null(),
  z.literal(false),
  z.object({ kind: z.string(), value: z.unknown() }),
]);
const registryPaths = z.tuple([registryValue, registryValue]);

async function readRegistry(system: Programs, env: AgentEnvironment) {
  const root = system.variable(env, "SystemRoot");
  if (!localWindowsFolder(root)) throw new Error("Missing Windows folder");
  const file = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const start = system.start(
    file,
    ["-NoProfile", "-NonInteractive", "-Command", registryScript],
    system.environment(env, { PATHEXT: ".EXE" }),
  );
  const output = await new Promise<string>((resolve, reject) => {
    execFile(
      start.command,
      start.args,
      {
        env,
        ...start.options,
        shell: false,
        timeout: 3000,
        killSignal: "SIGKILL",
        maxBuffer: 512 * 1024,
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
  return registryPaths.parse(JSON.parse(output));
}

class RegistryFailure extends Error {
  readonly paths: string[];

  constructor(source: string, paths: string[] = []) {
    super(`Cannot read the ${source} Path from the Windows registry. Using the remaining folders.`);
    this.paths = paths;
  }
}

function windowsEnvironment(
  system: Programs,
  env: AgentEnvironment,
  paths: string[],
  programs?: string,
) {
  const folders = new Map<string, string>();
  for (const path of [...paths, system.variable(env, "PATH") ?? ""]) {
    const PATH = path.replace(
      /%([^%;]+)%/g,
      (match, name: string) => system.variable(env, name) ?? match,
    );
    for (const folder of system.folders({ PATH })) {
      if (!localWindowsFolder(folder)) continue;
      const key = hostPathKey(folder);
      if (!folders.has(key)) folders.set(key, folder);
    }
  }
  if (localWindowsFolder(programs)) {
    const key = hostPathKey(programs);
    const first = folders.get(key) ?? programs;
    folders.delete(key);
    folders.set(key, first);
  }
  return system.environment(env, { PATH: [...folders.values()].join(";") });
}

export type RegistryReader = typeof readRegistry;

export function environmentReader({
  system = systemPrograms,
  env = process.env,
  home = homedir,
  clock = systemSessionClock,
  registry = readRegistry,
}: {
  system?: Programs;
  env?: NodeJS.ProcessEnv;
  home?: () => string;
  clock?: SessionClock;
  registry?: RegistryReader;
} = {}): EnvironmentReader {
  if (!system.windows)
    return () =>
      readLoginShellEnvironment({
        shell: userShell(env, () => userInfo().shell ?? undefined),
        env,
        folder: home(),
        clock,
      });
  return async () => {
    const inherited = withoutInherited(system.environment(env), system);
    let values;
    try {
      values = await registry(system, inherited);
    } catch {
      throw new RegistryFailure("machine and user");
    }
    const paths = values.flatMap((row) =>
      row && (row.kind === "String" || row.kind === "ExpandString") && typeof row.value === "string"
        ? [row.value]
        : [],
    );
    if (values.includes(false)) {
      const failed = ["machine", "user"].filter((_, index) => values[index] === false);
      throw new RegistryFailure(failed.join(" and "), paths);
    }
    return windowsEnvironment(system, inherited, paths);
  };
}

export const loginShellReader = environmentReader();

/** The server's own environment without the variables of `notForAgents`, for tests. */
export const serverEnvironmentReader: EnvironmentReader = () =>
  Promise.resolve(withoutInherited(process.env));

export interface AgentEnvironmentsOptions {
  system?: Programs;
  read: EnvironmentReader;
  fallback: () => NodeJS.ProcessEnv;
  clock: SessionClock;
  log: (line: string) => void;
  /** Searched after every folder of the environment's own `PATH`. It need not exist. */
  programs?: string;
}

type CachedRead =
  | { at: number; environment: AgentEnvironment }
  | { at: number; remaining: string[] };

/**
 * Successful login shell reads last for the life of the object. Windows checks refresh the
 * registry. Other Windows reads and failures are cached for 60 seconds. Overlapping calls
 * share one read and `get` never rejects.
 */
export class AgentEnvironments {
  readonly #options: AgentEnvironmentsOptions;
  readonly #system: Programs;
  #cached: CachedRead | undefined;
  #reading: Promise<AgentEnvironment> | undefined;

  constructor(options: AgentEnvironmentsOptions) {
    this.#options = options;
    this.#system = options.system ?? systemPrograms;
  }

  #fallback(paths: string[]) {
    const env = withoutInherited(this.#options.fallback(), this.#system);
    const service =
      /^(?:INVOCATION_ID|NOTIFY_SOCKET|JOURNAL_STREAM|LISTEN_FDS|LISTEN_PID|LISTEN_FDNAMES)$/;
    const privateName =
      /^WHALESHARK_|(?:TOKEN|PASSWORD|PASSWD|PASSPHRASE|SECRET|API_KEY|SESSION_ID)/i;
    const filtered = Object.fromEntries(
      Object.entries(env).filter(
        ([name]) =>
          !service.test(this.#system.windows ? name.toUpperCase() : name) &&
          !privateName.test(name),
      ),
    );
    return this.#withPrograms(filtered, paths);
  }

  get usingFallback() {
    return this.#cached !== undefined && "remaining" in this.#cached;
  }

  async afterInstall() {
    if (!this.#system.windows) return;
    await this.#reading;
    this.#cached = undefined;
  }

  #withPrograms(environment: AgentEnvironment, paths: string[] = []) {
    const { programs } = this.#options;
    if (this.#system.windows) return windowsEnvironment(this.#system, environment, paths, programs);
    const PATH = this.#system.variable(environment, "PATH");
    if (!programs || !PATH || PATH.split(delimiter).includes(programs)) return environment;
    return this.#system.environment(environment, { PATH: PATH + delimiter + programs });
  }

  get(reason?: "check"): Promise<AgentEnvironment> {
    if (this.#reading) return this.#reading;
    const cached = this.#cached;
    if (cached) {
      const { clock } = this.#options;
      if ("remaining" in cached) {
        if (isWithin(clock, cached.at, retryAfterMs))
          return Promise.resolve(this.#fallback(cached.remaining));
      } else if (
        !this.#system.windows ||
        (reason !== "check" && isWithin(clock, cached.at, registryCacheMs))
      ) {
        return Promise.resolve(cached.environment);
      }
    }
    this.#reading = this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #read(): Promise<AgentEnvironment> {
    const { read, clock, log } = this.#options;
    try {
      const environment = this.#withPrograms(withoutInherited(await read(), this.#system));
      this.#cached = { environment, at: clock.now() };
      return environment;
    } catch (error) {
      const remaining = error instanceof RegistryFailure ? error.paths : [];
      this.#cached = { remaining, at: clock.now() };
      if (this.#system.windows) {
        const failure =
          error instanceof RegistryFailure ? error : new RegistryFailure("machine and user");
        log(failure.message);
      } else {
        const reason = error instanceof Error ? error.message : String(error);
        log(
          `Cannot read the environment of the login shell, so agents start with the server's own: ${reason}`,
        );
      }
      return this.#fallback(remaining);
    }
  }
}
