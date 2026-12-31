import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { delimiter } from "node:path";
import { homedir, userInfo } from "node:os";
import { describeExit, killProcessGroup } from "./agent-process.ts";
import { programs as systemPrograms } from "./program.ts";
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
): AgentEnvironment {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !notForAgents.has(name)) kept[name] = value;
  }
  return kept;
}

export const loginShellReader: EnvironmentReader = () =>
  readLoginShellEnvironment({
    shell: userShell(process.env, () => userInfo().shell ?? undefined),
    env: process.env,
    folder: homedir(),
    clock: systemSessionClock,
  });

/** The server's own environment without the variables of `notForAgents`, for tests. */
export const serverEnvironmentReader: EnvironmentReader = () =>
  Promise.resolve(withoutInherited(process.env));

export interface AgentEnvironmentsOptions {
  read: EnvironmentReader;
  fallback: () => NodeJS.ProcessEnv;
  clock: SessionClock;
  log: (line: string) => void;
  /** Searched after every folder of the environment's own `PATH`. It need not exist. */
  programs?: string;
}

/**
 * A read that succeeds is kept for the life of the object. One that fails is logged once and
 * gives the fallback, and the next read waits for 60 seconds after it. `get` never rejects, and
 * calls that overlap share one read.
 */
export class AgentEnvironments {
  #options: AgentEnvironmentsOptions;
  #kept: AgentEnvironment | undefined;
  #reading: Promise<AgentEnvironment> | undefined;
  #failedAt: number | undefined;

  constructor(options: AgentEnvironmentsOptions) {
    this.#options = options;
  }

  #fallback() {
    const env = withoutInherited(this.#options.fallback());
    const service =
      /^(?:INVOCATION_ID|NOTIFY_SOCKET|JOURNAL_STREAM|LISTEN_FDS|LISTEN_PID|LISTEN_FDNAMES)$/;
    const privateName =
      /^WHALESHARK_|(?:TOKEN|PASSWORD|PASSWD|PASSPHRASE|SECRET|API_KEY|SESSION_ID)/i;
    return Object.fromEntries(
      Object.entries(env).filter(([name]) => !service.test(name) && !privateName.test(name)),
    );
  }

  async get(): Promise<AgentEnvironment> {
    const environment = await this.#current();
    const { programs } = this.#options;
    const PATH = systemPrograms.variable(environment, "PATH");
    if (!programs || !PATH || PATH.split(delimiter).includes(programs)) return environment;
    return systemPrograms.environment(environment, { PATH: PATH + delimiter + programs });
  }

  #current(): Promise<AgentEnvironment> {
    if (this.#kept !== undefined) return Promise.resolve(this.#kept);
    if (this.#reading !== undefined) return this.#reading;
    if (
      this.#failedAt !== undefined &&
      isWithin(this.#options.clock, this.#failedAt, retryAfterMs)
    ) {
      return Promise.resolve(this.#fallback());
    }
    this.#reading = this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #read(): Promise<AgentEnvironment> {
    try {
      this.#kept = withoutInherited(await this.#options.read());
      return this.#kept;
    } catch (error) {
      this.#failedAt = this.#options.clock.now();
      const reason = error instanceof Error ? error.message : String(error);
      this.#options.log(
        `Cannot read the environment of the login shell, so agents start with the server's own: ${reason}`,
      );
      return this.#fallback();
    }
  }
}
