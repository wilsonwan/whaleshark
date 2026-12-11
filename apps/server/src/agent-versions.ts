import { spawn } from "node:child_process";
import type { AgentEnvironment } from "./agent-environment.ts";
import { killProcessGroup } from "./agent-process.ts";
import type { SessionClock } from "./timeline.ts";

export type Version = readonly [number, number, number];

/** The oldest version of each agent's program that the server drives. */
export const minimumVersions: { readonly "claude-code": Version } = {
  "claude-code": [2, 1, 341],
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

export interface VersionReadOptions {
  command: string;
  args: readonly string[];
  env: AgentEnvironment;
  cwd: string;
  clock: SessionClock;
  /** How long the program has, 10 seconds unless given. */
  timeoutMs?: number;
}

/**
 * Runs the program with `--version` after its arguments and gives the version it prints to
 * stdout. It gives undefined when the program cannot be started, exits with an error, prints no
 * version, or does not finish in time, in which case its process group gets `SIGKILL`. It never
 * rejects.
 */
export function readProgramVersion(options: VersionReadOptions): Promise<Version | undefined> {
  const { clock, timeoutMs = readLimitMs } = options;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (version: Version | undefined) => {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timer);
      resolve(version);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(options.command, [...options.args, "--version"], {
        cwd: options.cwd,
        env: options.env,
        detached: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve(undefined);
      return;
    }
    const timer = clock.setTimeout(() => {
      if (child.pid !== undefined) killProcessGroup(child.pid);
      settle(undefined);
    }, timeoutMs);
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout?.on("data", (chunk: Buffer) => {
      const part = chunk.subarray(0, maxOutputBytes - bytes);
      bytes += part.length;
      chunks.push(part);
    });
    child.stderr?.resume();
    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});
    child.once("error", () => settle(undefined));
    child.once("close", (code) => {
      settle(code === 0 ? parseVersion(Buffer.concat(chunks).toString("utf8")) : undefined);
    });
  });
}
