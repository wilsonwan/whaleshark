import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type GitEnvironment = Record<string, string>;

const baseConfig = `[user]
	name = Ada Test
	email = ada@example.com
[init]
	defaultBranch = main
[commit]
	gpgsign = false
`;

export function testGitEnvironment(root: string, extraConfig = ""): GitEnvironment {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".gitconfig"), baseConfig + extraConfig);
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

export function git(env: GitEnvironment, cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

export function gitExitCode(env: GitEnvironment, cwd: string, ...args: string[]): number | null {
  return spawnSync("git", args, { cwd, env, stdio: "ignore" }).status;
}

export function shell(env: GitEnvironment, cwd: string, script: string): string {
  return execFileSync("sh", ["-c", script], { cwd, env, encoding: "utf8" });
}

export function initRepository(env: GitEnvironment, dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(env, dir, "init", "-q");
}

export function commitAll(env: GitEnvironment, dir: string, message = "commit"): void {
  git(env, dir, "add", "-A");
  git(env, dir, "commit", "-q", "-m", message);
}

export function write(dir: string, path: string, content: string | Uint8Array = ""): void {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

export function realGit(env: GitEnvironment): string {
  const found = execFileSync("sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  if (found === "") throw new Error("git is not on the PATH");
  return found;
}

export function writeGitWrapper(
  bin: string,
  env: GitEnvironment,
  before: string,
  runReal = 'exec "$real" "$@"',
): void {
  mkdirSync(bin, { recursive: true });
  const program = join(bin, "git");
  writeFileSync(program, `#!/bin/sh\nreal='${realGit(env)}'\n${before}\n${runReal}\n`);
  chmodSync(program, 0o755);
}

export function pathWith(env: GitEnvironment, bin: string): string {
  return `${bin}:${env.PATH}`;
}
