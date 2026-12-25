import { spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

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

const invisible = /[\p{C}\p{Zl}\p{Zp}]+/u;
const mostLines = 5;
const longestWords = 600;
/** Shorter ones are words such as `release` and `true`, which a reason needs. */
const shortestHidden = 8;

/**
 * The first lines of what a command wrote, as one line, so that none of them can start with a
 * workflow command. Whatever equals one of `hidden`, or a line of it, is left out.
 */
function firstLines(text: string, hidden: readonly (string | undefined)[]) {
  const values = hidden
    .flatMap((value) => value?.split(invisible) ?? [])
    .map((value) => value.trim())
    .filter((value) => value.length >= shortestHidden)
    .sort((a, b) => b.length - a.length);
  const lines = stripVTControlCharacters(text)
    .split(/[\r\n]+/)
    .map((line) => line.split(invisible).join(" ").replace(/ +/g, " ").trim())
    .filter(Boolean)
    .slice(0, mostLines)
    .map((line) => values.reduce((rest, value) => rest.replaceAll(value, "[…]"), line));
  const words = lines.join(" | ");
  return words.length > longestWords ? `${words.slice(0, longestWords)}…` : words;
}

/**
 * Runs `git` or `gh` and gives what it wrote. Throws with the reason: it could not start, took
 * longer than `timeout` milliseconds, wrote more than 1 MiB, or failed, and then with its exit code
 * and the first lines of its standard error, without the values of its arguments or the environment.
 */
export function runCommand(
  command: "git" | "gh",
  args: string[],
  timeout: number,
  run: Runner = spawnSync,
) {
  const options = { timeout, maxBuffer, killSignal: "SIGKILL" } as const;
  let result: ReturnType<Runner>;
  try {
    result = run(command, args, options);
  } catch {
    throw new Error(`Could not run ${command}.`);
  }
  const { status, stdout, stderr, error } = result;
  const code = error && "code" in error ? error.code : undefined;
  if (code === "ETIMEDOUT")
    throw new Error(`${command} did not finish within ${timeout / 1000} seconds.`);
  if (code === "ENOBUFS" || (!error && stdout.length + stderr.length > maxBuffer))
    throw new Error(`${command} wrote more than 1 MiB of output.`);
  if (error) throw new Error(`Could not run ${command}.`);
  if (status === null) throw new Error(`${command} was stopped before it finished.`);
  if (status !== 0) {
    const words = firstLines(stderr.toString(), [...args, ...Object.values(process.env)]);
    throw new Error(`${command} failed with exit code ${status}${words && `: ${words}`}`);
  }
  try {
    return new TextDecoder("utf8", { fatal: true }).decode(stdout);
  } catch {
    throw new Error(`${command} wrote output that is not UTF-8.`);
  }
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
