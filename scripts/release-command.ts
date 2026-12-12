import { spawnSync } from "node:child_process";

const maxBuffer = 1024 * 1024;

export type Runner = (
  command: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; killSignal: "SIGKILL" },
) => {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
  error?: Error;
};

export function runCommand(
  command: "git" | "gh",
  args: string[],
  timeout: number,
  run: Runner = spawnSync,
) {
  try {
    const result = run(command, args, { timeout, maxBuffer, killSignal: "SIGKILL" });
    if (
      !result.error &&
      result.status === 0 &&
      result.stdout.length + result.stderr.length <= maxBuffer
    )
      return new TextDecoder("utf8", { fatal: true }).decode(result.stdout);
  } catch {
    throw new Error(`Could not run ${command}.`);
  }
  throw new Error(`${command} failed, timed out or exceeded 1 MiB of output.`);
}
