import { execFile, spawn, type ExecFileOptions } from "node:child_process";
import type { Programs } from "./program.ts";

type Options = Pick<
  ExecFileOptions,
  "cwd" | "env" | "signal" | "timeout" | "killSignal" | "maxBuffer"
>;
type Failure = Error & { code?: number | string | null };

export function execProgram(
  start: ReturnType<Programs["start"]>,
  options: Options,
  done: (error: Failure | null, stdout: string, stderr: string) => void,
) {
  if (!start.options.argv0) {
    execFile(start.command, start.args, { ...options, ...start.options }, done);
    return;
  }

  // execFile does not forward argv0. With verbatim arguments, a path to cmd.exe
  // containing spaces needs the quotes in argv0, just as the batch line does.
  const { maxBuffer = 1024 * 1024, ...settings } = options;
  const child = spawn(start.command, start.args, { ...settings, ...start.options });
  let failure: Failure | undefined;
  child.on("error", (error) => {
    failure ??= error;
  });
  function collect(stream: typeof child.stdout) {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      if (failure) return;
      size += chunk.length;
      if (size <= maxBuffer) chunks.push(chunk);
      else {
        failure = new Error("Program output exceeded its limit.");
        child.kill(settings.killSignal);
      }
    });
    return () => Buffer.concat(chunks).toString("utf8");
  }
  const stdout = collect(child.stdout);
  const stderr = collect(child.stderr);
  child.once("close", (code) => {
    if (code !== 0) failure ??= Object.assign(new Error("The program failed."), { code });
    done(failure ?? null, stdout(), stderr());
  });
}
