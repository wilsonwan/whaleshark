import { expect, test, vi } from "vite-plus/test";
import { DesktopControl } from "./desktop-input.ts";

test.each([true, false])("keys and clicks follow both pastes with clipboard reply %s", (reply) => {
  vi.useFakeTimers();
  const sent: Buffer[] = [];
  const control = new DesktopControl((bytes) => sent.push(bytes));
  try {
    const size = { width: 100, height: 100 };
    control.cut(Buffer.of(1, 0, 0, 1), true);
    control.act({ type: "text", text: "一" }, size);
    const first = sent.length;
    control.act({ type: "text", text: "二" }, size);
    control.act({ type: "key", key: "enter" }, size);
    control.act({ type: "pointer", buttons: 1, x: 0.5, y: 0.5 }, size);
    expect(sent).toHaveLength(first);
    const finish = () =>
      reply ? control.cut(Buffer.of(2, 0, 0, 1), true) : vi.advanceTimersByTime(2000);
    finish();
    expect(sent.at(-1)?.readUInt32BE(4)).toBe(0xffe1);
    finish();
    expect(sent.slice(-3)).toEqual([
      Buffer.of(4, 1, 0, 0, 0, 0, 255, 13),
      Buffer.of(4, 0, 0, 0, 0, 0, 255, 13),
      Buffer.of(5, 1, 0, 50, 0, 50),
    ]);
  } finally {
    control.release();
    vi.useRealTimers();
  }
});
