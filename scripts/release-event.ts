import { join } from "node:path";
import { parseReleaseKey, keyLimit } from "../apps/desktop/src/update/signature.ts";
import { readBounded } from "./android-bounded-read.ts";
import { expectedDigest } from "./apk-certificate.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { repositoryVersion } from "./release-version.ts";

export function releaseKey(root = ".") {
  return readBounded(join(root, "apps/desktop/release-key.pub"), keyLimit).toString();
}

export function checkEvent(env: NodeJS.ProcessEnv, root = ".", run?: Runner) {
  const version = repositoryVersion(root);
  if (
    env.GITHUB_EVENT_NAME === "pull_request" &&
    /^refs\/pull\/[1-9]\d*\/merge$/.test(env.GITHUB_REF ?? "")
  )
    return version;
  const ref = `refs/tags/v${version}`;
  if (
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== ref ||
    env.DELETED !== "false" ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? "")
  )
    throw new Error("Expected a pull request or a matching version tag push.");
  const git = (...args: string[]) => runCommand("git", args, 30000, run).trim();
  if (
    git("rev-parse", "HEAD") !== env.GITHUB_SHA ||
    git("rev-parse", ref + "^{commit}") !== env.GITHUB_SHA
  )
    throw new Error("The checkout and tag must match the event commit.");
  git("merge-base", "--is-ancestor", "HEAD", "origin/main");
  parseReleaseKey(releaseKey(root));
  expectedDigest(join(root, "apps/android/signing-certificate.txt"));
  return version;
}
