import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DownloadSource } from "./download-source.ts";
import {
  DownloadCancelled,
  DownloadError,
  Downloader,
  maxRedirects,
  openPartFile,
  readFreeSpace,
  reservedBytes,
  stallMs,
  type OpenPart,
} from "./downloads.ts";
import { readJsonFile } from "./json-file.ts";
import { ModelFiles } from "./model-files.ts";
import type { ModelFile } from "./models.ts";
import {
  TestClock,
  chunkedSource,
  filePath,
  randomContent,
  serveContent,
  startLocalServer,
  testFile,
  type LocalServer,
  type ServeOptions,
} from "./test-downloads.ts";

let data: string;
let logs: string[];
let server: LocalServer;
let clock: TestClock;
let umask: number;

const content = randomContent(300 * 1024);
const file = testFile("model", content);
const secondContent = randomContent(100 * 1024);
const second = testFile("second", secondContent);

beforeEach(async () => {
  data = mkdtempSync(join(tmpdir(), "ws-downloads-"));
  logs = [];
  clock = new TestClock();
  server = await startLocalServer();
  umask = process.umask(0);
});

afterEach(async () => {
  process.umask(umask);
  await server.close();
  rmSync(data, { recursive: true, force: true });
});

function setup(
  options: {
    list?: ModelFile[];
    source?: DownloadSource;
    freeSpace?: (path: string) => Promise<number | undefined>;
    openPart?: OpenPart;
  } = {},
) {
  const models = new ModelFiles({
    dataDir: data,
    files: options.list ?? [file, second],
    log: (line) => logs.push(line),
  });
  const downloader = new Downloader({
    folder: models,
    source: options.source ?? server.source,
    clock,
    freeSpace: options.freeSpace,
    openPart: options.openPart,
    log: (line) => logs.push(line),
  });
  return { models, downloader };
}

function serve(target: ModelFile, body: Buffer, options?: ServeOptions) {
  server.route(filePath(target), (request, response) =>
    serveContent(body, request, response, options),
  );
}

function run(
  downloader: Downloader,
  files: ModelFile[],
  signal = new AbortController().signal,
  progress: [number, number][] = [],
) {
  return downloader.download(files, {
    signal,
    onProgress: (received, total) => progress.push([received, total]),
  });
}

async function writeThrough(part: string, append: boolean): Promise<void> {
  const writer = await openPartFile(part, append);
  await writer.write(Buffer.from("new"));
  await writer.close();
  expect(lstatSync(part).isFile()).toBe(true);
  expect(readFileSync(part, "utf8")).toBe("new");
}

function sizeOf(path: string): number {
  return statSync(path).size;
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("It did not fail");
    },
    (error: unknown) => error,
  );
}

test("a full download writes the file with mode 0600, records it and reports progress to the end", async () => {
  const { models, downloader } = setup();
  serve(file, content);
  const progress: [number, number][] = [];
  await run(downloader, [file], undefined, progress);
  expect(models.isPresent(file)).toBe(true);
  expect(await models.verify(file)).toBe(true);
  expect(existsSync(`${models.path(file)}.part`)).toBe(false);
  expect(statSync(models.path(file)).mode & 0o777).toBe(0o600);
  expect(statSync(models.directory).mode & 0o777).toBe(0o700);
  expect(statSync(join(data, "dictation")).mode & 0o777).toBe(0o700);
  expect(progress.at(-1)).toEqual([file.bytes, file.bytes]);
  expect(server.requests.map((request) => request.range)).toEqual([undefined]);
  expect(logs).toEqual([`Downloading ${file.file}`, `Downloaded ${file.file}`]);
});

test("it records the size and time of the file it downloaded", async () => {
  const { models, downloader } = setup();
  serve(file, content);
  await run(downloader, [file]);
  const stats = statSync(models.path(file));
  expect(readJsonFile(join(models.directory, "checked.json"))).toEqual({
    [file.file]: { size: stats.size, mtimeMs: stats.mtimeMs },
  });
});

test("files are downloaded in order, and a file already present is not asked for but counts as received", async () => {
  const { models, downloader } = setup();
  serve(file, content);
  serve(second, secondContent);
  models.prepare();
  writeFileSync(models.path(file), content);
  const progress: [number, number][] = [];
  await run(downloader, [file, second], undefined, progress);
  expect(server.requests.map((request) => request.path)).toEqual([filePath(second)]);
  expect(progress[0]![0]).toBeGreaterThanOrEqual(file.bytes);
  expect(progress.at(-1)).toEqual([file.bytes + second.bytes, file.bytes + second.bytes]);
  expect(models.isPresent(second)).toBe(true);
});

test("files are downloaded in the order given", async () => {
  const { downloader } = setup();
  serve(file, content);
  serve(second, secondContent);
  await run(downloader, [second, file]);
  expect(server.requests.map((request) => request.path)).toEqual([
    filePath(second),
    filePath(file),
  ]);
});

test("a download that the server cuts short keeps its part, and the next call asks for the rest and appends", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  serve(file, content, { endAfter: 100 * 1024 });
  const error = await failure(run(downloader, [file]));
  expect(error).toBeInstanceOf(DownloadError);
  expect((error as DownloadError).code).toBe("download_failed");
  const kept = sizeOf(part);
  expect(kept).toBeGreaterThan(0);
  expect(kept).toBeLessThan(file.bytes);
  expect(statSync(part).mode & 0o777).toBe(0o600);

  serve(file, content);
  await run(downloader, [file]);
  expect(server.requests.map((request) => request.range)).toEqual([undefined, `bytes=${kept}-`]);
  expect(models.isPresent(file)).toBe(true);
  expect(await models.verify(file)).toBe(true);
  expect(existsSync(part)).toBe(false);
});

test("a part kept with a wider mode is set to mode 0600", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  models.prepare();
  writeFileSync(part, content.subarray(0, 1000), { mode: 0o644 });
  serve(file, content, { endAfter: 100 * 1024 });
  expect(await failure(run(downloader, [file]))).toMatchObject({ code: "download_failed" });
  expect(sizeOf(part)).toBeGreaterThan(1000);
  expect(statSync(part).mode & 0o777).toBe(0o600);
});

test("a part that is a symbolic link is replaced, and the link's target is untouched", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  const target = join(data, "elsewhere");
  writeFileSync(target, "keep me", { mode: 0o644 });
  models.prepare();
  symlinkSync(target, part);
  serve(file, content);
  await run(downloader, [file]);
  expect(await models.verify(file)).toBe(true);
  expect(readFileSync(target, "utf8")).toBe("keep me");
  expect(statSync(target).mode & 0o777).toBe(0o644);
});

test("a part opened to append through a symbolic link is replaced, and the link's target is untouched", async () => {
  const part = join(data, "model.part");
  const target = join(data, "elsewhere");
  writeFileSync(target, "keep me");
  symlinkSync(target, part);
  await writeThrough(part, true);
  expect(readFileSync(target, "utf8")).toBe("keep me");
});

test("a part that is a folder is replaced", async () => {
  const part = join(data, "model.part");
  mkdirSync(join(part, "inside"), { recursive: true });
  await writeThrough(part, true);
});

test("a part that is a socket is replaced", async () => {
  const part = join(data, "model.part");
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(part, resolve));
  try {
    await writeThrough(part, false);
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
});

test("a part that is a FIFO no one reads is replaced, and the open does not wait for a reader", async () => {
  const part = join(data, "model.part");
  execFileSync("mkfifo", [part]);
  await writeThrough(part, true);
});

test("a connection destroyed by the server fails the download as download_failed", async () => {
  const { downloader } = setup();
  serve(file, content, { destroyAfter: 100 * 1024 });
  expect(await failure(run(downloader, [file]))).toMatchObject({ code: "download_failed" });
});

test("a server that ignores Range and answers 200 makes the download start again from zero", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  models.prepare();
  writeFileSync(part, Buffer.alloc(1000, 7));
  serve(file, content, { ignoreRange: true });
  await run(downloader, [file]);
  expect(server.requests.map((request) => request.range)).toEqual(["bytes=1000-"]);
  expect(await models.verify(file)).toBe(true);
});

test("a 206 with the wrong Content-Range makes the download ask again with no Range", async () => {
  const { models, downloader } = setup();
  models.prepare();
  writeFileSync(`${models.path(file)}.part`, Buffer.alloc(1000, 7));
  server.route(filePath(file), (request, response) => {
    if (request.headers.range === undefined) return serveContent(content, request, response);
    response.writeHead(206, { "Content-Range": `bytes 0-${file.bytes - 1}/${file.bytes}` });
    response.end(content);
  });
  await run(downloader, [file]);
  expect(server.requests.map((request) => request.range)).toEqual(["bytes=1000-", undefined]);
  expect(await models.verify(file)).toBe(true);
});

test("a part larger than the file is deleted and the download starts from zero with no Range", async () => {
  const { models, downloader } = setup();
  models.prepare();
  writeFileSync(`${models.path(file)}.part`, Buffer.alloc(file.bytes + 10, 7));
  serve(file, content);
  await run(downloader, [file]);
  expect(server.requests.map((request) => request.range)).toEqual([undefined]);
  expect(await models.verify(file)).toBe(true);
});

test("a part that already holds every byte is checked without a request", async () => {
  const { models, downloader } = setup();
  models.prepare();
  writeFileSync(`${models.path(file)}.part`, content);
  await run(downloader, [file]);
  expect(server.requests).toEqual([]);
  expect(models.isPresent(file)).toBe(true);
  expect(existsSync(`${models.path(file)}.part`)).toBe(false);
});

test("a checksum mismatch deletes the part and fails with checksum_mismatch", async () => {
  const wrong = { ...file, sha256: "0".repeat(64) };
  const { models, downloader } = setup({ list: [wrong] });
  serve(wrong, content);
  const error = await failure(run(downloader, [wrong]));
  expect(error).toMatchObject({ name: "DownloadError", code: "checksum_mismatch" });
  expect(existsSync(`${models.path(wrong)}.part`)).toBe(false);
  expect(existsSync(models.path(wrong))).toBe(false);
});

test("a part of the right size with the wrong content is deleted too", async () => {
  const { models, downloader } = setup();
  models.prepare();
  writeFileSync(`${models.path(file)}.part`, Buffer.alloc(file.bytes, 1));
  const error = await failure(run(downloader, [file]));
  expect(error).toMatchObject({ code: "checksum_mismatch" });
  expect(existsSync(`${models.path(file)}.part`)).toBe(false);
});

test("more bytes than the file has fail at once with checksum_mismatch, and the part is deleted", async () => {
  const short = testFile("short", content.subarray(0, content.length - 100));
  const { models, downloader } = setup({ list: [short] });
  serve(short, content, { holdAfter: content.length });
  const error = await failure(run(downloader, [short]));
  expect(error).toMatchObject({ code: "checksum_mismatch" });
  expect(existsSync(`${models.path(short)}.part`)).toBe(false);
});

test("no data for 60 seconds fails the download as download_failed and keeps the part", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  serve(file, content, { holdAfter: 64 * 1024 });
  const result = failure(run(downloader, [file]));
  await vi.waitFor(() => expect(sizeOf(part)).toBe(64 * 1024));
  expect(new Set(clock.delays)).toEqual(new Set([stallMs]));
  clock.advance(stallMs);
  const error = await result;
  expect(error).toMatchObject({ code: "download_failed", message: "No data for 60 seconds" });
  expect(sizeOf(part)).toBe(64 * 1024);
});

test("a download that keeps receiving data does not stall, however long it takes", async () => {
  const body = randomContent(100 * 1024);
  const target = testFile("slow", body);
  const source = chunkedSource(body, 10 * 1024, () => clock.advance(stallMs / 2 + 1));
  const { models, downloader } = setup({ list: [target], source });
  await run(downloader, [target]);
  expect(clock.time).toBeGreaterThan(5 * stallMs);
  expect(models.isPresent(target)).toBe(true);
});

test("a cancel deletes the part and rejects with the cancel", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  serve(file, content, { holdAfter: 64 * 1024 });
  const controller = new AbortController();
  const result = failure(run(downloader, [file], controller.signal));
  await vi.waitFor(() => expect(sizeOf(part)).toBe(64 * 1024));
  const cancelled = new DownloadCancelled();
  controller.abort(cancelled);
  expect(await result).toBe(cancelled);
  expect(existsSync(part)).toBe(false);
});

test("an abort for any other reason, such as a server stop, keeps the part and rejects with the reason", async () => {
  const { models, downloader } = setup();
  const part = `${models.path(file)}.part`;
  serve(file, content, { holdAfter: 64 * 1024 });
  const controller = new AbortController();
  const result = failure(run(downloader, [file], controller.signal));
  await vi.waitFor(() => expect(sizeOf(part)).toBe(64 * 1024));
  const stop = new Error("The server is stopping");
  controller.abort(stop);
  expect(await result).toBe(stop);
  expect(sizeOf(part)).toBe(64 * 1024);

  serve(file, content);
  await run(downloader, [file]);
  expect(server.requests.at(-1)?.range).toBe("bytes=65536-");
});

test("a signal already aborted starts nothing, and a cancel leaves no part", async () => {
  const { models, downloader } = setup();
  serve(file, content);
  models.prepare();
  writeFileSync(`${models.path(file)}.part`, Buffer.alloc(10));
  const cancelled = new DownloadCancelled();
  expect(await failure(run(downloader, [file], AbortSignal.abort(cancelled)))).toBe(cancelled);
  expect(server.requests).toEqual([]);
  expect(existsSync(`${models.path(file)}.part`)).toBe(false);
});

test("a redirect to plain HTTP is refused before any request is made to it", async () => {
  const { downloader } = setup();
  server.route(filePath(file), (_request, response) => {
    response.writeHead(302, { Location: "http://cdn.example.test/file" }).end();
  });
  const error = await failure(run(downloader, [file]));
  expect(error).toMatchObject({ code: "download_failed" });
  expect(server.urls).toHaveLength(1);
});

function redirectChain(redirects: number) {
  server.route(filePath(file), (request, response) => {
    if (redirects === 0) return serveContent(content, request, response);
    response.writeHead(302, { Location: "/hop/1" }).end();
  });
  for (let hop = 1; hop <= redirects; hop++) {
    server.route(`/hop/${hop}`, (request, response) => {
      if (hop === redirects) return serveContent(content, request, response);
      response.writeHead(302, { Location: `https://cdn.example.test/hop/${hop + 1}` }).end();
    });
  }
}

test("exactly 5 redirects are followed", async () => {
  expect(maxRedirects).toBe(5);
  const { models, downloader } = setup();
  redirectChain(5);
  await run(downloader, [file]);
  expect(server.requests).toHaveLength(6);
  expect(models.isPresent(file)).toBe(true);
});

test("a sixth redirect is refused", async () => {
  const { models, downloader } = setup();
  redirectChain(6);
  const error = await failure(run(downloader, [file]));
  expect(error).toMatchObject({ code: "download_failed", message: "More than 5 redirects" });
  expect(server.requests).toHaveLength(6);
  expect(models.isPresent(file)).toBe(false);
});

test("a redirect with no location, or an address that is not valid, fails", async () => {
  const { downloader } = setup();
  server.route(filePath(file), (_request, response) => {
    response.writeHead(302).end();
  });
  expect(await failure(run(downloader, [file]))).toMatchObject({ code: "download_failed" });
  server.route(filePath(file), (_request, response) => {
    response.writeHead(302, { Location: "https://[bad" }).end();
  });
  expect(await failure(run(downloader, [file]))).toMatchObject({ code: "download_failed" });
});

test("a reply that is not 200 or 206 fails with its status", async () => {
  const { models, downloader } = setup();
  const error = await failure(run(downloader, [file]));
  expect(error).toMatchObject({ code: "download_failed", message: "The server answered 404" });
  expect(existsSync(`${models.path(file)}.part`)).toBe(false);
});

test("an error from the network is cut to 300 characters of printable ASCII", async () => {
  const source: DownloadSource = {
    get: () => Promise.reject(new Error(`bad\né${"x".repeat(1000)}`)),
  };
  const { downloader } = setup({ source });
  const error = (await failure(run(downloader, [file]))) as DownloadError;
  expect(error.message).toHaveLength(300);
  expect(error.message).toMatch(/^[\x20-\x7e]*$/);
  expect(logs.every((line) => line.length < 400 && !line.includes("\n"))).toBe(true);
  expect(logs.at(-1)).toContain("failed");
});

const required = (bytes: number) => bytes + reservedBytes;

test("it passes with exactly the bytes to download and 1 GiB free, and fails with one byte less", async () => {
  const space = { free: 0 };
  const paths: string[] = [];
  const { models, downloader } = setup({
    freeSpace: async (path) => {
      paths.push(path);
      return space.free;
    },
  });
  space.free = required(file.bytes + second.bytes);
  await downloader.checkSpace([file, second]);
  space.free -= 1;
  const error = await failure(downloader.checkSpace([file, second]));
  expect(error).toMatchObject({ name: "DownloadError", code: "no_space" });
  expect((error as DownloadError).message).toMatch(/needed.*free/);
  expect(paths).toEqual([models.directory, models.directory]);
});

test("the message says how much is needed and how much is free", async () => {
  const { downloader } = setup({ freeSpace: async () => 3 * 1024 ** 2 });
  const error = (await failure(downloader.checkSpace([file]))) as DownloadError;
  expect(error.message).toBe(
    "Not enough free disk space: 1.0 GiB needed (0.3 MiB to download and 1.0 GiB to spare), 3.0 MiB free",
  );
});

test("what a part and a present file already hold is not counted, and a part larger than the file counts whole", async () => {
  const space = { free: 0 };
  const { models, downloader } = setup({ freeSpace: async () => space.free });
  models.prepare();
  writeFileSync(models.path(second), secondContent);
  writeFileSync(`${models.path(file)}.part`, content.subarray(0, 100 * 1024));
  space.free = required(file.bytes - 100 * 1024);
  await downloader.checkSpace([file, second]);
  space.free -= 1;
  expect(await failure(downloader.checkSpace([file, second]))).toMatchObject({ code: "no_space" });
  writeFileSync(`${models.path(file)}.part`, Buffer.alloc(file.bytes + 1));
  space.free = required(file.bytes);
  await downloader.checkSpace([file, second]);
  space.free -= 1;
  expect(await failure(downloader.checkSpace([file, second]))).toMatchObject({ code: "no_space" });
});

test("free space that cannot be read goes ahead", async () => {
  const { downloader } = setup({ freeSpace: async () => undefined });
  await downloader.checkSpace([file, second]);
});

test("the free space is read from the nearest folder that exists", async () => {
  const space = await readFreeSpace(join(data, "dictation", "models"));
  expect(space).toBeGreaterThan(0);
});

test("a write that fails with ENOSPC fails as no_space and keeps the part", async () => {
  let writes = 0;
  const openPart: OpenPart = async (path, append) => {
    const writer = await openPartFile(path, append);
    return {
      close: () => writer.close(),
      write: async (chunk) => {
        if (++writes === 3) throw Object.assign(new Error("No space left"), { code: "ENOSPC" });
        await writer.write(chunk);
      },
    };
  };
  const { models, downloader } = setup({ openPart });
  serve(file, content);
  const error = await failure(run(downloader, [file]));
  expect(error).toMatchObject({ name: "DownloadError", code: "no_space" });
  expect(sizeOf(`${models.path(file)}.part`)).toBeGreaterThan(0);
  expect(existsSync(models.path(file))).toBe(false);
});

test("a write that fails some other way fails as download_failed and keeps the part", async () => {
  const openPart: OpenPart = async (path, append) => {
    const writer = await openPartFile(path, append);
    let writes = 0;
    return {
      close: () => writer.close(),
      write: async (chunk) => {
        if (++writes === 3) throw Object.assign(new Error("Input/output error"), { code: "EIO" });
        await writer.write(chunk);
      },
    };
  };
  const { models, downloader } = setup({ openPart });
  serve(file, content);
  expect(await failure(run(downloader, [file]))).toMatchObject({ code: "download_failed" });
  expect(existsSync(`${models.path(file)}.part`)).toBe(true);
});

test("progress is reported at most four times a second", async () => {
  const body = randomContent(10_000);
  const target = testFile("timed", body);
  const source = chunkedSource(body, 100, () => clock.advance(100));
  const { downloader } = setup({ list: [target], source });
  const events: { at: number; received: number }[] = [];
  await downloader.download([target], {
    signal: new AbortController().signal,
    onProgress: (received) => events.push({ at: clock.time, received }),
  });
  const last = events.pop();
  expect(last?.received).toBe(target.bytes);
  expect(events.length).toBeGreaterThan(30);
  for (const event of events) {
    const within = events.filter((other) => other.at >= event.at && other.at < event.at + 1000);
    expect(within.length).toBeLessThanOrEqual(4);
  }
});

test("progress is reported at each whole percent and no oftener, when percents are the rarer", async () => {
  const body = randomContent(10_000);
  const target = testFile("percent", body);
  const source = chunkedSource(body, 1, () => clock.advance(10));
  const { downloader } = setup({ list: [target], source });
  const events: number[] = [];
  await downloader.download([target], {
    signal: new AbortController().signal,
    onProgress: (received, total) => events.push(Math.floor((received * 100) / total)),
  });
  expect(events.pop()).toBe(100);
  expect(events).toEqual(Array.from({ length: 101 }, (_, index) => index));
});

test("at most one chunk is held: the next is not taken until the last is written", async () => {
  const body = randomContent(20 * 1024);
  const target = testFile("bounded", body);
  let taken = 0;
  let written = 0;
  let held = 0;
  const source: DownloadSource = {
    async get() {
      async function* chunks() {
        for (let at = 0; at < body.length; at += 1024) {
          held = Math.max(held, taken - written + 1);
          taken++;
          yield body.subarray(at, at + 1024);
        }
      }
      return { status: 200, location: undefined, contentRange: undefined, body: chunks() };
    },
  };
  const openPart: OpenPart = async (path, append) => {
    const writer = await openPartFile(path, append);
    return {
      close: () => writer.close(),
      write: async (chunk) => {
        await new Promise((resolve) => setImmediate(resolve));
        await writer.write(chunk);
        written++;
      },
    };
  };
  const { downloader } = setup({ list: [target], source, openPart });
  await run(downloader, [target]);
  expect(taken).toBe(20);
  expect(held).toBe(1);
});

test("an error message is cut to 300 characters", () => {
  expect(new DownloadError("download_failed", "a".repeat(1000)).message).toHaveLength(300);
});
