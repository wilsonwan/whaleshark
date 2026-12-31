import { execFile, type ExecFileOptions } from "node:child_process";
import type { Programs } from "./program.ts";
import { startTree, type ProgramTree } from "./program-tree.ts";
import { systemSessionClock } from "./timeline.ts";

type Options = Pick<
  ExecFileOptions,
  "cwd" | "env" | "signal" | "timeout" | "killSignal" | "maxBuffer"
>;
type Failure = Error & { code?: number | string | null };

export function execProgram(
  system: Programs,
  start: ReturnType<Programs["start"]>,
  options: Options,
  done: (error: Failure | null, stdout: string, stderr: string) => void,
) {
  if (!system.windows) {
    execFile(start.command, start.args, { ...options, ...start.options }, done);
    return;
  }

  const { maxBuffer = 1024 * 1024, timeout, signal } = options;
  const aborted = () => Object.assign(new Error("Program cancelled."), { code: "ABORT_ERR" });
  if (signal?.aborted) return done(aborted(), "", "");
  let tree: ProgramTree;
  try {
    tree = startTree(system, start, options, { onExit: "force" });
  } catch (error) {
    done(error instanceof Error ? error : new Error("Cannot start the program."), "", "");
    return;
  }
  const { child } = tree;
  const clock = system.trees?.clock ?? systemSessionClock;
  let failure: Failure | undefined;
  const stop = (error: Failure) => {
    failure ??= error;
    tree.force();
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  const abort = () => stop(aborted());
  signal?.addEventListener("abort", abort, { once: true });
  const timer = timeout
    ? clock.setTimeout(() => stop(new Error("Program timed out.")), timeout)
    : undefined;
  child.on("error", stop);
  function collect(stream: typeof child.stdout) {
    const chunks: Buffer[] = [];
    let size = 0;
    stream?.on("error", stop).on("data", (chunk: Buffer) => {
      if (failure) return;
      size += chunk.length;
      if (size <= maxBuffer) chunks.push(chunk);
      else
        stop(
          Object.assign(new Error("Program output exceeded its limit."), {
            code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
          }),
        );
    });
    return () => Buffer.concat(chunks).toString("utf8");
  }
  const stdout = collect(child.stdout);
  const stderr = collect(child.stderr);
  child.once("close", (code) => {
    signal?.removeEventListener("abort", abort);
    clock.clearTimeout(timer);
    if (code !== 0) failure ??= Object.assign(new Error("The program failed."), { code });
    done(failure ?? null, stdout(), stderr());
  });
}
