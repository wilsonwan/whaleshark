import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { releaseHistory, type Runner, runCommand } from "./release-command.ts";
import { checkFiles } from "./release-files.ts";
import { downloads, releaseKind } from "./release-manifest.ts";

export function draftRelease(folder: string, version: string, run: Runner) {
  if (releaseKind(version) === "nightly")
    throw new Error("Only a stable release is drafted for the owner to sign.");
  const { paths } = checkFiles(resolve(folder), version, "draft");
  const tag = "v" + version;
  if (releaseHistory(run).some((release) => release.tagName === tag))
    throw new Error("A draft or published release already exists. Inspect it on GitHub.");
  const temp = mkdtempSync(join(tmpdir(), "release-"));
  try {
    const notes = join(temp, "notes.md");
    writeFileSync(
      notes,
      `${downloads(version)}Before publishing, download all eight files to an empty folder. From a trusted checkout of ${tag}, run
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
