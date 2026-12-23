import type { Platform } from "../platform";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";

export const linuxChild = { detached: true } as const;
export type Spawn = typeof nodeSpawn;

export type LimitedRun =
  | { kind: "done"; output: string; exitCode: number | null }
  | { kind: "missing" }
  | { kind: "failed"; timedOut?: true };

export interface LimitedRunOptions {
  timeoutMs: number;
  /** Counts standard output and standard error together unless stderr is ignored. */
  maxBytes: number;
  env: NodeJS.ProcessEnv;
  spawn?: Spawn;
  platform?: Platform;
  signal?: AbortSignal;
  /** Ignore stderr. On overflow, require the whole output or keep only complete lines. */
  stdout?: "complete" | "lines";
  requireCompleteOutput?: boolean;
  /** Written to standard input, which then ends. */
  input?: string;
}

export function runLimited(
  command: string,
  args: readonly string[],
  options: LimitedRunOptions,
): Promise<LimitedRun> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) return resolve({ kind: "failed" });
    let child: ChildProcess;
    try {
      child = (options.spawn ?? nodeSpawn)(command, [...args], {
        ...(options.platform?.child ?? linuxChild),
        stdio: [
          options.input === undefined ? "ignore" : "pipe",
          "pipe",
          options.stdout ? "ignore" : "pipe",
        ],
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
      options.signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    const stop = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    };
    const take = (chunk: Buffer) => {
      if (settled) return;
      const room = options.maxBytes - bytes;
      if (room > 0) chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      bytes += chunk.length;
      if (options.requireCompleteOutput || options.stdout === "complete") {
        if (bytes > options.maxBytes) abort();
      } else if (bytes >= options.maxBytes) {
        const text = Buffer.concat(chunks).toString("utf8");
        const output =
          options.stdout === "lines" ? text.slice(0, text.lastIndexOf("\n") + 1) : text;
        finish({ kind: "done", output, exitCode: null });
        stop();
      }
    };
    const abort = () => {
      finish({ kind: "failed" });
      stop();
    };
    const timer = setTimeout(() => {
      finish({ kind: "failed", timedOut: true });
      stop();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", abort);
    if (options.input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.input);
    }
    child.stdout?.on("data", take);
    if (!options.stdout) child.stderr?.on("data", take);
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      finish(error.code === "ENOENT" ? { kind: "missing" } : { kind: "failed" });
      if (options.platform?.sshMultiplexing === false) stop();
    });
    child.once("close", (exitCode) => {
      finish({ kind: "done", output: Buffer.concat(chunks).toString("utf8"), exitCode });
    });
  });
}
