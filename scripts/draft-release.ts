import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { type Runner, runCommand } from "./release-command.ts";
import { checkFiles } from "./release-files.ts";

function checkHistory(text: string, tag: string) {
  let history: unknown;
  try {
    history = JSON.parse(text);
  } catch {
    throw new Error("Invalid release history.");
  }
  if (!Array.isArray(history) || history.length > 1000)
    throw new Error("Incomplete release history.");
  const releases: unknown[] = history;
  for (const release of releases) {
    if (
      !release ||
      typeof release !== "object" ||
      !("tagName" in release) ||
      !("isDraft" in release) ||
      typeof release.tagName !== "string" ||
      !release.tagName ||
      typeof release.isDraft !== "boolean"
    )
      throw new Error("Malformed release history.");
    if (release.tagName === tag)
      throw new Error("A draft or published release already exists. Inspect it on GitHub.");
  }
}

export function draftRelease(folder: string, version: string, run: Runner) {
  const { paths } = checkFiles(resolve(folder), version, "draft");
  const tag = "v" + version;
  checkHistory(
    runCommand(
      "gh",
      ["release", "list", "--limit", "1001", "--json", "tagName,isDraft"],
      60000,
      run,
    ),
    tag,
  );
  const temp = mkdtempSync(join(tmpdir(), "release-"));
  try {
    const notes = join(temp, "notes.md");
    writeFileSync(
      notes,
      `Whaleshark ${version}

Before publishing, download all eight files to an empty folder. From a trusted checkout of ${tag}, run
\`pnpm release:check --unsigned-draft <folder>\`. Review the files. In the download folder run
\`ssh-keygen -Y sign -f ~/.ssh/whaleshark_release -n whaleshark-release SHA256SUMS\`.
From the checkout run \`pnpm release:check <folder>\`. Upload only SHA256SUMS.sig, verify the nine files and publish on GitHub.

To verify a download, follow RELEASING.md. With the trusted public key in an allowed-signers file outside the folder, run
\`ssh-keygen -Y verify -f <allowed-signers> -I whaleshark-release -n whaleshark-release -s SHA256SUMS.sig < SHA256SUMS\`
and then \`sha256sum --check SHA256SUMS\`.
`,
    );
    try {
      runCommand(
        "gh",
        [
          "release",
          "create",
          tag,
          "--draft",
          "--verify-tag",
          "--title",
          `Whaleshark ${version}`,
          "--notes-file",
          notes,
          ...paths,
        ],
        480000,
        run,
      );
    } catch {
      throw new Error(
        "Draft creation failed. Inspect GitHub for a partial draft before any rerun.",
      );
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
