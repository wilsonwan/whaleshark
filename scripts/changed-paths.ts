import { execFileSync, spawnSync } from "node:child_process";

export function changedPaths(base: string | undefined, head: string): string[] | undefined {
  if (!base || /^0+$/.test(base)) return undefined;
  const resolved = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", "--end-of-options", base + "^{commit}"],
    { encoding: "utf8" },
  );
  if (resolved.error) throw resolved.error;
  if (resolved.status === 1) return undefined;
  if (resolved.status !== 0) throw new Error("Cannot resolve the change base: " + resolved.stderr);
  return execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", resolved.stdout.trim(), head, "--"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}
