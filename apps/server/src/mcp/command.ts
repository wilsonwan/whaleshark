import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import type { McpDefinition } from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import { describeExit, killGraceMs, killProcessGroup } from "../agent-process.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import { programs } from "../program.ts";
import { isSystemError } from "../exit.ts";

export type Command = Extract<McpDefinition["transport"], { kind: "command" }>;

export function commandEnvironment(
  env: AgentEnvironment,
  command: Command,
  secrets: AgentEnvironment,
  system = programs,
) {
  const inherited = Object.entries(env).filter(
    ([key]) =>
      /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_.*|TZ|TMPDIR)$/.test(key) ||
      (system.windows && /^(PATH|PATHEXT|SystemRoot|ComSpec)$/i.test(key)),
  );
  return system.environment(Object.fromEntries(inherited), command.env, secrets);
}

interface Start {
  command: Command;
  env: AgentEnvironment;
  folder: string;
  server: string;
  session: string;
  processes: AgentProcessRecorder;
  log: (line: string) => void;
  output: (chunk: Buffer) => void;
  ended: (missing: boolean) => void;
}

function signal(pid: number, kind: NodeJS.Signals | 0) {
  try {
    return process.kill(-pid, kind);
  } catch {
    return false;
  }
}

export function startCommand(options: Start, system = programs) {
  const { command, env, folder, processes, log, server, session, ended } = options;
  const program =
    system.windows || command.command.startsWith("/")
      ? command.command
      : system.find(command.command, env, "agent");
  if (!program) return;
  let start;
  try {
    start = system.start(program, command.args, env);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return;
    throw error;
  }
  const child = spawn(start.command, start.args, {
    cwd: folder,
    env,
    stdio: "pipe",
    shell: false,
    detached: true,
    ...start.options,
  });
  const pid = child.pid;
  const label = "MCP server " + server + " for session " + session;
  const failed = () => ended(false);
  child.stderr.resume();
  child.stderr.on("error", failed);
  child.stdin.on("error", failed);
  child.stdout.on("error", failed).on("data", options.output).once("end", failed);
  const exited = new Promise<void>((resolve) => {
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (pid === undefined) resolve();
      ended(error.code === "ENOENT");
    });
    child.once("exit", (code, signal) => {
      log("Ended " + label + " with " + describeExit({ code, signal }));
      resolve();
      failed();
    });
  });
  child.once("spawn", () => {
    if (pid === undefined) return;
    log("Started " + label);
    try {
      processes.add(pid);
    } catch {
      killProcessGroup(pid);
      failed();
    }
  });
  return {
    input: child.stdin,
    async stop() {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (pid === undefined) return;
      signal(pid, "SIGTERM");
      const deadline = Date.now() + killGraceMs;
      while (signal(pid, 0) && Date.now() < deadline)
        await sleep(Math.min(25, deadline - Date.now()));
      if (signal(pid, 0)) killProcessGroup(pid);
      await exited;
      processes.remove(pid);
    },
  };
}
