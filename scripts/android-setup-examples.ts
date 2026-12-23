import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, parseVersion } from "../packages/protocol/src/server-version.ts";
import {
  bundleArchs,
  maxReleaseFileBytes,
  serverReleaseFileName,
  type BundleArch,
  type ServerRelease,
} from "../packages/server-release/src/release.ts";
import {
  cancelUpdateScript,
  handOverScript,
  hurryUpdateScript,
  scripts,
} from "../packages/server-release/src/setup.ts";
import { fixed, input, packageLine, readRelease, releaseSource } from "./android-setup-export.ts";

const standIn = `#!/bin/sh
if [ "$*" = --version ]; then exit "\${NODE_EXIT:-0}"; fi
echo "$*" >> "$HOME/calls"
case "$*" in
  "lib/main.js install")
    test -L ../.active || exit 91
    mkdir -p "$PROGRAM/$VERSION"
    cp node "$PROGRAM/$VERSION/node"
    ln -sfn "$VERSION" "$PROGRAM/current"
    exit "\${INSTALL_EXIT:-0}" ;;
  "lib/main.js rollback --dry-run --json") echo "$PREVIEW" ;;
  "lib/main.js rollback --json") echo "$RESULT" ;;
  *) exit 92 ;;
esac
`;

function archive(resources: string, arch: BundleArch, name: string) {
  const root = mkdtempSync(join(tmpdir(), "bundle-"));
  try {
    const folder = name.slice(0, -".tar.gz".length);
    mkdirSync(join(root, folder));
    writeFileSync(join(root, folder, "node"), standIn, { mode: 0o700 });
    const data = execFileSync("/usr/bin/tar", ["-czf", "-", "--mtime=@0", folder], {
      cwd: root,
      env: { PATH: "/usr/bin", HOME: root },
      timeout: 30000,
    });
    writeFileSync(join(resources, arch + ".tar.gz"), data);
    return { name, size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function versions() {
  const examples = [
    "0.0.0",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.10",
    "1.0.0-alpha.2",
    "1.0.0-0",
    "1.0.0-00",
    "1.0.0-a..b",
    "1.0.0-01b",
    "1.0.0-1a",
    "1.0.0-A",
    "1.0.0",
    "1.0.0+build",
    "1.0.0+..",
    "1.0.0+",
    "1.0.0++",
    "1.0",
    "01.0.0",
    "1.0.0-12345678901234567890123",
    "1.0.0-9999999999999999999999",
    "1.99999999999999999999.0",
    "1.100000000000000000000.0",
    "1.0.10",
    "1.0.2",
    "123456789012345678901234567890.0.0",
    "99999999999999999999999999999.0.0",
  ];
  return examples
    .flatMap((a) =>
      examples.map((b) => {
        const left = parseVersion(a);
        const right = parseVersion(b);
        return [a, b, left && right ? Math.sign(compareVersions(left, right)) : "invalid"].join(
          " ",
        );
      }),
    )
    .join("\n");
}

export function exportExamples(output: string, list?: string) {
  const resources = join(output, "resources");
  const kotlin = join(output, "kotlin");
  mkdirSync(resources, { recursive: true });
  mkdirSync(kotlin, { recursive: true });
  for (const [key, script] of Object.entries(fixed))
    writeFileSync(join(resources, key), input(script));
  writeFileSync(join(resources, "versions.txt"), versions());
  writeFileSync(join(resources, "cancelUpdate"), input(cancelUpdateScript("0123456789ab")));
  writeFileSync(join(resources, "hurryUpdate"), input(hurryUpdateScript("0123456789ab")));

  const version = "1.2.3+fixture";
  const x64 = archive(resources, "x64", serverReleaseFileName(version, "x64"));
  const arm64 = archive(resources, "arm64", serverReleaseFileName(version, "arm64"));
  const longest = "1.0.0+" + "0".repeat(58);
  const releases: Record<string, ServerRelease> = {
    fixture: { version, files: { "linux-x64": x64, "linux-arm64": arm64 } },
    short: {
      version,
      files: { "linux-x64": { ...x64, size: x64.size + 1 }, "linux-arm64": arm64 },
    },
    wrong: { version, files: { "linux-x64": { ...arm64, name: x64.name }, "linux-arm64": arm64 } },
    boundary: {
      version: longest,
      files: {
        "linux-x64": {
          name: serverReleaseFileName(longest, "x64"),
          size: 1,
          sha256: "0".repeat(64),
        },
        "linux-arm64": {
          name: serverReleaseFileName(longest, "arm64"),
          size: maxReleaseFileBytes,
          sha256: "f".repeat(64),
        },
      },
    },
  };
  const sources = Object.entries(releases).map(
    ([key, release]) => `internal val ${key}Release = ${releaseSource(release)}`,
  );
  writeFileSync(join(kotlin, "ExampleReleases.kt"), packageLine + sources.join("\n"));
  releases.carried = list === undefined ? releases.fixture! : readRelease(list);
  for (const [key, release] of Object.entries(releases)) {
    for (const arch of bundleArchs) {
      for (const run of ["000000000000", "ffffffffffff"]) {
        for (const [name, script] of Object.entries(scripts(release, arch, run))) {
          writeFileSync(join(resources, `${key}-${arch}-${name}-${run}`), input(script));
        }
        writeFileSync(
          join(resources, `${key}-${arch}-handOver-${run}`),
          input(
            handOverScript(release, arch, run, {
              by: "itself",
              now: true,
              replaces: "0123456789ab",
            }),
          ),
        );
      }
    }
  }
}
