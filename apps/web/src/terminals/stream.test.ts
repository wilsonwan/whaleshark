import { afterEach, expect, test, vi } from "vite-plus/test";
import { terminalInputSchema } from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions";
import { fitsPaste, inputQueue } from "./input";
import { output } from "./output";
import { record } from "./test-data";

afterEach(() => vi.useRealTimers());
function screen() {
  const writes: { bytes: Uint8Array; done: () => void }[] = [];
  const reset = vi.fn(),
    ready = vi.fn(),
    fail = vi.fn();
  const stream = output(
    { reset, ready, fail, write: (bytes, done) => writes.push({ bytes, done }) },
    () => record({ cols: 123 }),
  );
  return { writes, reset, ready, fail, stream };
}
const start = { terminal: record(), snapshotBytes: 0, offset: 41 };
test("early bytes, split snapshot and live data, replacement, stale writes and offsets", () => {
  const { stream, reset, ready, writes, fail } = screen();
  stream.receive(Uint8Array.of(1, 2, 3));
  expect(writes).toHaveLength(0);
  stream.begin({ ...start, snapshotBytes: 2 });
  expect(reset).toHaveBeenCalledWith(start.terminal);
  expect(writes[0]?.bytes).toEqual(Uint8Array.of(1, 2));
  expect(ready).not.toHaveBeenCalled();
  writes.shift()!.done();
  expect(ready).toHaveBeenCalledOnce();
  expect(stream.offset).toBe(41);
  expect(writes[0]?.bytes).toEqual(Uint8Array.of(3));
  writes.shift()!.done();
  expect(stream.offset).toBe(42);
  stream.receive(Uint8Array.of(4));
  stream.receive({ offset: 99, snapshotBytes: 1 });
  stream.receive(Uint8Array.of(5));
  writes.shift()!.done();
  expect(ready).toHaveBeenCalledOnce();
  expect(reset).toHaveBeenLastCalledWith(expect.objectContaining({ cols: 123 }));
  writes.shift()!.done();
  expect(ready).toHaveBeenCalledTimes(2);
  expect(stream.offset).toBe(99);
  expect(fail).not.toHaveBeenCalled();
});
test("early resync replaces the queued screen, even before a zero-length snapshot", () => {
  const { stream, writes, ready } = screen();
  stream.receive(Uint8Array.of(1));
  stream.receive({ offset: 29, snapshotBytes: 0 });
  stream.receive(Uint8Array.of(2));
  stream.begin(start);
  expect(ready).toHaveBeenCalledOnce();
  expect(writes.map((w) => w.bytes)).toEqual([Uint8Array.of(2)]);
  stream.stop();
  writes.shift()!.done();
  expect(stream.offset).toBe(29);
});
test("4 MiB draws one frame at a time, input stays off and the timeout follows progress", () => {
  vi.useFakeTimers();
  const { stream, writes, ready, fail } = screen();
  stream.begin({ ...start, snapshotBytes: 4194304 });
  for (let i = 0; i < 64; i++) stream.receive(new Uint8Array(65536));
  for (let i = 0; i < 64; i++) {
    vi.advanceTimersByTime(29999);
    expect(writes).toHaveLength(1);
    expect(ready).not.toHaveBeenCalled();
    writes.shift()!.done();
  }
  expect(ready).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(30000);
  expect(fail).not.toHaveBeenCalled();
  stream.receive({ snapshotBytes: 1, offset: 3 });
  vi.advanceTimersByTime(30000);
  expect(fail).toHaveBeenCalledOnce();
  stream.receive(Uint8Array.of(1));
  expect(writes).toHaveLength(0);
});
test.each([
  [128, 65536],
  [1000, 1],
])("output limits include the active write and early frames (%i x %i)", (count, size) => {
  for (const early of [true, false]) {
    const { stream, writes, fail } = screen();
    if (!early) stream.begin(start);
    for (let i = 0; i < count; i++) stream.receive(new Uint8Array(size));
    expect(fail).not.toHaveBeenCalled();
    stream.receive(Uint8Array.of(1));
    expect(fail).toHaveBeenCalledOnce();
    stream.begin(start);
    writes.shift()?.done();
    expect(writes).toHaveLength(0);
  }
});
test("empty, broken and oversized frames end the drawing", () => {
  for (const frame of [null, new Uint8Array(0), new Uint8Array(65537)]) {
    const { stream, fail } = screen();
    stream.receive(frame);
    expect(fail).toHaveBeenCalledOnce();
  }
});

const busy = failed("full", "terminal_busy");
function setup() {
  vi.useFakeTimers();
  const report = vi.fn();
  const send = vi.fn<(text: string) => Promise<Outcome<unknown>>>().mockResolvedValue(ok({}));
  const queue = inputQueue(send, report);
  return { queue, report, send };
}
test("one request at a time, retries on busy only, then joins the next keys", async () => {
  const { queue, send, report } = setup();
  send.mockResolvedValueOnce(busy).mockResolvedValueOnce(busy).mockResolvedValueOnce(busy);
  queue.push("a");
  queue.push("b");
  queue.push("c");
  for (const [i, ms] of [100, 200, 400].entries()) {
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(send).toHaveBeenCalledTimes(i + 1);
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(send.mock.calls.map(([text]) => text)).toEqual(["a", "a", "a", "a", "bc"]);
  expect(report).not.toHaveBeenCalled();
});
test("busy exhaustion, timeout and detach discard unsent keys", async () => {
  for (const mode of ["busy", "timeout", "detach"]) {
    const { queue, send, report } = setup();
    send.mockResolvedValue(mode === "timeout" ? failed("timeout") : busy);
    queue.push("a");
    queue.push("b");
    await vi.advanceTimersByTimeAsync(0);
    if (mode === "detach") queue.stop();
    await vi.runAllTimersAsync();
    expect(send.mock.calls.map(([text]) => text)).toEqual(
      mode === "busy" ? ["a", "a", "a", "a"] : ["a"],
    );
    if (mode === "detach") expect(report).not.toHaveBeenCalled();
    else
      expect(report).toHaveBeenCalledWith({
        message: mode === "busy" ? "The terminal is not reading input" : "timeout",
      });
  }
});
test("a full bracketed paste fits behind an outstanding input and stays whole at UTF-8 boundaries", async () => {
  const { queue, send, report } = setup();
  const text = "x" + "🐋".repeat(262143) + "abc";
  expect(fitsPaste(text)).toBe(true);
  expect(fitsPaste(text + "x")).toBe(false);
  const marked = "\x1b[200~" + text + "\x1b[201~";
  queue.push("");
  queue.push("\ud800");
  queue.push("\udfff");
  expect(report).toHaveBeenCalledTimes(2);
  queue.push("a");
  queue.push(marked);
  queue.push("!");
  expect(report).toHaveBeenCalledTimes(3);
  await vi.runAllTimersAsync();
  const chunks = send.mock.calls.map(([text]) => text);
  expect(chunks.join("")).toBe("a" + marked);
  expect(chunks.every((s) => terminalInputSchema.safeParse(s).success)).toBe(true);
  expect(Math.max(...chunks.map((s) => new TextEncoder().encode(s).length))).toBe(65536);
});
