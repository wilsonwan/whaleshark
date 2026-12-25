import { join, isAbsolute } from "node:path";
import { Buffer } from "node:buffer";
import { parseVersion } from "@whaleshark/protocol";

/** The folder that holds the installed versions of the server and the `current` link to one of them. */
export function programDir(context: {
  env: Record<string, string | undefined>;
  home: string;
}): string {
  const configured = context.env.XDG_DATA_HOME;
  const data =
    configured && isAbsolute(configured) ? configured : join(context.home, ".local", "share");
  return join(data, "whaleshark", "server");
}

export const maxVersionBytes = 64;
export const bundleArchs = ["x64", "arm64"] as const;
export type BundleArch = (typeof bundleArchs)[number];

/**
 * Quotes text from a peer for a log line or a message: it is cut to `max` characters, counted as
 * code points, with `...` after the closing quote when it was cut, and every character outside
 * printable ASCII is escaped as `\uXXXX`, so that it can neither start a new line nor hide itself.
 */
export function quote(text: string, max = 100): string {
  let shown = "";
  let count = 0;
  let cut = false;
  for (const character of text) {
    if (count === max) {
      cut = true;
      break;
    }
    shown += character;
    count++;
  }
  const escaped = shown.replace(/[^\x20-\x7e]|["\\]/g, (unit) =>
    unit === '"' || unit === "\\"
      ? `\\${unit}`
      : `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `"${escaped}"${cut ? "..." : ""}`;
}
/** Checks a bundle's version and returns it. Throws an Error that names `what` and the problem. */
export function checkBundleVersion(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`${what} is not a string`);
  if (Buffer.byteLength(value) > maxVersionBytes) {
    throw new Error(`${what} is longer than ${maxVersionBytes} bytes`);
  }
  if (parseVersion(value) === undefined) {
    throw new Error(`${what} ${quote(value)} is not a version`);
  }
  return value;
}

/** The x64 bundle is under 256 MiB unpacked and compresses to well under this; more means a second platform's files went in. */
export const maxReleaseFileBytes = 160 * 1024 * 1024;
export const maxReleaseListBytes = 4096;
export const releaseListFileName = "server-release.json";
/** The folder inside a server's data folder that holds its logs. */
export const logsFolderName = "logs";

export type ServerPlatform = `linux-${BundleArch}`;
export const serverPlatforms: readonly ServerPlatform[] = bundleArchs.map(
  (arch): ServerPlatform => `linux-${arch}`,
);

export interface ServerReleaseFile {
  name: string;
  size: number;
  sha256: string;
}

export interface ServerRelease {
  version: string;
  files: Record<ServerPlatform, ServerReleaseFile>;
}

export function serverReleaseFileName(version: string, arch: BundleArch): string {
  return `whaleshark-server-${version}-linux-${arch}.tar.gz`;
}

/** The one address the release file of `version` for `arch` is downloaded from. Throws for a version that is not a bundle's. */
export function serverReleaseUrl(version: string, arch: BundleArch): string {
  return releaseFileUrl(version, serverReleaseFileName(version, arch));
}

/** The address of a file of the release of `version`. Throws for a version that is not a bundle's. */
export function releaseFileUrl(version: string, name: string): string {
  checkBundleVersion(version, "The version");
  const tag = encodeURIComponent(`v${version}`);
  return `https://github.com/wilsonwan/whaleshark/releases/download/${tag}/${encodeURIComponent(name)}`;
}

/**
 * Reads the list of exactly this version's platforms. Throws an Error that names the first
 * problem, holding no text from `text`.
 */
export function parseServerRelease(text: string): ServerRelease {
  return parseRelease(text, true);
}

/** As `parseServerRelease`, for the list of a later release, which may hold more platforms. */
export function parseLaterServerRelease(text: string): ServerRelease {
  return parseRelease(text, false);
}

function parseRelease(text: string, exact: boolean): ServerRelease {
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
  if (
    exact &&
    (keys.length !== expected.length || keys.some((key, index) => key !== expected[index]))
  ) {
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
