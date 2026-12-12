import { Readable } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { LinkBuffers, RelayBudget, maxPayload, maxPending } from "./relay-buffers.ts";
import { readFrames } from "./http-frames.ts";

test.each(["\n", "\r\n", "\r"])(
  "split delimiters, multiline data, priming and UTF-8 with %j lines",
  async (newline) => {
    const bytes = Buffer.from(
      [": 🐋", "", "id: 1", "data:", "", "data: {", 'data:"a":"🐋"}', "", "data: two", "", ""].join(
        newline,
      ),
    );
    const seen: string[] = [];
    const buffers = new LinkBuffers(new RelayBudget(), () => {
      throw new Error();
    });
    await readFrames(
      Readable.from(Array.from(bytes, (b) => Buffer.from([b]))),
      buffers,
      true,
      (body) => {
        seen.push(body.toString());
        return false;
      },
    );
    expect(seen).toEqual(['{\n"a":"🐋"}', "two"]);
  },
);

test.each([true, false])(
  "a fragmented body fits exactly four MiB including delimiters, events %s",
  async (events) => {
    const budget = new RelayBudget();
    const overflow = vi.fn();
    const buffers = new LinkBuffers(budget, overflow);
    const ending = Buffer.from("🐋" + (events ? "\r\n\r\n" : ""));
    const start = Buffer.alloc(maxPayload - ending.length, 97);
    if (events) start.write("data: ");
    const fragments = Array.from(ending, (byte) => Buffer.from([byte]));
    const delivered = vi.fn((bytes: Buffer) => bytes.length === maxPayload - (events ? 10 : 0));
    expect(await readFrames(Readable.from([start, ...fragments]), buffers, events, delivered)).toBe(
      true,
    );
    await expect(
      readFrames(
        Readable.from([start, Buffer.from("a"), ...fragments]),
        buffers,
        events,
        delivered,
      ),
    ).rejects.toThrow();
    expect(overflow).toHaveBeenCalledOnce();
    expect(delivered).toHaveBeenCalledOnce();
    expect(budget.take(maxPending)).toBe(true);
  },
);

test.each(["\r", "\n", "\r\n"])(
  "a complete %j event is delivered before another read",
  async (newline) => {
    const receive = vi.fn(() => true);
    async function* input() {
      yield Buffer.from("data: result" + newline + newline);
      throw new Error("Read beyond the complete event");
    }
    expect(
      await readFrames(input(), new LinkBuffers(new RelayBudget(), vi.fn()), true, receive),
    ).toBe(true);
    expect(receive).toHaveBeenCalledExactlyOnceWith(Buffer.from("result"));
  },
);
