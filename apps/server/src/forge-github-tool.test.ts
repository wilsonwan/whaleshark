import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DownloadCancelled, stallMs } from "./dictation/downloads.ts";
import {
  randomContent,
  serveContent,
  startLocalServer,
  TestClock,
  type LocalServer,
  type ServeOptions,
} from "./dictation/test-downloads.ts";
import { gitHubToolFor, gitHubToolVersion } from "./forge-github-tool-release.ts";
import { testRelease } from "./forge-github-tool-test-support.ts";
import { GitHubTool } from "./forge-github-tool.ts";

const program = randomContent(200_000);
const { archive, content, release } = testRelease(program);

let dataDir: string;
let clock: TestClock;
let logs: string[];
let server: LocalServer;
let tool: GitHubTool;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "gh-tool-"));
  clock = new TestClock();
  logs = [];
  server = await startLocalServer();
  serve();
  tool = open();
});

afterEach(async () => {
  tool.shutdown();
  await server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const open = (from = release) =>
  new GitHubTool({
    dataDir,
    release: from,
    source: server.source,
    clock,
    log: (line) => logs.push(line),
  });

function serve(options: ServeOptions = {}, body = content) {
  server.route(archive, (request, response) => serveContent(body, request, response, options));
}

const get = (signal = new AbortController().signal, onProgress = () => {}) =>
  tool.get(signal, onProgress);
const nothingToRun = () => expect(existsSync(tool.folder)).toBe(false);

test("the checked program is put in place alone, for this user only, and once", async () => {
  const seen: number[] = [];
  await tool.get(new AbortController().signal, (received) => seen.push(received));
  expect(readFileSync(tool.path)).toEqual(program);
  expect(statSync(tool.path).mode & 0o777).toBe(0o700);
  expect(readdirSync(join(dataDir, "github-tool"))).toEqual(["bin"]);
  expect(readdirSync(tool.folder)).toEqual(["gh"]);
  expect(seen.at(-1)).toBe(content.length);
  await get();
  expect(server.requests).toHaveLength(1);
});

test("two calls at once share one download", async () => {
  await Promise.all([get(), get()]);
  expect(server.requests).toHaveLength(1);
});

test("an interrupted download leaves nothing to run, and goes on where it stopped", async () => {
  serve({ endAfter: 50_000 });
  await expect(get()).rejects.toMatchObject({
    code: "download_failed",
    message: expect.stringContaining("is on the internet"),
  });
  nothingToRun();
  serve();
  await get();
  expect(server.requests.at(-1)?.range).toMatch(/^bytes=[1-9]\d*-$/);
  expect(readFileSync(tool.path)).toEqual(program);
});

test("a download that is not the published one is refused and deleted", async () => {
  serve({}, randomContent(content.length));
  await expect(get()).rejects.toMatchObject({ code: "checksum_mismatch" });
  nothingToRun();
  expect(readdirSync(join(dataDir, "github-tool"))).toEqual([]);
  serve();
  await get();
  expect(readFileSync(tool.path)).toEqual(program);
});

test("an archive without the right program puts nothing in place", async () => {
  tool = open({ ...release, program: { ...release.program, sha256: "0".repeat(64) } });
  await expect(get()).rejects.toMatchObject({ code: "checksum_mismatch" });
  nothingToRun();
});

test("a cancel ends the download and deletes what arrived", async () => {
  serve({ holdAfter: 50_000 });
  const controller = new AbortController();
  const part = join(dataDir, "github-tool", `${release.archive.file}.part`);
  const getting = tool.get(controller.signal, () => {});
  void vi
    .waitFor(() => expect(statSync(part).size).toBeGreaterThan(0))
    .then(() => controller.abort(new DownloadCancelled()));
  await expect(getting).rejects.toThrow(DownloadCancelled);
  expect(existsSync(part)).toBe(false);
  nothingToRun();
});

test("a download without data for a minute fails", async () => {
  serve({ holdAfter: 50_000 });
  const part = join(dataDir, "github-tool", `${release.archive.file}.part`);
  const getting = get();
  void vi
    .waitFor(() => expect(statSync(part).size).toBe(50_000))
    .then(() => clock.advance(stallMs));
  await expect(getting).rejects.toMatchObject({ code: "download_failed" });
  expect(logs.join("\n")).toContain("No data for 60 seconds");
});

test("a program that is damaged or cannot run is replaced", async () => {
  await get();
  writeFileSync(tool.path, "half");
  await get();
  expect(readFileSync(tool.path)).toEqual(program);
  chmodSync(tool.path, 0o600);
  await get();
  expect(statSync(tool.path).mode & 0o777).toBe(0o700);
});

test("an earlier release stays until the new one is there, and one failure changes nothing", async () => {
  mkdirSync(tool.folder, { recursive: true });
  writeFileSync(tool.path, "earlier", { mode: 0o700 });
  server.route(archive, (_request, response) => void response.writeHead(503).end());
  tool.renew();
  await vi.waitFor(() => expect(logs.join("\n")).toContain("Cannot install"));
  expect(readFileSync(tool.path, "utf8")).toBe("earlier");
  serve();
  tool.renew();
  expect(server.requests).toHaveLength(1);
  tool = open();
  tool.renew();
  await vi.waitFor(() => expect(readFileSync(tool.path)).toEqual(program));
});

test("the releases are GitHub's own for the processors a server runs on, and for no other", () => {
  for (const [arch, name] of [
    ["x64", "amd64"],
    ["arm64", "arm64"],
  ] as const) {
    const found = gitHubToolFor("linux", arch)!;
    expect(found.archive.url).toBe(
      `https://github.com/cli/cli/releases/download/v${gitHubToolVersion}/gh_${gitHubToolVersion}_linux_${name}.tar.gz`,
    );
    for (const { sha256 } of [found.archive, found.program])
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(gitHubToolFor("linux", "riscv64")).toBeUndefined();
  expect(gitHubToolFor("darwin", "arm64")).toBeUndefined();
});
