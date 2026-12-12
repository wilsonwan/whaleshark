import { Server } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vite-plus/test";
import { ExitError } from "../exit.ts";
import { TestClock } from "../test-sessions.ts";
import { bodyMs, maxBodyBytes, readBody, ToolsEndpoint } from "./endpoint.ts";
import { Refusals, refusalLogMs } from "./refusals.ts";

const chunkBytes = 16 * 1024;

function countingBody(total: number) {
  const pulled = { bytes: 0 };
  const stream = new Readable({
    highWaterMark: chunkBytes,
    read() {
      if (pulled.bytes >= total) return void this.push(null);
      const size = Math.min(chunkBytes, total - pulled.bytes);
      pulled.bytes += size;
      this.push(Buffer.alloc(size, 0x61));
    },
  });
  return { stream, pulled };
}

describe("reading a request's body", () => {
  test("keeps a body of up to 256 KiB", async () => {
    const { stream } = countingBody(maxBodyBytes);
    const read = await readBody(stream, maxBodyBytes, bodyMs, new TestClock());
    expect(read.kind).toBe("read");
    expect(read.kind === "read" && read.bytes.length).toBe(maxBodyBytes);
  });

  test("stops reading a body of 300 KiB once 256 KiB is passed, so it never holds 300 KiB", async () => {
    const { stream, pulled } = countingBody(300 * 1024);
    const read = await readBody(stream, maxBodyBytes, bodyMs, new TestClock());
    expect(read).toEqual({ kind: "too-large" });
    for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
    // Node's Readable reads up to one highWaterMark ahead of what is consumed.
    expect(pulled.bytes).toBeLessThanOrEqual(maxBodyBytes + 2 * chunkBytes);
    expect(pulled.bytes).toBeLessThan(300 * 1024);
  });

  test("destroys a stream whose body does not arrive within 10 seconds", async () => {
    const clock = new TestClock();
    const stream = new Readable({ read() {} });
    const reading = readBody(stream, maxBodyBytes, bodyMs, clock);
    clock.advance(bodyMs - 1);
    expect(stream.destroyed).toBe(false);
    clock.advance(1);
    expect(await reading).toEqual({ kind: "timed-out" });
    expect(stream.destroyed).toBe(true);
  });
});

describe("refused requests", () => {
  test("are logged at most once a minute, with how many and why", () => {
    const clock = new TestClock();
    const logs: string[] = [];
    const refusals = new Refusals({ clock, log: (line) => logs.push(line) });
    refusals.count("origin");
    refusals.count("token");
    refusals.count("token");
    clock.advance(refusalLogMs - 1);
    expect(logs).toEqual([]);
    clock.advance(1);
    expect(logs).toEqual([
      "The tools endpoint refused 3 requests in the last minute: 1 for an Origin header, 2 for a token that is not live",
    ]);
    refusals.count("host");
    clock.advance(refusalLogMs);
    expect(logs).toHaveLength(2);
    clock.advance(refusalLogMs);
    expect(logs).toHaveLength(2);
  });
});

describe("the listener", () => {
  test("the live listener uses 16 KiB headers and a 60 second keep-alive", async () => {
    const listen = vi.spyOn(Server.prototype, "listen");
    const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
    try {
      expect(listen.mock.contexts[0]).toMatchObject({
        maxHeaderSize: 16384,
        keepAliveTimeout: 60000,
        headersTimeout: 10000,
        maxConnections: 256,
      });
    } finally {
      listen.mockRestore();
      await endpoint.stop();
    }
  });

  test("that cannot be opened ends the start with code 1 and one line", async () => {
    const opening = ToolsEndpoint.open({ log: () => {}, version: "0.0.1", host: "192.0.2.1" });
    await expect(opening).rejects.toBeInstanceOf(ExitError);
    await expect(opening).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringMatching(
        /^Cannot open the tools endpoint on 192\.0\.2\.1: .*EADDRNOTAVAIL/,
      ),
    });
  });
});
