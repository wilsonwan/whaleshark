import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentEnvironment } from "../agent-environment.ts";
import { isSystemError, osReason } from "../exit.ts";
import { findProgram } from "../terminals/launch.ts";

/** Reaches the user's service manager. */
export interface ScopeStarter {
  /** The path of `systemd-run`. `systemctl` is taken from beside it. */
  systemdRun: string;
  /** The server's own environment, which knows where the service manager is. */
  env: NodeJS.ProcessEnv;
  /** The value of `MemoryMax=`. Half of the computer's memory when absent. */
  memoryMax?: string;
}

interface Script {
  shell: string;
  script: string;
  env: AgentEnvironment;
}

const cgroupRoot = "/sys/fs/cgroup";
const maxReport = 8 * 1024;
const commandTimeoutMs = 5000;
const settleMs = 2000;
const managerVariables = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];

/**
 * The first systemd whose `systemd-run` knows `--expand-environment=`. The ones before it leave
 * the command of a scope as it is.
 */
const expandsSince = 254;

/** The major version in the output of `systemd-run --version`, such as `systemd 259 (259.9)`. */
export function systemdVersion(output: string): number | undefined {
  const version = /^systemd (\d+)/.exec(output)?.[1];
  return version === undefined ? undefined : Number(version);
}

/** The folder of the unit's control group, from a line of `/proc/<pid>/cgroup`, or undefined. */
export function scopeFolder(line: string, unit: string): string | undefined {
  const path = /^0::(\/.*)$/.exec(line)?.[1];
  if (!path?.endsWith(`/${unit}.scope`) || path.split("/").includes("..")) return undefined;
  return join(cgroupRoot, path);
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  return new Promise<string | undefined>((resolve) => {
    execFile(command, args, { env, signal, timeout: commandTimeoutMs }, (error, stdout) =>
      resolve(error ? undefined : stdout),
    );
  });
}

/**
 * One script in a transient scope of the user's service manager. `systemd-run` enters the scope
 * and becomes a small shell, which reports its control group on file descriptor 3 and then becomes
 * the script's shell. So the child is the script, and without a report the script has not run.
 */
export class ScriptScope {
  readonly command: string;
  readonly args: string[];
  readonly env: AgentEnvironment;
  readonly #unit: string;
  readonly #starter: ScopeStarter;
  readonly #log: (line: string) => void;
  #report = "";
  #folder: string | undefined;
  #started = false;
  #unread = false;
  #killed = false;

  static async prepare(
    starter: ScopeStarter,
    script: Script,
    log: (line: string) => void,
  ): Promise<ScriptScope> {
    const output = await run(starter.systemdRun, ["--version"], starter.env);
    return new ScriptScope(starter, script, systemdVersion(output ?? ""), log);
  }

  private constructor(
    starter: ScopeStarter,
    { shell, script, env }: Script,
    version: number | undefined,
    log: (line: string) => void,
  ) {
    this.#starter = starter;
    this.#log = log;
    this.#unit = `whaleshark-script-${randomBytes(8).toString("hex")}`;
    const added = managerVariables.filter(
      (name) => env[name] === undefined && starter.env[name] !== undefined,
    );
    this.command = starter.systemdRun;
    this.env = {
      ...env,
      ...Object.fromEntries(added.map((name) => [name, starter.env[name] ?? ""])),
    };
    this.args = [
      "--user",
      "--scope",
      "--quiet",
      ...(version !== undefined && version < expandsSince ? [] : ["--expand-environment=no"]),
      `--unit=${this.#unit}`,
      "--description=Script of a Whaleshark automation",
      "-p",
      `MemoryMax=${starter.memoryMax ?? "50%"}`,
      "-p",
      "MemorySwapMax=0",
      "-p",
      "RuntimeMaxSec=90",
      ...launcherShell(starter.env.PATH),
      "-c",
      reporterScript(added, env.INVOCATION_ID !== undefined),
      shell,
      script,
      env.INVOCATION_ID ?? "",
    ];
  }

  /**
   * Whether the script was started, or undefined when the report could not be read. It is final
   * once the pipe given to `listen` has closed.
   */
  get started(): boolean | undefined {
    return this.#started || (this.#unread ? undefined : false);
  }

  listen(pipe: Readable): void {
    pipe.on("error", () => (this.#unread = true));
    pipe.on("data", (chunk: Buffer) => {
      if (this.#started || this.#report.length > maxReport) return;
      this.#report += chunk.toString("utf8");
      const end = this.#report.indexOf("\n");
      if (end === -1) return;
      this.#started = true;
      this.#folder = scopeFolder(this.#report.slice(0, end), this.#unit);
      if (this.#killed) this.kill();
    });
  }

  /** Ends everything in the scope, now or as soon as the report says where it is. */
  kill(): void {
    this.#killed = true;
    if (this.#folder === undefined) return;
    try {
      const file = openSync(join(this.#folder, "cgroup.kill"), constants.O_WRONLY);
      try {
        writeSync(file, "1");
      } finally {
        closeSync(file);
      }
    } catch (error) {
      if (isSystemError(error) && ["ENOENT", "ENODEV"].includes(error.code)) return;
      this.#log(`cannot end what the script left in its scope: ${osReason(error)}`);
    }
  }

  /**
   * Waits until the scope has ended, and says whether that was for memory. A scope that failed
   * stays known to systemd until it is forgotten here.
   */
  async endedForMemory(signal: AbortSignal): Promise<boolean> {
    const { systemdRun, env } = this.#starter;
    const systemctl = join(dirname(systemdRun), "systemctl");
    const unit = `${this.#unit}.scope`;
    const deadline = performance.now() + settleMs;
    for (;;) {
      const shown = await run(
        systemctl,
        ["--user", "show", "--property=ActiveState,Result", unit],
        env,
        signal,
      );
      if (shown === undefined) return false;
      const lines = shown.split("\n");
      if (lines.includes("ActiveState=failed")) {
        await run(systemctl, ["--user", "reset-failed", unit], env);
        return lines.includes("Result=oom-kill");
      }
      if (lines.includes("ActiveState=inactive") || performance.now() > deadline) return false;
      await sleep(20);
    }
  }
}

/**
 * Bash is preferred because Debian's `sh` drops the variables whose names it cannot use, such as
 * exported functions. `-p` keeps bash from reading `BASH_ENV`, which is for the script.
 */
export function launcherShell(path: string | undefined): [string, ...string[]] {
  const bash = findProgram("bash", path);
  return bash === undefined ? ["/bin/sh"] : [bash, "--norc", "-p"];
}

/** `systemd-run` gives the command an `INVOCATION_ID` of its own, so the script's is put back. */
function reporterScript(added: string[], hasInvocationId: boolean): string {
  const unwanted = hasInvocationId ? added : ["INVOCATION_ID", ...added];
  return [
    'command -v "$0" >/dev/null',
    "read -r whaleshark_scope </proc/self/cgroup",
    `printf '%s\n' "$whaleshark_scope" >&3`,
    "exec 3>&-",
    ...(hasInvocationId ? ['export INVOCATION_ID="$2"'] : []),
    ...(unwanted.length > 0 ? [`unset ${unwanted.join(" ")}`] : []),
    'exec "$0" -c "$1"',
  ].join(" && ");
}
