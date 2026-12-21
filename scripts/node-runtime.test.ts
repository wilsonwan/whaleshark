import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { serverPlatforms } from "../apps/server/src/bundle/release.ts";
import { withTimeout } from "../apps/server/src/test-support.ts";
import {
  ensureArchive,
  extractNode,
  nodeCacheDir,
  nodeRuntimePath,
  parseNodeRuntime,
  readNodeRuntime,
} from "./node-runtime.ts";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

let root: string;
let cache: string;
let http: Server | undefined;
let requests: number;
let responses: ServerResponse[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-nr-"));
  cache = join(root, "cache");
  requests = 0;
  responses = [];
});
afterEach(async () => {
  for (const response of responses) response.destroy();
  const closing = http;
  if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()));
  http = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function serve(handler: (response: ServerResponse) => void): Promise<string> {
  const server = createServer((_request, response) => {
    requests++;
    responses.push(response);
    handler(response);
  });
  http = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/node-v1.2.3-linux-x64.tar.xz`;
}

test("the pinned Node version is the one in .node-version", () => {
  const pinned = readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim();
  expect(readNodeRuntime().version).toBe(pinned);
});

test("the pinned archives are on nodejs.org, one for each platform the server is built for", () => {
  const runtime = readNodeRuntime(nodeRuntimePath);
  expect(Object.keys(runtime.platforms).sort()).toEqual([...serverPlatforms].sort());
  for (const platform of serverPlatforms) {
    expect(runtime.platforms[platform]?.url).toBe(
      `https://nodejs.org/dist/v${runtime.version}/node-v${runtime.version}-${platform}.tar.xz`,
    );
  }
});

test.each([
  [{}, "no Node version"],
  [{ version: "26.15", platforms: {} }, "no Node version"],
  [{ version: "26.15.1", platforms: [] }, "not an object"],
  [
    {
      version: "26.15.1",
      platforms: { "linux-x64": { url: "http://evil/x.tar.xz", sha256: "0" } },
    },
    "not on https://nodejs.org/dist/",
  ],
  [
    {
      version: "26.15.1",
      platforms: { "linux-x64": { url: "https://nodejs.org/dist/x.tar.xz", sha256: "abc" } },
    },
    "not 64 hex digits",
  ],
])("node-runtime.json %j is refused", (value, message) => {
  expect(() => parseNodeRuntime(value)).toThrow(message);
});

test("the cache folder follows an absolute XDG_CACHE_HOME and ignores a relative one", () => {
  expect(nodeCacheDir({ XDG_CACHE_HOME: "/x/cache" }, "/home/u")).toBe(
    "/x/cache/whaleshark-build/node",
  );
  expect(nodeCacheDir({ XDG_CACHE_HOME: "cache" }, "/home/u")).toBe(
    "/home/u/.cache/whaleshark-build/node",
  );
  expect(nodeCacheDir({}, "/home/u")).toBe("/home/u/.cache/whaleshark-build/node");
});

test("a download is kept when its SHA-256 matches, and reused without another request", async () => {
  const body = Buffer.from("an archive");
  const url = await serve((response) => response.end(body));
  const file = await ensureArchive({ url, sha256: sha(body), cacheDir: cache });
  expect(readFileSync(file)).toEqual(body);
  expect(readdirSync(cache)).toEqual(["node-v1.2.3-linux-x64.tar.xz"]);
  expect(await ensureArchive({ url, sha256: sha(body), cacheDir: cache })).toBe(file);
  expect(requests).toBe(1);
});

test("a download with another SHA-256 is deleted and fails with both hashes", async () => {
  const url = await serve((response) => response.end("the wrong file"));
  const pinned = sha("the right file");
  const error = await ensureArchive({ url, sha256: pinned, cacheDir: cache }).catch(
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(sha("the wrong file"));
  expect((error as Error).message).toContain(pinned);
  expect(readdirSync(cache)).toEqual([]);
});

test("a body over the limit is cut off, and no file is left", async () => {
  let closedEarly: Promise<boolean> | undefined;
  const url = await serve((response) => {
    closedEarly = new Promise((resolve) =>
      response.once("close", () => resolve(!response.writableFinished)),
    );
    response.write(Buffer.alloc(64 * 1024));
    const more = () => {
      if (!response.destroyed && response.write(Buffer.alloc(64 * 1024))) setImmediate(more);
      else if (!response.destroyed) response.once("drain", more);
    };
    more();
  });
  await expect(
    ensureArchive({ url, sha256: sha("x"), cacheDir: cache, maxBytes: 1024 }),
  ).rejects.toThrow("larger than 1024 bytes");
  expect(
    await withTimeout(closedEarly as Promise<boolean>, 5000, "the server to see a close"),
  ).toBe(true);
  expect(readdirSync(cache)).toEqual([]);
});

test("a download that takes too long is stopped, and no file is left", async () => {
  const url = await serve((response) => {
    response.write("start");
  });
  await expect(
    ensureArchive({ url, sha256: sha("x"), cacheDir: cache, timeoutMs: 200 }),
  ).rejects.toThrow("took longer than 200 ms");
  expect(readdirSync(cache)).toEqual([]);
});

test("a damaged cached file is deleted and fails without a request", async () => {
  const body = Buffer.from("an archive");
  const url = await serve((response) => response.end(body));
  mkdirSync(cache);
  const file = join(cache, "node-v1.2.3-linux-x64.tar.xz");
  writeFileSync(file, "damaged");
  const error = await ensureArchive({ url, sha256: sha(body), cacheDir: cache }).catch(
    (caught: unknown) => caught,
  );
  expect((error as Error).message).toContain(sha("damaged"));
  expect((error as Error).message).toContain(sha(body));
  expect(existsSync(file)).toBe(false);
  expect(requests).toBe(0);
});

test("a cached file over the limit is deleted and fails without a request", async () => {
  const url = await serve((response) => response.end());
  mkdirSync(cache);
  const file = join(cache, "node-v1.2.3-linux-x64.tar.xz");
  writeFileSync(file, Buffer.alloc(2048));
  await expect(
    ensureArchive({ url, sha256: sha("x"), cacheDir: cache, maxBytes: 1024 }),
  ).rejects.toThrow("larger than 1024 bytes");
  expect(existsSync(file)).toBe(false);
  expect(requests).toBe(0);
});

test("a cached name that is a link is refused and its target is left alone", async () => {
  const url = await serve((response) => response.end());
  mkdirSync(cache);
  const target = join(root, "target");
  writeFileSync(target, "kept");
  symlinkSync(target, join(cache, "node-v1.2.3-linux-x64.tar.xz"));
  await expect(ensureArchive({ url, sha256: sha("kept"), cacheDir: cache })).rejects.toThrow(
    "not a regular file",
  );
  expect(readFileSync(target, "utf8")).toBe("kept");
  expect(requests).toBe(0);
});

function makeArchive(files: Record<string, string>, links: Record<string, string> = {}): string {
  const source = join(root, "source");
  mkdirSync(source, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(source, path, ".."), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(join(source, path, ".."), { recursive: true });
    symlinkSync(target, join(source, path));
  }
  const archive = join(root, "node.tar.xz");
  execFileSync("tar", ["-cJf", archive, "-C", source, "node-v1.2.3-linux-x64"]);
  return archive;
}

test("only bin/node and LICENSE are extracted", async () => {
  const archive = makeArchive({
    "node-v1.2.3-linux-x64/bin/node": "binary",
    "node-v1.2.3-linux-x64/bin/npm": "npm",
    "node-v1.2.3-linux-x64/LICENSE": "licence",
    "node-v1.2.3-linux-x64/include/node.h": "header",
  });
  const into = join(root, "out");
  mkdirSync(into);
  const { node, license } = await extractNode(archive, "1.2.3", "linux-x64", into);
  expect(readFileSync(node, "utf8")).toBe("binary");
  expect(readFileSync(license, "utf8")).toBe("licence");
  expect(existsSync(join(into, "node-v1.2.3-linux-x64", "bin", "npm"))).toBe(false);
  expect(existsSync(join(into, "node-v1.2.3-linux-x64", "include"))).toBe(false);
});

test("an archive without the licence fails", async () => {
  const archive = makeArchive({ "node-v1.2.3-linux-x64/bin/node": "binary" });
  const into = join(root, "out");
  mkdirSync(into);
  await expect(extractNode(archive, "1.2.3", "linux-x64", into)).rejects.toThrow();
});

test("a bin/node that is a link in the archive fails", async () => {
  const archive = makeArchive(
    { "node-v1.2.3-linux-x64/LICENSE": "licence" },
    { "node-v1.2.3-linux-x64/bin/node": "/bin/sh" },
  );
  const into = join(root, "out");
  mkdirSync(into);
  await expect(extractNode(archive, "1.2.3", "linux-x64", into)).rejects.toThrow(
    "not a regular file",
  );
});
