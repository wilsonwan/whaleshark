import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const maxListBytes = 64 * 1024 * 1024;

export class UnknownVersion extends Error {}

const git = (checkout: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: checkout,
    encoding: "utf8",
    maxBuffer: maxListBytes,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** The short id of the commit that a branch, a tag or an id names. */
export function commitOf(checkout: string, version: string): string {
  try {
    return git(
      checkout,
      "rev-parse",
      "--verify",
      "--short",
      "--end-of-options",
      `${version}^{commit}`,
    ).trim();
  } catch {
    throw new UnknownVersion(`Git knows no version ${version} here.`);
  }
}

/** Whether a commit has a file at this path. */
export function hasFile(checkout: string, commit: string, path: string): boolean {
  return git(checkout, "ls-tree", "--name-only", commit, "--", path).trim() === path;
}

/** Writes the files of a commit into a folder, and leaves the clone as it was. */
export function writeCommit(checkout: string, commit: string, folder: string): void {
  const archive = `${folder}.tar`;
  git(checkout, "archive", "--format=tar", "-o", archive, commit);
  try {
    mkdirSync(folder, { recursive: true });
    execFileSync("tar", ["-xf", archive, "-C", folder]);
  } finally {
    rmSync(archive, { force: true });
  }
}

/** Copies the files of a checkout as they are now, with what is not committed yet. */
export function writeCurrent(checkout: string, folder: string): void {
  const names = git(checkout, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  for (const name of new Set(names.split("\0"))) {
    const from = join(checkout, name);
    if (name === "" || !existsSync(from)) continue;
    const to = join(folder, name);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

function installServer(folder: string): void {
  execFileSync(
    "pnpm",
    [
      "install",
      "--frozen-lockfile",
      "--prefer-offline",
      "--ignore-scripts",
      "--filter",
      "whaleshark",
      "--filter",
      "@whaleshark/server...",
    ],
    { cwd: folder, stdio: ["ignore", "ignore", "inherit"] },
  );
}

/**
 * Puts a commit and the checkout as it is now side by side in a temporary folder, each installed
 * the same way, so that neither has an advantage from where it is.
 */
export function prepareVersions(checkout: string, commit: string) {
  const root = mkdtempSync(join(tmpdir(), "ws-speed-"));
  const remove = () => rmSync(root, { recursive: true, force: true });
  try {
    const before = join(root, "before");
    const now = join(root, "now");
    writeCommit(checkout, commit, before);
    writeCurrent(checkout, now);
    for (const folder of [before, now]) installServer(folder);
    return { before, now, remove };
  } catch (error) {
    remove();
    throw error;
  }
}
