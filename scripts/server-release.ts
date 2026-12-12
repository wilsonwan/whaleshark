import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  bundleArchs,
  checkBundleVersion,
  hashFile,
  type BundleArch,
} from "../apps/server/src/bundle/manifest.ts";
import {
  maxReleaseFileBytes,
  parseServerRelease,
  releaseListFileName,
  type ServerRelease,
} from "../apps/server/src/bundle/release.ts";

const releaseFilePattern = /^whaleshark-server-(.+)-linux-(x64|arm64)\.tar\.gz$/;

export const releaseUsage = "Usage: node scripts/server-release-files.ts <folder>...";

/** Reads the command line: one or more folders. Returns a message for people when it is wrong. */
export function parseReleaseArgs(args: readonly string[]): string[] | string {
  try {
    const { positionals } = parseArgs({
      args: [...args],
      options: {},
      strict: true,
      allowPositionals: true,
    });
    return positionals.length > 0 ? positionals : "Name at least one folder";
  } catch (error) {
    return (error as Error).message;
  }
}

interface FoundFile {
  folder: string;
  name: string;
  version: string;
}

function findReleaseFiles(folders: readonly string[]): Record<BundleArch, FoundFile> {
  const found = new Map<BundleArch, FoundFile>();
  for (const folder of folders) {
    for (const name of readdirSync(folder).sort()) {
      const match = releaseFilePattern.exec(name);
      if (!match) continue;
      const arch = match[2] as BundleArch;
      const earlier = found.get(arch);
      if (earlier) {
        throw new Error(
          `There are two release files for linux-${arch}: ${earlier.name} and ${name}`,
        );
      }
      const version = checkBundleVersion(match[1], `The version in ${name}`);
      found.set(arch, { folder, name, version });
    }
  }
  const [x64, arm64] = bundleArchs.map((arch) => {
    const file = found.get(arch);
    if (!file) throw new Error(`There is no release file for linux-${arch}`);
    return file;
  }) as [FoundFile, FoundFile];
  if (x64.version !== arm64.version) {
    throw new Error(
      `The release files are of different versions: ${x64.version} and ${arm64.version}`,
    );
  }
  return { x64, arm64 };
}

export function describeFile(file: FoundFile): { name: string; size: number; sha256: string } {
  const fd = openSync(
    join(file.folder, file.name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw new Error(`${file.name} is not a regular file`);
    if (stats.size > maxReleaseFileBytes) {
      throw new Error(
        `${file.name} has ${stats.size} bytes, over the limit of ${maxReleaseFileBytes}`,
      );
    }
    const sha256 = hashFile(fd, stats.size);
    if (sha256 === undefined) throw new Error(`${file.name} grew while it was hashed`);
    return { name: file.name, size: stats.size, sha256 };
  } finally {
    closeSync(fd);
  }
}

/**
 * Finds the one release file for each CPU in `folders`, and writes their checksum list as
 * `server-release.json` into the first folder, beside it first and then renamed over it. Throws
 * at the first problem, before anything is written.
 */
export function writeServerRelease(folders: readonly string[]): {
  path: string;
  release: ServerRelease;
} {
  const [first] = folders;
  if (first === undefined) throw new Error("Name at least one folder");
  const files = findReleaseFiles(folders);
  const text = `${JSON.stringify(
    {
      version: files.x64.version,
      files: { "linux-x64": describeFile(files.x64), "linux-arm64": describeFile(files.arm64) },
    },
    null,
    2,
  )}\n`;
  const release = parseServerRelease(text);
  const path = join(first, releaseListFileName);
  const partial = `${path}.partial`;
  rmSync(partial, { force: true });
  try {
    writeFileSync(partial, text, { flag: "wx", mode: 0o644 });
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
  return { path, release };
}
