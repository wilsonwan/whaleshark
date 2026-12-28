import { join } from "node:path";
import { parseReleaseKey, keyLimit } from "../apps/desktop/src/update/signature.ts";
import { readBounded } from "./android-bounded-read.ts";
import { certificateFiles, expectedDigest } from "./apk-certificate.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { nextNightly } from "./nightly-version.ts";
import { keyNames } from "./release-key.ts";
import type { ReleaseKind } from "./release-manifest.ts";
import { buildVersion, nightlyVariable, repositoryVersion } from "./release-version.ts";

export function releaseKey(root = ".", kind: ReleaseKind = "stable") {
  return readBounded(join(root, "apps/desktop", keyNames[kind]), keyLimit).toString();
}

function checkTrust(root: string, kind: ReleaseKind) {
  parseReleaseKey(releaseKey(root, kind), kind);
  expectedDigest(join(root, certificateFiles[kind]), kind);
}

function readGit(run?: Runner) {
  return (...args: string[]) => runCommand("git", args, 30000, run).trim();
}

/** The nightly version that a run on `main` was given to build. */
function nightlyEvent(env: NodeJS.ProcessEnv, repository: string, root: string, run?: Runner) {
  if (
    !["workflow_run", "schedule", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME ?? "") ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? "")
  )
    throw new Error("Only a run on main builds a nightly, and only a pull request rehearses one.");
  if (!env.NIGHTLY_VERSION) throw new Error("Missing the nightly version to build.");
  const version = buildVersion(repository, { [nightlyVariable]: env.NIGHTLY_VERSION });
  const git = readGit(run);
  if (git("rev-parse", "HEAD") !== env.GITHUB_SHA)
    throw new Error("The checkout must match the event commit.");
  git("merge-base", "--is-ancestor", "HEAD", "origin/main");
  checkTrust(root, "nightly");
  return version;
}

/**
 * The version that this workflow run builds. With `NIGHTLY` it is a nightly version: the one in
 * `NIGHTLY_VERSION` on `main`, or a rehearsal's in a pull request.
 */
export function checkEvent(
  env: NodeJS.ProcessEnv,
  root = ".",
  run?: Runner,
  now: () => Date = () => new Date(),
) {
  const version = repositoryVersion(root);
  if (
    env.GITHUB_EVENT_NAME === "pull_request" &&
    /^refs\/pull\/[1-9]\d*\/merge$/.test(env.GITHUB_REF ?? "")
  ) {
    if (env.NIGHTLY !== "true") return version;
    checkTrust(root, "nightly");
    return nextNightly(version, [], now());
  }
  if (env.NIGHTLY === "true") return nightlyEvent(env, version, root, run);
  const ref = `refs/tags/v${version}`;
  if (
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== ref ||
    env.DELETED !== "false" ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? "")
  )
    throw new Error("Expected a pull request or a matching version tag push.");
  const git = readGit(run);
  if (
    git("rev-parse", "HEAD") !== env.GITHUB_SHA ||
    git("rev-parse", ref + "^{commit}") !== env.GITHUB_SHA
  )
    throw new Error("The checkout and tag must match the event commit.");
  git("merge-base", "--is-ancestor", "HEAD", "origin/main");
  checkTrust(root, "stable");
  return version;
}
