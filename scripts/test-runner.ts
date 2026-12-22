import { reportFailure } from "./check-failure.ts";
import { takeArea } from "./test-shards.ts";
import { spawn } from "node:child_process";
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";

function makeWritable(path: string): void {
  try {
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) return;
    if (stats.isDirectory()) {
      chmodSync(path, 0o700);
      for (const entry of readdirSync(path)) makeWritable(join(path, entry));
    } else {
      chmodSync(path, 0o600);
    }
  } catch (caught) {
    reportFailure("Restoring cache permissions", caught);
    return;
  }
}

/** Removes a directory tree, restoring permissions on read-only entries, without throwing. */
export function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    makeWritable(path);
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (caught) {
      reportFailure("Removing the compile cache", caught);
      return;
    }
  }
}

/**
 * Runs `run` with one temporary compile cache folder for the whole run, and removes it afterwards
 * even when the run fails or throws.
 */
export async function withCompileCache<T>(
  run: (cacheDir: string) => Promise<T>,
  existing = process.env.WHALESHARK_COMPILE_CACHE,
): Promise<T> {
  if (existing) return run(existing);
  const cacheDir = mkdtempSync(join(tmpdir(), "ws-compile-cache-"));
  try {
    return await run(cacheDir);
  } finally {
    removeTree(cacheDir);
  }
}

export async function runTests(args: readonly string[]): Promise<number> {
  const { area, rest } = takeArea(args);
  return withCompileCache(
    (cacheDir) =>
      new Promise<number>((resolve) => {
        const child = spawn("pnpm", ["exec", "vp", "test", "run", ...rest], {
          stdio: "inherit",
          shell: process.platform === "win32",
          env: {
            ...process.env,
            WHALESHARK_COMPILE_CACHE: cacheDir,
            ...(area ? { WHALESHARK_TEST_AREA: area } : {}),
          },
        });
        const forward = (signal: NodeJS.Signals) => {
          child.kill(signal);
        };
        process.on("SIGINT", forward);
        process.on("SIGTERM", forward);
        const finish = (code: number) => {
          process.off("SIGINT", forward);
          process.off("SIGTERM", forward);
          resolve(code);
        };
        child.once("error", () => finish(1));
        child.once("exit", (code, signal) => {
          if (code !== null) finish(code);
          else if (signal !== null) finish(128 + (constants.signals[signal] ?? 0));
          else finish(1);
        });
      }),
  );
}
