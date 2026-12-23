import { createHash } from "node:crypto";
import { tgzOf } from "./read-aloud/test-tar.ts";
import type { GitHubToolRelease } from "./forge-github-tool-release.ts";

const sha256 = (content: Buffer) => createHash("sha256").update(content).digest("hex");

/** A release whose archive holds `program`, with the path it is downloaded from. */
export function testRelease(program: Buffer) {
  const member = "gh_9.9.9_linux_test/bin/gh";
  const content = tgzOf([
    { name: "gh_9.9.9_linux_test/LICENSE", content: "MIT" },
    { name: member, content: program },
  ]);
  const archive = "/gh_9.9.9_linux_test.tar.gz";
  const release: GitHubToolRelease = {
    archive: {
      file: archive.slice(1),
      url: `https://github.com${archive}`,
      bytes: content.length,
      sha256: sha256(content),
    },
    program: { file: "gh", member, bytes: program.length, sha256: sha256(program) },
  };
  return { archive, content, release };
}
