import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";

export type Spawn = typeof nodeSpawn;

export type LimitedRun =
  | { kind: "done"; output: string; exitCode: number | null }
  | { kind: "missing" }
  | { kind: "failed" };

export interface LimitedRunOptions {
  timeoutMs: number;
  /** Counts standard output and standard error together. */
  maxBytes: number;
  env: NodeJS.ProcessEnv;
  spawn?: Spawn;
}

export function runLimited(
  command: string,
  args: readonly string[],
  options: LimitedRunOptions,
): Promise<LimitedRun> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = (options.spawn ?? nodeSpawn)(command, [...args], {
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: options.env,
      });
    } catch {
      resolve({ kind: "failed" });
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (result: LimitedRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const stop = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.kill("SIGKILL");
    };
    const take = (chunk: Buffer) => {
      if (settled) return;
      const room = options.maxBytes - bytes;
      if (room > 0) chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      bytes += chunk.length;
      if (bytes >= options.maxBytes) {
        stop();
        finish({ kind: "done", output: Buffer.concat(chunks).toString("utf8"), exitCode: null });
      }
    };
    const timer = setTimeout(() => {
      stop();
      finish({ kind: "failed" });
    }, options.timeoutMs);
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.once("error", (error: NodeJS.ErrnoException) => {
      finish(error.code === "ENOENT" ? { kind: "missing" } : { kind: "failed" });
    });
    child.once("close", (exitCode) => {
      finish({ kind: "done", output: Buffer.concat(chunks).toString("utf8"), exitCode });
    });
  });
}
