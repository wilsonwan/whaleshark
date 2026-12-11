import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hashFile } from "../apps/server/src/bundle/manifest.ts";

const run = promisify(execFile);

export const nodeRuntimePath = fileURLToPath(
  new URL("../apps/server/node-runtime.json", import.meta.url),
);

/** Node's x64 archive is about 30 MiB, so a larger body is the wrong file. */
export const maxArchiveBytes = 100 * 1024 * 1024;
export const downloadTimeoutMs = 5 * 60_000;
const extractTimeoutMs = 2 * 60_000;

export interface NodeDownload {
  url: string;
  sha256: string;
}

export interface NodeRuntime {
  version: string;
  platforms: Record<string, NodeDownload>;
}

export function parseNodeRuntime(value: unknown): NodeRuntime {
  const record = asRecord(value, "node-runtime.json");
  const { version, platforms } = record;
  if (typeof version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) {
    throw new Error("node-runtime.json has no Node version");
  }
  const entries = Object.entries(asRecord(platforms, "The platforms of node-runtime.json")).map(
    ([name, entry]): [string, NodeDownload] => {
      const download = asRecord(entry, `The platform ${name}`);
      const { url, sha256 } = download;
      if (typeof url !== "string" || !url.startsWith("https://nodejs.org/dist/")) {
        throw new Error(`The URL of ${name} is not on https://nodejs.org/dist/`);
      }
      if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error(`The SHA-256 of ${name} is not 64 hex digits`);
      }
      return [name, { url, sha256 }];
    },
  );
  return { version, platforms: Object.fromEntries(entries) };
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not an object`);
  }
  return value as Record<string, unknown>;
}

export function readNodeRuntime(path: string = nodeRuntimePath): NodeRuntime {
  return parseNodeRuntime(JSON.parse(readFileSync(path, "utf8")));
}

/** The folder the downloaded archives are kept in, outside the checkout. */
export function nodeCacheDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const base = env.XDG_CACHE_HOME;
  const root = base !== undefined && isAbsolute(base) ? base : join(home, ".cache");
  return join(root, "whaleshark-build", "node");
}

export interface ArchiveOptions extends NodeDownload {
  cacheDir: string;
  maxBytes?: number;
  timeoutMs?: number;
}

function archiveName(url: string): string {
  const name = basename(new URL(url).pathname);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith(".")) {
    throw new Error(`The URL ${url} does not end in a file name`);
  }
  return name;
}

function mismatch(file: string, actual: string, expected: string): Error {
  return new Error(`${file} has SHA-256 ${actual}, not the pinned ${expected}`);
}

/**
 * The path of the archive in the cache, after its SHA-256 matched the pinned one. A cached file
 * is hashed again before it is used. A file with another hash is deleted and the call throws with
 * both hashes. A missing archive is downloaded to a `.partial` file, which is renamed into place
 * only when it matches; the download stops at `maxBytes` and after `timeoutMs`.
 */
export async function ensureArchive(options: ArchiveOptions): Promise<string> {
  const { url, sha256, cacheDir } = options;
  const maxBytes = options.maxBytes ?? maxArchiveBytes;
  const timeoutMs = options.timeoutMs ?? downloadTimeoutMs;
  const file = join(cacheDir, archiveName(url));
  mkdirSync(cacheDir, { recursive: true });
  const cached = lstatSync(file, { throwIfNoEntry: false });
  if (cached) {
    if (!cached.isFile()) throw new Error(`${file} is not a regular file`);
    const actual = hashFile(file, maxBytes);
    if (actual === sha256) return file;
    rmSync(file);
    if (actual === undefined) throw new Error(`${file} is larger than ${maxBytes} bytes`);
    throw mismatch(file, actual, sha256);
  }
  const partial = `${file}.${randomBytes(4).toString("hex")}.partial`;
  try {
    const actual = await download(url, partial, maxBytes, timeoutMs);
    if (actual !== sha256) throw mismatch(url, actual, sha256);
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  return file;
}

async function download(
  url: string,
  partial: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`The download of ${url} took longer than ${timeoutMs} ms`)),
    timeoutMs,
  );
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok || !response.body) {
      throw new Error(`The download of ${url} answered ${response.status}`);
    }
    const hash = createHash("sha256");
    const handle = await open(partial, "wx", 0o600);
    try {
      let received = 0;
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > maxBytes) {
          controller.abort();
          throw new Error(`The download of ${url} is larger than ${maxBytes} bytes`);
        }
        hash.update(chunk);
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    return hash.digest("hex");
  } finally {
    clearTimeout(timer);
  }
}

export interface ExtractedNode {
  node: string;
  license: string;
}

/**
 * Extracts only `bin/node` and `LICENSE` of the archive into `into`, with the system `tar`, and
 * returns their paths. Throws when either is missing or is not a regular file.
 */
export async function extractNode(
  archive: string,
  version: string,
  platform: string,
  into: string,
): Promise<ExtractedNode> {
  const root = `node-v${version}-${platform}`;
  await run("tar", ["-xf", archive, "-C", into, `${root}/bin/node`, `${root}/LICENSE`], {
    timeout: extractTimeoutMs,
  });
  const node = join(into, root, "bin", "node");
  const license = join(into, root, "LICENSE");
  for (const path of [node, license]) {
    if (!lstatSync(path).isFile()) throw new Error(`${path} in the archive is not a regular file`);
  }
  return { node, license };
}
