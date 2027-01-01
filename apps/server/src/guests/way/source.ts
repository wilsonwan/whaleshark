import { folderMode } from "../../private-files.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { z } from "zod";
import { releaseFileUrl } from "../../bundle/release.ts";

/** The file of a server bundle that names the program of the same release. */
export const wayListName = "guest-way.json";
const maxPackedBytes = 24 * 1024 * 1024;
const maxProgramBytes = 64 * 1024 * 1024;
const fetchMs = 10 * 60_000;

const contents = (most: number) => ({
  size: z.int().min(1).max(most),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export const wayListSchema = z.strictObject({
  version: z.string().max(64),
  /** The file as it lies in the release, packed with gzip. */
  name: z.string().regex(/^whaleshark-guest-way-[\w.+-]+\.gz$/),
  ...contents(maxPackedBytes),
  program: z.strictObject(contents(maxProgramBytes)),
});
export type WayList = z.output<typeof wayListSchema>;

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const isRight = (bytes: Uint8Array, { size, sha256 }: { size: number; sha256: string }) =>
  bytes.length === size && hash(bytes) === sha256;

export const ownBuildText =
  "This server was built without the program that lets guests in from outside. Install a released version.";

export interface WaySource {
  /** Why there is no program for this server, or undefined. */
  problem(): string | undefined;
  /** Where the program lies, or undefined when it has to be fetched first. */
  path(): string | undefined;
  /** Gets the program from the release of this server. Rejects when that is not what came. */
  fetch(signal: AbortSignal): Promise<string>;
}

export type Get = (url: string, signal: AbortSignal) => Promise<Response>;
const getOverHttps: Get = (url, signal) => fetch(url, { signal });

async function read(response: Response, most: number): Promise<Buffer> {
  if (!response.ok || !response.body) throw new Error(`The release answered ${response.status}`);
  const chunks: Uint8Array[] = [];
  let held = 0;
  for await (const chunk of response.body) {
    held += chunk.length;
    if (held > most) throw new Error("The file is longer than it must be");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Keeps the program that `list` names in `folder`, and no other. */
export function releasedWay(folder: string, list: WayList, get: Get = getOverHttps): WaySource {
  const path = join(folder, `program-${list.program.sha256}`);
  return {
    problem: () => undefined,
    path() {
      try {
        return isRight(readFileSync(path), list.program) ? path : undefined;
      } catch {
        return undefined;
      }
    },
    async fetch(signal) {
      const packed = await read(
        await get(
          releaseFileUrl(list.version, list.name),
          AbortSignal.any([signal, AbortSignal.timeout(fetchMs)]),
        ),
        list.size,
      );
      if (!isRight(packed, list)) throw new Error("The file is not the one of this release");
      const program = await promisify(gunzip)(packed, { maxOutputLength: list.program.size });
      if (!isRight(program, list.program)) throw new Error("The program is not the right one");
      signal.throwIfAborted();
      mkdirSync(folder, { recursive: true, mode: folderMode(folder) });
      for (const name of readdirSync(folder))
        if (name.startsWith("program-")) rmSync(join(folder, name), { recursive: true });
      const partial = `${path}.part`;
      await writeFile(partial, program, { mode: 0o500, flag: "wx" });
      renameSync(partial, path);
      return path;
    },
  };
}

/** The program that `pnpm way build` left in a checkout, for whoever works on it. */
function ownWay(moduleUrl: string): WaySource {
  const path = fileURLToPath(
    new URL(
      `../../../../guest-way/dist/whaleshark-guest-way-linux-${process.arch}`,
      new URL(".", moduleUrl),
    ),
  );
  const there = () => (existsSync(path) ? path : undefined);
  return {
    problem: () => (there() ? undefined : ownBuildText),
    path: there,
    fetch: () => Promise.reject(new Error(ownBuildText)),
  };
}

/** The program of this very server: a bundle names it in a file beside `lib`. */
export function waySource(folder: string, moduleUrl: string = import.meta.url): WaySource {
  if (extname(new URL(moduleUrl).pathname) === ".ts") return ownWay(moduleUrl);
  const list = new URL(`../${wayListName}`, moduleUrl);
  if (existsSync(list))
    return releasedWay(folder, wayListSchema.parse(JSON.parse(readFileSync(list, "utf8"))));
  return {
    problem: () => ownBuildText,
    path: () => undefined,
    fetch: () => Promise.reject(new Error(ownBuildText)),
  };
}
