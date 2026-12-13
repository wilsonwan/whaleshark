import { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import { LogResponse, maxLogInput } from "./forge-log-stream.ts";
import { GhRunner } from "./forge-run.ts";
import { job, path } from "./forge-runs-test-support.ts";
import { fixed, holdLog, repository, standIn, token } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";
import { withTimeout } from "./test-support.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const endpoint = path + "/actions/jobs/23";
const log = endpoint + "/logs";
const metadata = { json: job };
const success = { status: 200, stdout: "end\n" };
const failed = { code: "forge_failed" };
const ignore = async () => {};
const header = "HTTP/2.0 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n";

test("the final headers may break at every byte and the body has a separate hard limit", async () => {
  expect(maxLogInput).toBe(512 * 1024 * 1024);
  const chunks: string[] = [];
  const response = new LogResponse(async (chunk) => {
    chunks.push(chunk.toString());
  }, 4);
  for (const byte of header) await response.push(Buffer.from(byte));
  await response.push(Buffer.from("end\n"));
  expect(chunks).toEqual(["end\n"]);
  await expect(response.push(Buffer.from("!"))).rejects.toMatchObject({
    code: "too_large",
    message: "This job's log is over 512 MiB.",
  });
  expect(chunks).toEqual(["end\n"]);
});

test.each(["HTTP/2 404\n\n", "HTTP/2 200\nX-Test: "])(
  "headers and diagnostic output together fit exactly 4 MiB (%s)",
  async (start) => {
    const response = new LogResponse(ignore);
    await response.push(Buffer.from(start.padEnd(4 * 1024 * 1024)));
    await expect(response.push(Buffer.from("x"))).rejects.toMatchObject({ code: "too_large" });
  },
);

test("only a matching completed job opens its log and the provider passes just the body", async () => {
  const gh = standIn(root);
  const chunks: Buffer[] = [];
  const read = (id = "23") =>
    gh.forge.downloadLog(
      repository,
      id,
      async (chunk) => {
        chunks.push(chunk);
      },
      gh.request(),
    );
  for (const id of ["0", "01", "-1", "23\0", "1".repeat(41), "https://example.test", "../23"]) {
    await expect(read(id)).rejects.toMatchObject({ code: "invalid_params" });
  }
  expect(gh.calls()).toEqual([]);
  gh.answer(
    {},
    {
      [endpoint]: [
        { json: { ...job, status: "in_progress" } },
        { json: { ...job, id: 24 } },
        { json: { ...job, status: 1 } },
        { status: 404, code: 1 },
        metadata,
      ],
      [log]: { chunks: [header.slice(0, -1), "\nfirst", "\nlast"] },
    },
  );
  await expect(read()).rejects.toMatchObject({
    code: "not_found",
    message: "This job has no log yet. It appears once the job finishes.",
  });
  await expect(read()).rejects.toMatchObject(failed);
  await expect(read()).rejects.toMatchObject(failed);
  await expect(read()).rejects.toMatchObject({
    code: "not_found",
    message: expect.stringContaining("job"),
  });
  expect(gh.api().every((call) => call.args[1] === endpoint)).toBe(true);
  await read();
  expect(Buffer.concat(chunks).toString()).toBe("first\nlast");
  expect(gh.api().at(-1)).toMatchObject({
    args: ["api", log, "--hostname", "github.com", "--include"],
    input: "",
    fixed,
  });
  expect(gh.logs).toHaveLength(gh.calls().length);
  expect(gh.logs.at(-1)).toBe("gh downloadLog ended with ok after 0 ms");
});

test.each([
  { kind: "a NUL in a header", stdout: "HTTP/2 200 OK\r\nX-Test: a\0b\r\n\r\nbody" },
  { kind: "a NUL in the status", stdout: "HTTP/2 200 O\0K\r\n\r\nbody" },
  { kind: "HTTP 206", stdout: "HTTP/2 206 Partial Content\r\n\r\nbody" },
])("$kind fails before any log bytes reach the sink", async ({ stdout }) => {
  const gh = standIn(root);
  gh.answer({ stdout }, { [endpoint]: metadata });
  const sink = vi.fn(ignore);
  await expect(gh.forge.downloadLog(repository, "23", sink, gh.request())).rejects.toMatchObject(
    failed,
  );
  expect(sink).not.toHaveBeenCalled();
});

const secret = "https://example.test/private-link?key=" + token;
test.each([
  [{ status: 200, headers: { "content-range": "bytes 100-299/300" } }, "forge_failed"],
  [{ status: 200, headers: { "Content-Length": "-1" } }, "forge_failed"],
  [{ status: 200, headers: { "Content-Length": "2", "content-length": "2" } }, "forge_failed"],
  [{ status: 302, headers: { Location: secret } }, "forge_failed"],
  [{ status: 200, headers: { "Content-Type": "text/html" }, stdout: "<html>" }, "forge_failed"],
  [{ stdout: "HTTP/2 200\r\nbroken\r\n\r\nerror" }, "forge_failed"],
  [{ stdout: "HTTP/2 200\n" }, "forge_failed"],
  [{ stdout: "not a response" }, "forge_failed"],
  [{ status: 401 }, "forge_signed_out"],
  [{ status: 403 }, "forge_no_permission"],
  [{ status: 404 }, "not_found"],
  [{ status: 410 }, "not_found"],
  [{ status: 429 }, "forge_rate_limited"],
  [{ status: 403, headers: { "x-ratelimit-remaining": "0" } }, "forge_rate_limited"],
  [{ code: 4 }, "forge_signed_out"],
  [{ code: 1, stderr: "gh: no log (HTTP 404)" }, "not_found"],
  [{ code: 1, json: { status: "403" } }, "forge_no_permission"],
  [{ code: 1, stderr: "gh: " + secret }, "forge_failed"],
] as const)(
  "a refused or malformed response (%#) streams nothing and hides the redirect",
  async (answer, code) => {
    const gh = standIn(root);
    gh.answer({ stderr: secret, ...answer }, { [endpoint]: metadata });
    const sink = vi.fn(ignore);
    const result = await gh.forge
      .downloadLog(repository, "23", sink, gh.request())
      .catch((error: unknown) => error);
    expect(result).toMatchObject({ code });
    expect(sink).not.toHaveBeenCalled();
    expect(String(result)).not.toContain("private-link");
    for (const line of gh.logs)
      expect(line).toMatch(/^gh (version|readJob|downloadLog) ended with \w+ after \d+ ms$/);
  },
);

test("200 MiB from a bounded recipe waits for the sink, even while the child can still write", async () => {
  const gh = standIn(root);
  const events = vi.spyOn(ChildProcess.prototype, "emit");
  const chunkSize = 64 * 1024;
  gh.answer(
    { status: 200, repeat: { chunk: "x".repeat(chunkSize), count: 3200, progress: true } },
    { [endpoint]: metadata },
  );
  const stall = holdLog();
  const started = holdLog();
  let pending = 0;
  let largest = 0;
  let total = 0;
  const work = gh.forge.downloadLog(
    repository,
    "23",
    async (chunk) => {
      pending += chunk.length;
      largest = Math.max(largest, pending);
      started.resolve();
      await stall.promise;
      total += chunk.length;
      pending -= chunk.length;
    },
    gh.request(),
  );
  try {
    await withTimeout(started.promise, 10000, "first bytes");
    const pid = gh.api().at(-1)!.pid;
    const stdout = events.mock.instances
      .filter((child): child is ChildProcess => child instanceof ChildProcess)
      .find((child) => child.pid === pid)!.stdout!;
    await vi.waitFor(
      () => expect(stdout.readableLength).toBeGreaterThanOrEqual(stdout.readableHighWaterMark),
      { timeout: 10000 },
    );
    expect(stdout.readableLength + pending).toBeLessThanOrEqual(1024 * 1024);
    expect(existsSync(gh.env.GH_CONFIG_DIR + "/written-32")).toBe(false);
    expect(total).toBe(0);
  } finally {
    events.mockRestore();
    stall.resolve();
    await work;
  }
  expect(largest).toBeLessThanOrEqual(1024 * 1024);
  expect(total).toBe(200 * 1024 * 1024);
});

test("two streams leave two ordinary slots, and the shared queue admits 32 more", async () => {
  const gh = standIn(root);
  const runner = new GhRunner({ clock: gh.clock, environment: async () => gh.env, log: () => {} });
  gh.answer({ ...success, wait: "file" }, { user: { json: { login: "login" } } });
  const stream = () => runner.stream(gh.request(), log, ignore);
  const active = [stream(), stream()];
  await gh.waitFor(2);
  const queued = Array.from({ length: 32 }, stream);
  const ordinary = () => runner.api(gh.request(), "account", "user", () => true);
  expect(await Promise.all([ordinary(), ordinary()])).toEqual([true, true]);
  await expect(stream()).rejects.toMatchObject({ code: "forge_busy" });
  expect(gh.api().filter((call) => call.args[1] === log)).toHaveLength(2);
  const done = Promise.all(
    [...active, ...queued].map((p) => expect(p).rejects.toMatchObject({ code: "timed_out" })),
  );
  gh.clock.advance(119999);
  expect(gh.api()).toHaveLength(4);
  gh.clock.advance(1);
  await done;
  gh.release();
  await stream();
  expect(gh.api()).toHaveLength(5);
});

test("a rate limit drains queued streams without starting them", async () => {
  const gh = standIn(root);
  const runner = new GhRunner({ clock: gh.clock, environment: async () => gh.env, log: () => {} });
  gh.answer({ ...success, wait: "file" }, { user: { status: 429 } });
  const run = () => runner.stream(gh.request(), log, ignore);
  const active = [run(), run()];
  await gh.waitFor(2);
  const limited = { code: "forge_rate_limited" };
  const waiting = expect(run()).rejects.toMatchObject(limited);
  await expect(runner.api(gh.request(), "account", "user", ignore)).rejects.toMatchObject(limited);
  await waiting;
  gh.release();
  await Promise.all(active);
  expect(gh.api()).toHaveLength(3);
});

test.each(["abort", "timeout", "file"])(
  "a stalled sink stops the child and its descendant on %s",
  async (reason) => {
    const gh = standIn(root);
    gh.answer({ ...success, wait: "forever", child: true }, { [endpoint]: metadata });
    const stall = holdLog();
    const ready = holdLog();
    const work = gh.forge.downloadLog(
      repository,
      "23",
      async () => {
        ready.resolve();
        await stall.promise;
      },
      { ...gh.request(), startedAt: gh.clock.now() - 29000 },
    );
    await withTimeout(ready.promise, 10000, "the stalled sink");
    const pids = [
      gh.api().at(-1)!.pid,
      Number(readFileSync(gh.env.GH_CONFIG_DIR + "/child", "utf8")),
    ];
    gh.clock.advance(90999);
    expect(pids.every((pid) => existsSync("/proc/" + pid))).toBe(true);
    if (reason === "abort") gh.controller.abort(new Error("cancelled"));
    else if (reason === "file") stall.reject(new Error("private path"));
    else gh.clock.advance(1);
    if (reason === "abort") await expect(work).rejects.toThrow("cancelled");
    else
      await expect(work).rejects.toMatchObject({
        code: reason === "file" ? "forge_failed" : "timed_out",
      });
    stall.resolve();
    await vi.waitFor(() => expect(pids.some((pid) => existsSync("/proc/" + pid))).toBe(false));
    expect(gh.clock.pending).toBe(0);
  },
);

test("the metadata check uses the ordinary deadline from arrival", async () => {
  const gh = standIn(root);
  gh.answer({ ...metadata, wait: "forever" });
  const work = gh.forge.downloadLog(repository, "23", ignore, {
    ...gh.request(),
    startedAt: gh.clock.now() - 29999,
  });
  await gh.waitFor(1);
  gh.clock.advance(1);
  await expect(work).rejects.toMatchObject({ code: "timed_out" });
  expect(gh.api()).toHaveLength(1);
});

test("metadata arriving at 30 seconds never starts a download", async () => {
  const gh = standIn(root);
  gh.answer(success, { [endpoint]: { ...metadata, wait: "file" } });
  const read = gh.forge.downloadLog(repository, "23", ignore, gh.request());
  await gh.waitFor(1);
  gh.clock.jump(30000);
  gh.release();
  await expect(read).rejects.toMatchObject({ code: "timed_out" });
  expect(gh.api()).toHaveLength(1);
});

test("the last write must finish before the streaming deadline", async () => {
  const gh = standIn(root);
  gh.answer(success, { [endpoint]: metadata });
  await expect(
    gh.forge.downloadLog(repository, "23", async () => gh.clock.jump(120000), gh.request()),
  ).rejects.toMatchObject({ code: "timed_out" });
});
