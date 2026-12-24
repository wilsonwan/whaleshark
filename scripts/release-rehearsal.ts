import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { namespaces } from "../apps/desktop/src/update/signature.ts";
import { draftRelease } from "./draft-release.ts";
import { publishNightly } from "./nightly-publish.ts";
import { signNightly } from "./nightly-signing.ts";
import { GitHubStandIn } from "./nightly-stand-in.ts";
import { checkReleaseFolder } from "./release-contents.ts";
import { limits, signatureName, smallFile, sumsName } from "./release-files.ts";
import { keyNames } from "./release-key.ts";
import { releaseKind } from "./release-manifest.ts";
import { shownFailure } from "./step-failure.ts";
import { testSignature } from "./test-release-signature.ts";

type Log = (line: string) => void;

function signStable(folder: string, key: string) {
  const pair = testSignature(smallFile(join(folder, sumsName), limits.sums), "stable");
  writeFileSync(key, pair.keyText);
  writeFileSync(join(folder, signatureName), pair.armour(), { flag: "wx" });
}

function signWithThrowawayNightlyKey(folder: string, version: string, key: string, root: string) {
  const path = join(root, "throwaway");
  const result = spawnSync(
    "ssh-keygen",
    ["-q", "-t", "ed25519", "-N", "", "-C", namespaces.nightly, "-f", path],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  if (result.status !== 0) throw shownFailure("Could not make a throwaway nightly key.", result);
  copyFileSync(path + ".pub", key);
  signNightly(folder, version, readFileSync(path, "utf8"));
}

function rehearsePublishing(folder: string, version: string, log: Log) {
  const commit = "a".repeat(40);
  const github = new GitHubStandIn([{ oid: commit, title: "A rehearsal" }], () => new Date());
  const publish = () =>
    publishNightly(folder, version, commit, (line) => log("Test only " + line), github.run);

  github.outcome = (args) => {
    if (args[1] === "view") github.releases[0].assets.pop();
    return undefined;
  };
  let refusal = "";
  try {
    publish();
  } catch (error) {
    refusal = (error as Error).message;
  }
  if (!refusal.includes("eleven files") || github.releases.length || github.tags.size)
    throw new Error("A draft that lacks a file was not refused and removed.");

  github.outcome = () => undefined;
  github.calls = [];
  publish();
  for (const call of github.calls) log(["Test only", ...call].join(" "));
  if (
    github.releases[0].assets.length !== 11 ||
    github.pointer !== JSON.stringify({ version }) + "\n"
  )
    throw new Error("The nightly was not published with its eleven files and the pointer.");
}

function checkSigned(folder: string, version: string, log: Log) {
  const kind = releaseKind(version);
  const root = mkdtempSync(join(tmpdir(), "rehearsal-"));
  try {
    mkdirSync(join(root, "apps/desktop"), { recursive: true });
    const key = join(root, "apps/desktop", keyNames[kind]);
    if (kind === "stable") signStable(folder, key);
    else signWithThrowawayNightlyKey(folder, version, key, root);
    if (checkReleaseFolder(folder, false, root) !== version)
      throw new Error("The signed files are of another version.");
    if (kind === "nightly") rehearsePublishing(folder, version, log);
  } finally {
    rmSync(join(folder, signatureName), { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Checks an assembled release as if it were published, signed by a throwaway key of its kind. A
 * stable release also goes through its draft, with the GitHub commands only logged. A nightly is
 * signed as a real one is, and published to a stand-in for GitHub.
 */
export function rehearseRelease(folder: string, version: string, log: Log) {
  if (releaseKind(version) === "stable")
    draftRelease(folder, version, (command, args) => {
      log(["Test only", command, ...args].join(" "));
      return { status: 0, stdout: Buffer.from("[]"), stderr: Buffer.alloc(0) };
    });
  checkSigned(folder, version, log);
  log(`Checked Whaleshark ${version}, signed by a throwaway key.`);
}
