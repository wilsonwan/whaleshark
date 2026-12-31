import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import type { McpDefinition } from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import { describeExit, killGraceMs, killProcessGroup } from "../agent-process.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import { programs } from "../program.ts";
import { findOnPath } from "../agent-program.ts";

export type Command = Extract<McpDefinition["transport"], { kind: "command" }>;

export function commandEnvironment(
  env: AgentEnvironment,
  command: Command,
  secrets: AgentEnvironment,
) {
  const inherited = Object.entries(env).filter(
    ([key]) =>
      /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_.*|TZ|TMPDIR)$/.test(key) ||
      (programs.windows && /^PATH(?:EXT)?$/i.test(key)),
  );
  return programs.environment(Object.fromEntries(inherited), command.env, secrets);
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

export function startCommand(options: Start) {
  const { command, env, folder, processes, log, server, session, ended } = options;
  const program =
    !programs.windows && command.command.startsWith("/")
      ? command.command
      : findOnPath(command.command, env);
  if (!program) return;
  const child = spawn(program, command.args, {
    cwd: folder,
    env,
    stdio: "pipe",
    shell: false,
    detached: true,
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
