import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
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
import { afterEach, beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import { serverPlatforms } from "../apps/server/src/bundle/release.ts";
import { withTimeout } from "../apps/server/src/test-support.ts";
import { debPackage } from "./test-deb.ts";
import {
  debFiles,
  ensureArchive,
  reachPause,
  extractLibrary,
  extractNode,
  extractPatchelf,
  findLibrariesBeside,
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
  expect(Object.keys(runtime.platforms).sort()).toEqual([...serverPlatforms, "win32-x64"].sort());
  for (const platform of serverPlatforms) {
    expect(runtime.platforms[platform]?.url).toBe(
      `https://nodejs.org/dist/v${runtime.version}/node-v${runtime.version}-${platform}.tar.xz`,
    );
  }
  expect(runtime.platforms["win32-x64"]?.url).toBe(
    `https://nodejs.org/dist/v${runtime.version}/node-v${runtime.version}-win-x64.zip`,
  );
});

test("the library and patchelf are pinned for each platform the server is built for", () => {
  const { library, patchelf } = readNodeRuntime();
  for (const { platforms } of [library, patchelf])
    expect(Object.keys(platforms).sort()).toEqual([...serverPlatforms].sort());
  expect(library.platforms["linux-x64"]?.file).toContain("/x86_64-linux-gnu/");
  expect(library.platforms["linux-arm64"]?.file).toContain("/aarch64-linux-gnu/");
  expect(patchelf.platforms["linux-x64"]?.url).toMatch(/-x86_64\.tar\.gz$/);
  expect(patchelf.platforms["linux-arm64"]?.url).toMatch(/-aarch64\.tar\.gz$/);
});

test.each([
  ["library", undefined, "The library of node-runtime.json is not an object"],
  ["library", { platforms: {} }, "no library version"],
  [
    "library",
    { version: "1", platforms: { "linux-x64": { url: "https://evil/x", sha256: "0" } } },
    "not on https://snapshot.debian.org/file/",
  ],
  [
    "library",
    {
      version: "1",
      platforms: {
        "linux-x64": {
          url: "https://snapshot.debian.org/file/a",
          sha256: "0".repeat(64),
          file: "usr/lib/../../etc/passwd",
        },
      },
    },
    "The library of linux-x64 has no path",
  ],
  ["patchelf", undefined, "The patchelf of node-runtime.json is not an object"],
  ["patchelf", { version: "0.18", platforms: {} }, "no patchelf version"],
  [
    "patchelf",
    { version: "0.18.0", platforms: { "linux-x64": { url: "https://evil/x", sha256: "0" } } },
    "not on https://github.com/NixOS/patchelf/",
  ],
])("a node-runtime.json whose %s is %j is refused", (part, value, message) => {
  const runtime = JSON.parse(readFileSync(nodeRuntimePath, "utf8")) as Record<string, unknown>;
  expect(() => parseNodeRuntime({ ...runtime, [part]: value })).toThrow(message);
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

test.each([
  [2, "kept"],
  [3, "given up"],
])(
  "a server that drops the connection %i times is asked three times at most: %s",
  async (drops) => {
    reachPause.ms = 1;
    onTestFinished(() => void (reachPause.ms = 2000));
    const body = Buffer.from("an archive");
    const url = await serve((response) =>
      requests <= drops ? response.destroy() : response.end(body),
    );
    const file = ensureArchive({ url, sha256: sha(body), cacheDir: cache });
    if (drops < 3) expect(readFileSync(await file)).toEqual(body);
    else await expect(file).rejects.toThrow("fetch failed");
    expect(requests).toBe(3);
  },
);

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

const libraryFile = "usr/lib/x86_64-linux-gnu/libatomic.so.1.2.0";

function tarOf(archive: string, files: Record<string, string>, link?: [string, string]): string {
  const source = mkdtempSync(join(root, "tar-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(source, path, ".."), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  if (link) {
    mkdirSync(join(source, link[0], ".."), { recursive: true });
    symlinkSync(link[1], join(source, link[0]));
  }
  execFileSync("tar", ["-caf", archive, "-C", source, "."]);
  return archive;
}

test("only the library is extracted from the Debian package", async () => {
  const data = tarOf(join(root, "data.tar.xz"), {
    [libraryFile]: "library",
    "usr/share/doc/libatomic1/copyright": "notice",
  });
  const deb = join(root, "library");
  writeFileSync(
    deb,
    debPackage([
      ["debian-binary", Buffer.from("2.0")],
      ["data.tar.xz", readFileSync(data)],
    ]),
  );
  const into = join(root, "out");
  mkdirSync(into);
  expect(readFileSync(await extractLibrary(deb, libraryFile, into), "utf8")).toBe("library");
  expect(existsSync(join(into, "usr/share"))).toBe(false);
});

test("a library that is a link in the package fails", async () => {
  const data = tarOf(join(root, "data.tar.xz"), {}, [libraryFile, "/etc/passwd"]);
  const deb = join(root, "library");
  writeFileSync(deb, debPackage([["data.tar.xz", readFileSync(data)]]));
  const into = join(root, "out");
  mkdirSync(into);
  await expect(extractLibrary(deb, libraryFile, into)).rejects.toThrow("not a regular file");
});

test("a file that is not a whole Debian package with files is refused", () => {
  expect(() => debFiles(Buffer.from("<html>"))).toThrow("not a Debian package");
  expect(() => debFiles(debPackage([["control.tar.xz", Buffer.from("x")]]))).toThrow(
    "holds no data.tar.xz",
  );
  const cut = debPackage([["data.tar.xz", Buffer.from("files")]]).subarray(0, -4);
  expect(() => debFiles(cut)).toThrow("holds no data.tar.xz");
});

test("only the program of patchelf is extracted, and it is asked for the folder of the file", async () => {
  const archive = tarOf(join(root, "patchelf.tar.gz"), {
    "bin/patchelf": `#!/bin/sh\nprintf '%s\\n' "$@" > '${join(root, "asked")}'\n`,
    "share/doc/README.md": "read me",
  });
  const into = join(root, "out");
  mkdirSync(into);
  const patchelf = await extractPatchelf(archive, into);
  expect(existsSync(join(into, "share"))).toBe(false);
  chmodSync(patchelf, 0o755);
  await findLibrariesBeside("/a/node", patchelf);
  expect(readFileSync(join(root, "asked"), "utf8")).toBe("--set-rpath\n$ORIGIN\n/a/node\n");
});
