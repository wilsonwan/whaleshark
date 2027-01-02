import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { downloadsFolder } from "../apps/server/src/devices/video-program.ts";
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

/** A Debian package that holds a library Node needs, and the path of the library in it. */
export interface LibraryDownload extends NodeDownload {
  file: string;
}

export interface NodeRuntime {
  version: string;
  platforms: Record<string, NodeDownload>;
  /** The `libatomic` that Node links to, which a bare system does not have. */
  library: { version: string; platforms: Record<string, LibraryDownload> };
  /** The program that makes Node look for the library in its own folder. It is not shipped. */
  patchelf: { version: string; platforms: Record<string, NodeDownload> };
}

function parseDownloads(value: unknown, what: string, base: string): Record<string, NodeDownload> {
  const entries = Object.entries(asRecord(value, `The platforms of ${what}`)).map(
    ([name, entry]): [string, NodeDownload] => {
      const { url, sha256 } = asRecord(entry, `The platform ${name}`);
      if (typeof url !== "string" || !url.startsWith(base)) {
        throw new Error(`The URL of ${name} is not on ${base}`);
      }
      if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error(`The SHA-256 of ${name} is not 64 hex digits`);
      }
      return [name, { url, sha256 }];
    },
  );
  return Object.fromEntries(entries);
}

function parseVersion(value: unknown, what: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`node-runtime.json has no ${what} version`);
  }
  return value;
}

export function parseNodeRuntime(value: unknown): NodeRuntime {
  const record = asRecord(value, "node-runtime.json");
  const threeNumbers = /^[0-9]+\.[0-9]+\.[0-9]+$/;
  const version = parseVersion(record.version, "Node", threeNumbers);
  const platforms = parseDownloads(
    record.platforms,
    "node-runtime.json",
    "https://nodejs.org/dist/",
  );
  const library = asRecord(record.library, "The library of node-runtime.json");
  const files = asRecord(library.platforms, "The platforms of the library");
  const packages = Object.entries(
    parseDownloads(files, "the library", "https://snapshot.debian.org/file/"),
  ).map(([name, download]): [string, LibraryDownload] => {
    const { file } = asRecord(files[name], `The platform ${name}`);
    if (
      typeof file !== "string" ||
      !/^usr\/lib\/[a-z0-9_-]+\/libatomic\.so\.1[.0-9]*$/.test(file)
    ) {
      throw new Error(`The library of ${name} has no path`);
    }
    return [name, { ...download, file }];
  });
  const patchelf = asRecord(record.patchelf, "The patchelf of node-runtime.json");
  return {
    version,
    platforms,
    library: {
      version: parseVersion(library.version, "library", /^[0-9][0-9A-Za-z.+~-]*$/),
      platforms: Object.fromEntries(packages),
    },
    patchelf: {
      version: parseVersion(patchelf.version, "patchelf", threeNumbers),
      platforms: parseDownloads(
        patchelf.platforms,
        "patchelf",
        "https://github.com/NixOS/patchelf/releases/download/",
      ),
    },
  };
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

export function nodeCacheDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return downloadsFolder(env, home);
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

/** How often a server that could not be reached is asked, and how long to wait in between. */
const reachTries = 3;
export const reachPause = { ms: 2000 };

/**
 * The answer of the server. Only a failure to reach it is tried again, since that passes by itself:
 * an answer with an error, a wrong hash and the time limit are not.
 */
async function reach(url: string, signal: AbortSignal): Promise<Response> {
  for (let tries = 1; ; tries++) {
    try {
      return await fetch(url, { signal });
    } catch (failure) {
      if (signal.aborted || tries >= reachTries) throw failure;
      await new Promise((done) => setTimeout(done, reachPause.ms));
    }
  }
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
    const response = await reach(url, controller.signal);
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
  return { node: regularFile(node), license: regularFile(license) };
}

function regularFile(path: string): string {
  if (!lstatSync(path).isFile()) throw new Error(`${path} in the archive is not a regular file`);
  return path;
}

const debStart = "!<arch>\n";
const debHeaderBytes = 60;
const debData = "data.tar.xz";

/** The `data.tar.xz` in the bytes of a Debian package, which is an `ar` archive. */
export function debFiles(deb: Buffer): Buffer {
  if (deb.subarray(0, debStart.length).toString("latin1") !== debStart) {
    throw new Error("The library's package is not a Debian package");
  }
  let at = debStart.length;
  while (at + debHeaderBytes <= deb.length) {
    const header = deb.subarray(at, at + debHeaderBytes).toString("latin1");
    const size = Number(header.slice(48, 58));
    const start = at + debHeaderBytes;
    if (!Number.isSafeInteger(size) || size < 0 || start + size > deb.length) break;
    if (header.slice(0, 16).trimEnd().replace(/\/$/, "") === debData) {
      return deb.subarray(start, start + size);
    }
    at = start + size + (size % 2);
  }
  throw new Error(`The library's package holds no ${debData}`);
}

/** Extracts only `file` of the Debian package `deb` into `into`, and returns its path. */
export async function extractLibrary(deb: string, file: string, into: string): Promise<string> {
  const data = join(into, debData);
  writeFileSync(data, debFiles(readFileSync(deb)));
  await run("tar", ["-xf", data, "-C", into, `./${file}`], { timeout: extractTimeoutMs });
  return regularFile(join(into, file));
}

/** Extracts only the program of a patchelf release into `into`, and returns its path. */
export async function extractPatchelf(archive: string, into: string): Promise<string> {
  const program = "bin/patchelf";
  await run("tar", ["-xf", archive, "-C", into, `./${program}`], { timeout: extractTimeoutMs });
  return regularFile(join(into, program));
}

/**
 * Makes the program at `path` look for its libraries in its own folder first. This is written in
 * the program, so what it starts does not inherit it, as it would a variable.
 */
export async function findLibrariesBeside(path: string, patchelf: string): Promise<void> {
  await run(patchelf, ["--set-rpath", "$ORIGIN", path], { timeout: extractTimeoutMs });
}
