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

test("responses match by id and command, invalid replies leave the right command pending", () => {
  const clock = new TestClock();
  const rpc = new PiRpc(new PassThrough(), clock, () => {
    throw Error("timeout");
  });
  const answered: number[] = [];
  for (const n of [1, 2]) rpc.send("get_state", () => answered.push(n));
  const response = {
    type: "response",
    command: "get_state",
    success: true,
    data: { sessionId: "s" },
  };
  expect(rpc.receive({ ...response, id: "3" })).toBe(false);
  expect(rpc.receive({ ...response, id: "1", command: "abort" })).toBe(false);
  expect(rpc.receive({ ...response, id: "1", data: null })).toBe(false);
  for (const id of ["2", "1"]) expect(rpc.receive({ ...response, id })).toBe(true);
  expect(answered).toEqual([2, 1]);
  expect(clock.pending).toBe(0);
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

test.each(["prompt", "get_state", "clear_queue"] as const)(
  "%s times out after 30 seconds, abort waits for the server",
  (command) => {
    const clock = new TestClock();
    let failures = 0;
    const rpc = new PiRpc(new PassThrough(), clock, () => failures++);
    rpc.send("abort", () => {});
    clock.advance(31000);
    rpc.send(command, () => {});
    clock.advance(29999);
    expect(failures).toBe(0);
    clock.advance(1);
    expect(failures).toBe(1);
  },
);

test("input waits for drain and preserves record order", async () => {
  const writes: string[] = [];
  const complete: (() => void)[] = [];
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _, done) {
      writes.push(chunk.toString());
      complete.push(done);
    },
  });
  const rpc = new PiRpc(sink, new TestClock(), () => {
    throw Error("unexpected");
  });
  rpc.send("prompt", () => {}, { message: "a\nb" });
  rpc.cancel("q");
  expect(sink.writableLength).toBe(Buffer.byteLength(writes[0]!));
  const drained = once(sink, "drain");
  complete[0]!();
  await drained;
  expect(writes.map((line) => JSON.parse(line) as unknown)).toEqual([
    { id: "1", type: "prompt", message: "a\nb" },
    { id: "q", type: "extension_ui_response", cancelled: true },
  ]);
  complete[1]!();
  rpc.close();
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

test("an answer cannot outlive its dialog while waiting for drain", async () => {
  const clock = new TestClock();
  const writes: string[] = [];
  const complete: (() => void)[] = [];
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _, done) {
      writes.push(chunk.toString());
      complete.push(done);
    },
  });
  const rpc = new PiRpc(sink, clock, () => {
    throw new Error("unexpected timeout");
  });
  rpc.cancel("first");
  rpc.respond("expired", { value: "late" }, clock.now() + 100);
  rpc.respond("live", { confirmed: false }, clock.now() + 101);
  clock.advance(100);
  const drained = once(sink, "drain");
  complete[0]!();
  await drained;
  expect(writes.map((line) => JSON.parse(line) as unknown)).toEqual([
    { type: "extension_ui_response", id: "first", cancelled: true },
    { type: "extension_ui_response", id: "live", confirmed: false },
  ]);
  complete[1]!();
  rpc.close();
});

test("the first blocked write fails after exactly 30 seconds without a pending command", () => {
  const clock = new TestClock();
  const sink = new Writable({ highWaterMark: 1, write() {} });
  let failures = 0;
  const rpc = new PiRpc(sink, clock, () => failures++);
  rpc.cancel("a");
  clock.advance(29999);
  expect(failures).toBe(0);
  clock.advance(1);
  expect(failures).toBe(1);
  sink.destroy();
});
