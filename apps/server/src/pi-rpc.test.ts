import { once } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { expect, test } from "vite-plus/test";
import { PiLines, PiRpc } from "./pi-rpc.ts";
import { TestClock } from "./test-sessions.ts";

test("only LF splits a record, including a split CRLF and Unicode separators", () => {
  const records: string[] = [];
  const overflow: number[] = [];
  const lines = new PiLines(
    (line) => records.push(line),
    (bytes) => overflow.push(bytes),
  );
  lines.push('{"text":');
  lines.push('"a\u2028b\u2029c"}\r');
  lines.push("\n{}\n{}\n");
  expect(records).toEqual(['{"text":"a\u2028b\u2029c"}', "{}", "{}"]);
  const max = 16 * 1024 * 1024;
  const block = "🐋".repeat(max / 4);
  lines.push(block + "\n" + block + "\r\n");
  lines.push(block + "x\n" + block);
  lines.push("🦈");
  lines.push("abc\nnext\n");
  expect(records.slice(3).map((line) => Buffer.byteLength(line))).toEqual([max, max, 4]);
  expect(overflow).toEqual([max + 1, max + 7]);
});

test("the seventeenth pending command closes the queue exactly once", () => {
  const clock = new TestClock();
  let failures = 0;
  const rpc = new PiRpc(new PassThrough(), clock, () => failures++);
  for (let i = 0; i < 16; i++) rpc.send("get_state", () => {});
  expect(failures).toBe(0);
  rpc.send("get_state", () => {});
  expect(failures).toBe(1);
  clock.advance(30000);
  expect(failures).toBe(1);
  expect(clock.pending).toBe(0);
});

test("an extension cannot build an unbounded backlog while Pi ignores its input", () => {
  const sink = new Writable({ highWaterMark: 1, write() {} });
  let failures = 0;
  const rpc = new PiRpc(sink, new TestClock(), () => failures++);
  for (let i = 0; i < 17; i++) rpc.cancel(String(i));
  expect(failures).toBe(0);
  rpc.cancel("excess");
  expect(failures).toBe(1);
  sink.destroy();
});

test("a complete JSON value without LF is not a record at EOF", () => {
  const lines: string[] = [];
  const reader = new PiLines(
    (line) => lines.push(line),
    () => {
      throw Error();
    },
  );
  reader.push('{}\n{"type":"agent_settled","aborted":false}');
  reader.end();
  expect(lines).toEqual(["{}"]);
});

test("a cancellation blocked on input has a deadline even after a previous turn ended", () => {
  const clock = new TestClock();
  const sink = new Writable({ highWaterMark: 1, write() {} });
  let failed = 0;
  const rpc = new PiRpc(sink, clock, () => failed++);
  rpc.cancel("a");
  rpc.finishTurn();
  clock.advance(30000);
  expect(failed).toBe(0);
  rpc.cancel("b");
  clock.advance(30000);
  expect(failed).toBe(1);
  sink.destroy();
});

test("a closed input cannot silently swallow a cancellation", () => {
  const sink = new PassThrough();
  sink.end();
  let failed = 0;
  const rpc = new PiRpc(sink, new TestClock(), () => failed++);
  rpc.cancel("a");
  expect(failed).toBe(1);
});

test("settlement preserves blocked session writes and drops a steer that never reached Pi", async () => {
  const writes: string[] = [];
  const complete: (() => void)[] = [];
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _, done) {
      writes.push(chunk.toString());
      complete.push(done);
    },
  });
  const clock = new TestClock();
  const rpc = new PiRpc(sink, clock, () => {
    throw Error("unexpected timeout");
  });
  rpc.cancel("q");
  const steer = rpc.send("steer", () => {}, { message: "old" });
  expect(rpc.discardWaiting(steer!)).toBe(true);
  const answer = rpc.request("set_model", { provider: "p", modelId: "m" });
  rpc.send("get_commands", () => {});
  rpc.finishTurn();
  for (let i = 0; i < 3; i++) {
    const drained = once(sink, "drain");
    complete[i]!();
    await drained;
  }
  expect(writes.map((line) => (JSON.parse(line) as { type: string }).type)).toEqual([
    "extension_ui_response",
    "set_model",
    "get_commands",
  ]);
  expect(rpc.receive({ id: "2", command: "set_model", success: true, data: {} })).toBe(false);
  expect(
    rpc.receive({ id: "2", command: "set_model", success: true, data: { provider: "p", id: "m" } }),
  ).toBe(true);
  expect(await answer).toMatchObject({ data: { id: "m" } });
  rpc.close();
  expect(clock.pending).toBe(0);
  sink.destroy();
});
