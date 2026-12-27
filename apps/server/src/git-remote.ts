import { errorCode } from "@whaleshark/protocol";
import {
  checkExit,
  type Hidden,
  maxSmallOutputBytes,
  outputLines,
  type Repository,
  type Run,
} from "./git-target.ts";
import { MethodError } from "./method-error.ts";

interface RemoteScene {
  run: Run;
  repository: Repository;
}

export async function configValue(
  scene: RemoteScene,
  key: string,
  options: readonly string[] = [],
): Promise<string | undefined> {
  const output = await scene.run({
    cwd: scene.repository.root,
    args: ["config", ...options, "--get", key],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (output.code !== 0) return undefined;
  return outputLines(output.stdout, 1)[0] ?? "";
}

export async function chooseRemote(
  scene: RemoteScene,
  configured: readonly string[],
  branch: string | null,
  purpose: "fetch" | "push",
): Promise<string> {
  const names = configured.filter(usableRemote);
  const keys = [
    ...(purpose === "push"
      ? [branch === null ? undefined : `branch.${branch}.pushRemote`, "remote.pushDefault"]
      : []),
    branch === null ? undefined : `branch.${branch}.remote`,
  ];
  for (const key of keys) {
    if (key === undefined) continue;
    const value = await configValue(scene, key);
    // Git writes "." for a branch that follows a local one, which names no place to push to.
    if (value === undefined || value === ".") continue;
    if (names.includes(value)) return value;
    if (purpose === "push") {
      throw new MethodError(
        errorCode.noRemote,
        "The configured push remote is unavailable. Check the remote in a terminal.",
      );
    }
  }
  if (names.includes("origin")) return "origin";
  const [only] = names;
  if (only !== undefined && names.length === 1) return only;
  throw new MethodError(
    errorCode.noRemote,
    names.length > 0
      ? "This repository has several remotes and none is chosen for this branch. Set the branch's upstream in a terminal."
      : configured.length > 0
        ? "Every remote of this repository has a name that starts with a dash or holds an equals sign, which the app does not pass to Git. Rename the remote in a terminal."
        : "This repository has no remote.",
  );
}

export function pushRemote(scene: RemoteScene, names: readonly string[], branch: string) {
  return chooseRemote(scene, names, branch, "push").catch((error: unknown) => {
    if (error instanceof MethodError && error.code === errorCode.noRemote) return;
    throw error;
  });
}

function usableRemote(remote: string): boolean {
  return !remote.startsWith("-") && !remote.includes("=");
}

export async function remoteHead(run: Run, root: string, remote: string) {
  const output = await run({
    cwd: root,
    args: ["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  const [target] = output.code === 0 ? outputLines(output.stdout, 1) : [];
  const prefix = `refs/remotes/${remote}/`;
  const branch = target?.startsWith(prefix) ? target.slice(prefix.length) : "";
  return branch;
}

export async function remoteNames(run: Run, root: string, hidden: Hidden) {
  const output = await run({
    cwd: root,
    args: ["remote"],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  checkExit(output, hidden);
  return output.stdout.toString("utf8").split("\n").filter(Boolean);
}

export async function currentBranch(run: Run, root: string, hidden: Hidden) {
  const head = await run({
    cwd: root,
    args: ["symbolic-ref", "--quiet", "HEAD"],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (head.code !== 1) checkExit(head, hidden);
  const ref = outputLines(head.stdout, 1)[0];
  return ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
}

export async function baseRemote(
  scene: RemoteScene,
  remotes: readonly string[],
  branch: string | null,
) {
  try {
    return await chooseRemote(scene, remotes, branch, "fetch");
  } catch (error) {
    if (error instanceof MethodError && error.code === errorCode.noRemote) return undefined;
    throw error;
  }
}
