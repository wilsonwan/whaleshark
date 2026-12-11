import { bundleArchs, checkBundleVersion, type BundleArch } from "./manifest.ts";

/** The x64 bundle is under 256 MiB unpacked and compresses to well under this; more means a second platform's files went in. */
export const maxReleaseFileBytes = 160 * 1024 * 1024;
export const maxReleaseListBytes = 4096;
export const releaseListFileName = "server-release.json";

export type ServerPlatform = `linux-${BundleArch}`;
export const serverPlatforms: readonly ServerPlatform[] = bundleArchs.map(
  (arch): ServerPlatform => `linux-${arch}`,
);

export interface ServerReleaseFile {
  name: string;
  size: number;
  sha256: string;
}

/** The checksum list of one version's release files, as `server-release.json` holds it. */
export interface ServerRelease {
  version: string;
  files: Record<ServerPlatform, ServerReleaseFile>;
}

/** The release file's name, used only inside a URL that percent-encodes it, so `+` stays as it is. */
export function serverReleaseFileName(version: string, arch: BundleArch): string {
  return `whaleshark-server-${version}-linux-${arch}.tar.gz`;
}

/** The one address the release file of `version` for `arch` is downloaded from. Throws for a version that is not a bundle's. */
export function serverReleaseUrl(version: string, arch: BundleArch): string {
  checkBundleVersion(version, "The version");
  const tag = encodeURIComponent(`v${version}`);
  const name = encodeURIComponent(serverReleaseFileName(version, arch));
  return `https://github.com/wilsonwan/whaleshark/releases/download/${tag}/${name}`;
}

/** Throws an Error that names the first problem, holding no text from `text`. */
export function parseServerRelease(text: string): ServerRelease {
  if (Buffer.byteLength(text) > maxReleaseListBytes) {
    throw new Error(`The release list is larger than ${maxReleaseListBytes} bytes`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("The release list is not valid JSON");
  }
  const record = asRecord(value, "The release list");
  const version = checkBundleVersion(record.version, "The release list's version");
  const files = asRecord(record.files, "The release list's files");
  const keys = Object.keys(files).sort();
  const expected = [...serverPlatforms].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new Error(`The release list's files are not exactly ${expected.join(" and ")}`);
  }
  const entries = bundleArchs.map((arch): [ServerPlatform, ServerReleaseFile] => {
    const platform: ServerPlatform = `linux-${arch}`;
    const file = asRecord(files[platform], `The release file for ${platform}`);
    const name = serverReleaseFileName(version, arch);
    if (file.name !== name)
      throw new Error(`The release file for ${platform} is not named ${name}`);
    const { size, sha256 } = file;
    if (
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > maxReleaseFileBytes
    ) {
      throw new Error(
        `The size of ${name} is not a whole number of bytes from 1 to ${maxReleaseFileBytes}`,
      );
    }
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`The SHA-256 of ${name} is not 64 lowercase hex digits`);
    }
    return [platform, { name, size, sha256 }];
  });
  return {
    version,
    files: Object.fromEntries(entries) as Record<ServerPlatform, ServerReleaseFile>,
  };
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not an object`);
  }
  return value as Record<string, unknown>;
}
