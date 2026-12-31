import { startTree, type ProgramTree } from "../program-tree.ts";
import type { McpDefinition } from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import { describeExit } from "../agent-process.ts";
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

export function startCommand(options: Start, system = programs) {
  const { command, env, folder, processes, log, server, session, ended } = options;
  const program =
    system.windows || command.command.startsWith("/")
      ? command.command
      : system.find(command.command, env, "agent");
  if (!program) return;
  let tree: ProgramTree;
  try {
    const start = system.start(program, command.args, env, folder);
    tree = startTree(
      system,
      start,
      {
        cwd: folder,
        env,
        stdio: "pipe",
        shell: false,
        detached: true,
      },
      { log, onExit: "stop" },
    );
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return;
    throw error;
  }
  const { child } = tree;
  const input = child.stdin!;
  const pid = child.pid;
  const label = "MCP server " + server + " for session " + session;
  let notified = false;
  let recorded = false;
  let stopping: Promise<void> | undefined;
  const exited = new Promise<void>((resolve) => {
    if (tree.windows) child.once("close", () => resolve());
    child.on("error", (error: NodeJS.ErrnoException) => {
      resolve();
      failed(error.code === "ENOENT");
    });
    child.once("exit", (code, signal) => {
      log("Ended " + label + " with " + describeExit({ code, signal }));
      resolve();
      failed();
    });
  });
  function failed(missing = false) {
    if (notified) return;
    notified = true;
    ended(missing);
    if (system.windows) void stop();
  }
  child.stderr!.resume();
  child.stderr!.on("error", () => failed());
  input.on("error", () => failed());
  child
    .stdout!.on("error", () => failed())
    .on("data", options.output)
    .once("end", () => failed());
  child.once("spawn", () => {
    if (pid === undefined) return;
    log("Started " + label);
    try {
      processes.add(pid, undefined, tree);
      recorded = true;
    } catch {
      tree.force();
      failed();
    }
  });
  async function close() {
    if (!system.windows) input.destroy();
    child.stdout!.destroy();
    child.stderr!.destroy();
    if (pid === undefined) return;
    await tree.stop();
    await exited;
    if (recorded || !system.windows) processes.remove(pid, tree);
  }
  function stop() {
    return (stopping ??= close());
  }
  return { input, stop };
}
