import type { AgentEnvironment } from "./agent-environment.ts";
import { MethodError } from "./method-error.ts";
import { programs, type Programs } from "./program.ts";
import { startTree, type ProgramTree } from "./program-tree.ts";
import type { SessionClock } from "./timeline.ts";

export type Version = readonly [number, number, number];

export const minimumVersions: {
  readonly claudecode: Version;
  readonly codex: Version;
  readonly antigravity: Version;
  readonly pi: Version;
  readonly opencode: Version;
  readonly grok: Version;
  readonly copilot: Version;
} = {
  claudecode: [2, 1, 341],
  codex: [0, 177, 1],
  antigravity: [1, 5, 29],
  pi: [1, 10, 0],
  opencode: [2, 5, 1],
  grok: [2, 0, 13],
  copilot: [1, 0, 125],
};

const readLimitMs = 10_000;
const maxOutputBytes = 64 * 1024;

/** The first `X.Y.Z` in the text, each part up to 9 digits. */
export function parseVersion(text: string): Version | undefined {
  const match = /(?<!\d)(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?!\d)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. */
export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function formatVersion(version: Version): string {
  return version.join(".");
}

export interface ProgramRunOptions {
  system?: Programs;
  command: string;
  args: readonly string[];
  env: AgentEnvironment;
  cwd: string;
  clock: SessionClock;
  timeoutMs?: number;
  /** Ends the program's process group with `SIGKILL` when aborted. */
  signal?: AbortSignal;
}

/** What a program that ended wrote to stdout, at most 64 KiB of it. */
export interface ProgramOutput {
  code: number | null;
  stdout: string;
}

/**
 * Runs the program and gives its exit code and stdout. It gives undefined when
 * the program cannot be started, or does not finish in time or before the signal is aborted, in
 * which case its process group gets `SIGKILL`. It rejects for an unsupported working folder.
 */
export async function runProgram(options: ProgramRunOptions): Promise<ProgramOutput | undefined> {
  const result = await run(options, "stdout");
  return result && { code: result.code, stdout: result.text };
}

/**
 * Runs the program as `runProgram` does, with what it prints discarded by the system and never read.
 * It gives undefined also when a signal ended the program.
 */
export async function readExitCode(options: ProgramRunOptions): Promise<number | undefined> {
  return (await run(options, "ignore"))?.code ?? undefined;
}

export async function removedOrAbsent(options: ProgramRunOptions, notFound: string) {
  const result = await run(options, "stderr");
  return (
    result?.code === 0 ||
    (result?.code === 1 && (result.text === notFound || result.text === notFound + "\n"))
  );
}

interface RunResult {
  code: number | null;
  text: string;
}

function run(
  options: ProgramRunOptions,
  output: "stdout" | "ignore" | "stderr",
): Promise<RunResult | undefined> {
  const { clock, timeoutMs = readLimitMs, signal } = options;
  return new Promise((resolve, reject) => {
    let settled = false;
    let tree: ProgramTree | undefined;
    const settle = (output: RunResult | undefined, error?: MethodError) => {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      if (error) reject(error);
      else resolve(output);
    };
    const end = () => {
      tree?.force();
      settle(undefined);
    };
    const timer = clock.setTimeout(end, timeoutMs);
    if (signal?.aborted) {
      end();
      return;
    }
    signal?.addEventListener("abort", end, { once: true });
    try {
      const system = options.system ?? programs;
      const start = system.start(options.command, options.args, options.env, options.cwd);
      tree = startTree(
        system,
        start,
        {
          cwd: options.cwd,
          env: options.env,
          detached: true,
          shell: false,
          stdio: [
            "ignore",
            output === "stdout" ? "pipe" : "ignore",
            output === "stderr" ? "pipe" : "ignore",
          ],
        },
        { onExit: "force" },
      );
    } catch (error) {
      settle(undefined, error instanceof MethodError ? error : undefined);
      return;
    }
    const { child } = tree;
    let captured: Buffer | undefined;
    let bytes = 0;
    (output === "stderr" ? child.stderr : child.stdout)?.on("data", (chunk: Buffer) => {
      captured ??= Buffer.alloc(maxOutputBytes);
      bytes += chunk.copy(captured, bytes);
    });
    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});
    child.once("error", () => settle(undefined));
    child.once("close", (code) => {
      settle({ code, text: captured?.toString("utf8", 0, bytes) ?? "" });
    });
  });
}

/**
 * Runs the program with `--version` after its arguments and gives the version it prints to
 * stdout. It gives undefined when the program cannot be started, exits with an error, prints no
 * version, or does not finish in time, in which case its process group gets `SIGKILL`. It rejects for an unsupported working folder.
 */
export async function readProgramVersion(options: ProgramRunOptions): Promise<Version | undefined> {
  const output = await runProgram({ ...options, args: [...options.args, "--version"] });
  return output?.code === 0 ? parseVersion(output.stdout) : undefined;
}
