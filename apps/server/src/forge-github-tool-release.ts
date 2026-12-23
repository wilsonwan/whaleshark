import type { AddressedFile, StoredFile } from "./dictation/models.ts";
import type { RuntimeLibrary } from "./read-aloud/runtime.ts";

/** GitHub's tool for one processor: a gzipped tar archive and the one program in it. */
export interface GitHubToolRelease {
  archive: AddressedFile;
  program: RuntimeLibrary;
}

export const gitHubToolVersion = "2.108.0";

const release = `https://github.com/cli/cli/releases/download/v${gitHubToolVersion}`;

function build(
  cpu: string,
  archive: Omit<StoredFile, "file">,
  program: Omit<StoredFile, "file">,
): GitHubToolRelease {
  const name = `gh_${gitHubToolVersion}_linux_${cpu}`;
  return {
    archive: { file: `${name}.tar.gz`, url: `${release}/${name}.tar.gz`, ...archive },
    program: { file: "gh", member: `${name}/bin/gh`, ...program },
  };
}

/**
 * GitHub's own builds for Linux, by `<platform>-<arch>` as Node names them. The SHA-256 of each
 * archive is the one in the release's `checksums.txt`. The other numbers are the ones the files
 * gave on 2026-12-23.
 */
export const gitHubToolReleases: Readonly<Record<string, GitHubToolRelease>> = {
  "linux-x64": build(
    "amd64",
    {
      bytes: 15257291,
      sha256: "09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e",
    },
    {
      bytes: 41722016,
      sha256: "2b97bfda7384af0f6015b4dbe90e5179e85d875e0f074d83b29a38c62ac11bba",
    },
  ),
  "linux-arm64": build(
    "arm64",
    {
      bytes: 13866349,
      sha256: "46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02",
    },
    {
      bytes: 38731936,
      sha256: "d7f9fa5505fb353d7d9f885a63d5a5e18aa537a85311139a3d4f4e60c1437c36",
    },
  ),
};

/** Undefined where GitHub's build is not known to run. */
export function gitHubToolFor(platform: string, arch: string): GitHubToolRelease | undefined {
  return gitHubToolReleases[`${platform}-${arch}`];
}
