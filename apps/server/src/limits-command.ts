import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { killGraceMs, killProcessGroup } from "./agent-process.ts";
import { programs } from "./program.ts";
import { limitsExchange, type LimitsExchange } from "./limits-exchange.ts";

const maxStdout = 256 * 1024;
const failed = "Could not read the plan limits.";

async function waitForGroup(pid: number) {
  const deadline = Date.now() + killGraceMs;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch {
      return;
    }
    if (Date.now() >= deadline) throw new Error(failed);
    await wait(10);
  }
}

export async function limitsCommand(
  command: string,
  args: readonly string[],
  signal: AbortSignal,
  prefix: string,
  environment: (folder: string) => NodeJS.ProcessEnv,
  stderrEncoding: "utf-8" | "bytes",
  exchange?: LimitsExchange,
  system = programs,
) {
  signal.throwIfAborted();
  const folder = await mkdtemp(join(tmpdir(), prefix));
  try {
    signal.throwIfAborted();
    const env = environment(folder);
    const start = system.start(command, args, env);
    const child = spawn(start.command, start.args, {
      cwd: folder,
      detached: true,
      stdio: [exchange ? "pipe" : "ignore", "pipe", "pipe"],
      env,
      ...start.options,
    });
    const chunks: Buffer[] = [];
    let stdout = 0;
    let stderr = 0;
    const diagnostics: Buffer[] = [];
    let invalid = false;
    const kill = () => {
      if (child.pid !== undefined) killProcessGroup(child.pid);
    };
    const stop = () => {
      invalid = true;
      child.stdin?.destroy();
      kill();
    };
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", stop);
    child.once("exit", kill);
    let conversation: ReturnType<typeof limitsExchange> | undefined;
    if (exchange && child.stdin) {
      child.stdin.on("error", stop);
      try {
        conversation = limitsExchange(exchange, child.stdin, maxStdout);
      } catch {
        stop();
      }
    }
    if (conversation)
      child.stdout!.once("end", () => {
        if (!child.stdin?.writableEnded) stop();
      });
    child.stdout!.on("error", stop).on("data", (chunk: Buffer) => {
      stdout += chunk.length;
      if (invalid) return;
      if (stdout > maxStdout) stop();
      else if (conversation) {
        try {
          conversation.receive(chunk);
        } catch {
          stop();
        }
      } else chunks.push(chunk);
    });
    child.stderr!.on("error", stop).on("data", (chunk: Buffer) => {
      stderr += chunk.length;
      if (stderr > 64 * 1024) stop();
      else if (stderrEncoding === "utf-8") diagnostics.push(chunk);
    });
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    signal.removeEventListener("abort", stop);
    if (child.pid !== undefined) await waitForGroup(child.pid);
    if (signal.aborted || invalid || code !== 0) throw new Error(failed);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    if (diagnostics.length) decoder.decode(Buffer.concat(diagnostics));
    return conversation ? conversation.finish() : decoder.decode(Buffer.concat(chunks));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
