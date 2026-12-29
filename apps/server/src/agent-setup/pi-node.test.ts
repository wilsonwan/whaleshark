import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { nodeForPi, nodeScript } from "./pi-node.ts";

const run = promisify(execFile);
const version = "24.1.0";
const platform = `linux-${process.arch}`;
let root: string;
let server: Server;
let dist: string;
let asked: string[];
let sha256: string;
let answer: (response: ServerResponse) => void;

/** A program that answers as Node.js of the version does to the script's question. */
function standIn(folder: string, major: number, minor: number, npm = true) {
  mkdirSync(folder, { recursive: true });
  const enough = major > 22 || (major === 22 && minor >= 19);
  writeFileSync(join(folder, "node"), `#!/bin/sh\nexit ${enough ? 0 : 1}\n`, { mode: 0o700 });
  if (npm) writeFileSync(join(folder, "npm"), "#!/bin/sh\n", { mode: 0o700 });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pi-node-"));
  const name = `node-v${version}-${platform}`;
  standIn(join(root, name, "bin"), 24, 1);
  const archive = join(root, "archive.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", root, name]);
  sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
  asked = [];
  answer = (response) => response.end(readFileSync(archive));
  server = createServer((request, response) => {
    asked.push(request.url!);
    answer(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  dist = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

function program(folders: string[] = [], sum = sha256) {
  const script = nodeScript({ version, sha256: { x64: sum, arm64: sum } }, dist);
  return [
    "/bin/bash",
    ["-c", `set -eo pipefail\n${script}command -v node`],
    { env: { HOME: join(root, "home"), PATH: [...folders, tools()].join(":") } },
  ] as const;
}

const provide = (...options: Parameters<typeof program>) => run(...program(...options));

/** The system's tools without any Node.js that this computer has. */
function tools() {
  const folder = join(root, "tools");
  mkdirSync(folder, { recursive: true });
  for (const tool of [
    ..."curl tar gzip sha256sum uname rm mkdir mv ln".split(" "),
    ..."sh bash cat".split(" "),
  ])
    writeFileSync(join(folder, tool), `#!/bin/sh\nexec /usr/bin/${tool} "$@"\n`, { mode: 0o700 });
  return folder;
}

const piNode = () => join(root, "home", ".local/share/pi-node");
const provided = () => join(piNode(), "current/bin/node");
const last = (text: string) => text.trim().split("\n").at(-1);

test("without Node.js it gets one in the folder that Pi looks in, once", async () => {
  expect(last((await provide()).stdout)).toBe(provided());
  expect(readdirSync(piNode()).toSorted()).toEqual(["current", `node-v${version}-${platform}`]);
  expect(asked).toEqual([`/v${version}/node-v${version}-${platform}.tar.gz`]);
  expect(last((await provide()).stdout)).toBe(provided());
  expect(asked).toHaveLength(1);
});

test("a Node.js that is good enough is used and nothing is downloaded", async () => {
  const system = join(root, "system");
  standIn(system, 22, 19);
  expect(last((await provide([system])).stdout)).toBe(join(system, "node"));
  expect(asked).toEqual([]);
});

test.each([
  ["is too old", 22, 18, true],
  ["has no npm", 24, 0, false],
])("a Node.js that %s stays, and Pi gets its own", async (_, major, minor, npm) => {
  const system = join(root, "system");
  standIn(system, major, minor, npm);
  const before = readFileSync(join(system, "node"), "utf8");
  expect(last((await provide([system])).stdout)).toBe(provided());
  expect(readFileSync(join(system, "node"), "utf8")).toBe(before);
});

test("a download with another checksum is refused and leaves nothing behind", async () => {
  await expect(provide([], "0".repeat(64))).rejects.toMatchObject({
    code: 1,
    stderr: "The checksum of the downloaded Node.js is wrong\n",
  });
  expect(readdirSync(piNode())).toEqual([]);
  expect(last((await provide()).stdout)).toBe(provided());
});

test("a download that is ended or fails in the middle leaves nothing behind, and the next one works", async () => {
  const half = (response: ServerResponse) => {
    response.writeHead(200, { "content-length": 1000 });
    response.write("half");
  };
  const partial = () => readdirSync(piNode()).filter((name) => name.startsWith(".partial-"));
  answer = half;
  const [command, args, options] = program();
  const child = spawn(command, args, { ...options, detached: true });
  const ended = once(child, "exit");
  await vi.waitFor(() => {
    expect(partial()).toHaveLength(1);
    expect(readdirSync(join(piNode(), partial()[0]!))).toEqual(["node.tar.gz"]);
  });
  process.kill(-child.pid!, "SIGTERM");
  expect(await ended).toEqual([null, "SIGTERM"]);
  expect(readdirSync(piNode())).toEqual([]);

  answer = (response) => {
    half(response);
    setTimeout(() => response.destroy(), 50);
  };
  await expect(provide()).rejects.toMatchObject({ code: 18 });
  expect(readdirSync(piNode())).toEqual([]);

  answer = (response) => response.end(readFileSync(join(root, "archive.tar.gz")));
  expect(last((await provide()).stdout)).toBe(provided());
});

test("what Pi runs is a pinned release from nodejs.org", () => {
  expect(nodeForPi).toMatch(/"https:\/\/nodejs\.org\/dist\/v24\.\d+\.\d+\/\$node_name\.tar\.gz"/);
  expect(nodeForPi.match(/node_sha256=[0-9a-f]{64}/g)).toHaveLength(2);
});
