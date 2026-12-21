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

export interface ListedRelease {
  tagName: string;
  isDraft: boolean;
}

function listedRelease(release: unknown): release is ListedRelease {
  return (
    !!release &&
    typeof release === "object" &&
    "tagName" in release &&
    "isDraft" in release &&
    typeof release.tagName === "string" &&
    !!release.tagName &&
    typeof release.isDraft === "boolean"
  );
}

/** Every release on GitHub, drafts too. Throws when the list may be cut off, over 1,000 releases. */
export function releaseHistory(run?: Runner): ListedRelease[] {
  const text = runCommand(
    "gh",
    ["release", "list", "--limit", "1001", "--json", "tagName,isDraft"],
    60000,
    run,
  );
  let history: unknown;
  try {
    history = JSON.parse(text);
  } catch {
    throw new Error("Invalid release history.");
  }
  if (!Array.isArray(history) || history.length > 1000)
    throw new Error("Incomplete release history.");
  const releases: unknown[] = history;
  if (!releases.every(listedRelease)) throw new Error("Malformed release history.");
  return releases;
}
