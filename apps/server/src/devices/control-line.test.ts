import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ControlLine } from "./control-line.ts";
import { askClipboard, setClipboard, wakeMessage } from "./scrcpy-control.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const size = { width: 576, height: 1280 };

/** A device with a clipboard, which says what is pasted. */
function setup({ clipboard }: { clipboard?: string } = {}) {
  const device = { clipboard, pasted: "", written: [] as string[] };
  const reply = (...bytes: Uint8Array[]) => line.receive(Buffer.concat(bytes));
  const line = new ControlLine((bytes) => {
    const message = Buffer.from(bytes);
    device.written.push(message.toString("hex"));
    if (message.equals(askClipboard) && device.clipboard !== undefined) {
      const text = Buffer.from(device.clipboard);
      const head = Buffer.alloc(5);
      head.writeUInt32BE(text.length, 1);
      reply(head, text);
    }
    if (message[0] !== 9) return;
    device.clipboard = message.toString("utf8", 14);
    if (message[9]) device.pasted += device.clipboard;
    reply(Buffer.of(1), message.subarray(1, 9));
  });
  return { device, line };
}

test("the clipboard of a device has what was in it again after some pastes", async () => {
  const { device, line } = setup({ clipboard: "An address" });
  line.act({ type: "text", text: "日" }, size);
  await vi.advanceTimersByTimeAsync(900);
  line.act({ type: "text", text: "本" }, size);
  await vi.advanceTimersByTimeAsync(900);
  expect(device).toMatchObject({ pasted: "日本", clipboard: "本" });
  await vi.advanceTimersByTimeAsync(100);
  expect(device).toMatchObject({ pasted: "日本", clipboard: "An address" });
});

test("a line that closes puts the clipboard back first, and an empty one is empty again", async () => {
  const { device, line } = setup();
  await line.paste("日本");
  let isClosed = false;
  void line.close().then(() => (isClosed = true));
  await vi.advanceTimersByTimeAsync(990);
  expect([device.clipboard, isClosed]).toEqual(["日本", false]);
  await vi.advanceTimersByTimeAsync(10);
  expect([device.clipboard, isClosed]).toEqual(["", true]);
});

test("a device that does not answer is not waited for long", async () => {
  const written: Uint8Array[] = [];
  const line = new ControlLine((bytes) => written.push(bytes));
  const pasted = line.paste("日本");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await pasted).toBe(false);
  expect(written).toEqual([
    askClipboard,
    setClipboard("日本", 1, true),
    setClipboard("", 2, false),
  ]);
});

test("input turns the screen on, and not again while it goes on", () => {
  const home = { type: "key", key: "home" } as const;
  const { device, line } = setup();
  line.act(home, size);
  line.act(home, size);
  const wake = wakeMessage.toString("hex");
  expect(device.written.filter((message) => message === wake)).toHaveLength(1);
  vi.advanceTimersByTime(6_000);
  line.act(home, size);
  expect(device.written.filter((message) => message === wake)).toHaveLength(2);
});
