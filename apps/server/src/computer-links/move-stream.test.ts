import { duplexPair, PassThrough, Writable } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { MoveStream } from "./move-stream.ts";
import { maxLinkLineBytes, silentMs } from "./wire.ts";

test("a silent connection ends even when it stopped halfway through a control message", async () => {
  vi.useFakeTimers();
  try {
    const input = new PassThrough();
    const output = new PassThrough();
    const stream = new MoveStream(input, output, Buffer.from('{"session":'));
    const read = stream.read(z.object({ session: z.string() }));
    await Promise.resolve();
    vi.advanceTimersByTime(silentMs);
    expect(output.readableLength).toBeGreaterThan(0);
    expect(stream.signal.aborted).toBe(true);
    await expect(read).rejects.toThrow();
  } finally {
    vi.useRealTimers();
  }
});

test("a slow receiver stops the next write until the first drains", async () => {
  const input = new PassThrough();
  let accept!: () => void;
  const output = new Writable({
    highWaterMark: 1,
    write(_bytes, _encoding, done) {
      accept = done;
    },
  });
  const stream = new MoveStream(input, output, Buffer.alloc(0));
  let sent = false;
  const write = stream.write(Buffer.alloc(100)).then(() => {
    sent = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent).toBe(false);
  accept();
  await write;
  expect(sent).toBe(true);
  stream.close();
});

test("binary content preserves newlines and the control word that follows", async () => {
  const input = new PassThrough();
  const bytes = Buffer.alloc(maxLinkLineBytes + 10, 10);
  const stream = new MoveStream(input, input, Buffer.from("12"), undefined);
  input.write(
    Buffer.concat([
      Buffer.from("3\n" + maxLinkLineBytes + "\n"),
      bytes.subarray(0, maxLinkLineBytes),
      Buffer.from("\n10\n"),
      bytes.subarray(maxLinkLineBytes),
      Buffer.from('"finish"\n'),
    ]),
  );
  expect(await stream.read(z.number())).toBe(123);
  const body = [];
  for await (const chunk of stream.blocks(bytes.length)) body.push(chunk);
  expect(Buffer.concat(body).equals(bytes)).toBe(true);
  expect(await stream.read(z.literal("finish"))).toBe("finish");
  stream.close();
});

test("a control message has a limit even when no newline ever arrives", async () => {
  const input = new PassThrough();
  const stream = new MoveStream(input, input, Buffer.alloc(maxLinkLineBytes + 1, 32));
  await expect(stream.read(z.string())).rejects.toThrow("too long");
  stream.close();
});

test("heartbeats cross a blocked upload without becoming part of the body", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const [a, b] = duplexPair({ highWaterMark: 1024 });
  const sender = new MoveStream(a, a, Buffer.alloc(0));
  const receiver = new MoveStream(b, b, Buffer.alloc(0));
  try {
    const data = Buffer.alloc(maxLinkLineBytes * 3, 10);
    let sent = false;
    const sending = sender.block(data).then(() => {
      sent = true;
    });
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(silentMs / 3);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(sent).toBe(false);
    expect(sender.signal.aborted).toBe(false);
    const chunks = [];
    for await (const bytes of receiver.blocks(data.length)) chunks.push(bytes);
    await sending;
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
  } finally {
    sender.close();
    receiver.close();
    vi.useRealTimers();
  }
});
