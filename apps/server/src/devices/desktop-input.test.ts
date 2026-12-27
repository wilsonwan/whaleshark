import { inflateSync } from "node:zlib";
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

test("a desktop paste offers all ASCII text without typing any of it", () => {
  const sent: Buffer[] = [];
  const control = new DesktopControl((bytes) => sent.push(bytes));
  const done = vi.fn();
  try {
    control.cut(Buffer.of(31, 0, 0, 1), true);
    control.act({ type: "paste", done, text: "one\ttwo\nthree\n" }, { width: 100, height: 100 });
    expect(sent.filter((bytes) => bytes[0] === 4).map((bytes) => bytes.readUInt32BE(4))).toEqual([
      0xffe1, 0xff63, 0xff63, 0xffe1,
    ]);
    expect(done).not.toHaveBeenCalled();
    control.cut(Buffer.of(2, 0, 0, 1), true);
    expect(inflateSync(sent.at(-1)!.subarray(12)).toString("utf8", 4)).toBe(
      "one\ttwo\r\nthree\r\n\0",
    );
    expect(done).toHaveBeenCalledWith(true);
  } finally {
    control.release();
  }
});

test("a paste fails without clipboard support or a clipboard request", () => {
  vi.useFakeTimers();
  const write = vi.fn();
  const control = new DesktopControl(write);
  const done = vi.fn();
  const paste = () => control.act({ type: "paste", done, text: "plain" }, { width: 1, height: 1 });
  try {
    paste();
    expect(write).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith(false);
    control.cut(Buffer.of(31, 0, 0, 1), true);
    paste();
    vi.advanceTimersByTime(2000);
    expect(done.mock.calls).toEqual([[false], [false]]);
    paste();
    paste();
    control.release();
    expect(done.mock.calls).toEqual([[false], [false], [false], [false]]);
  } finally {
    control.release();
    vi.useRealTimers();
  }
});

test("legacy desktop text frames cannot press Return or Tab", () => {
  const write = vi.fn();
  const control = new DesktopControl(write);
  control.act({ type: "text", text: "a\tb\n" }, { width: 1, height: 1 });
  expect(write).not.toHaveBeenCalled();
});

test("a phone shortcut stays a keystroke during clipboard restoration", () => {
  const sent: Buffer[] = [];
  const control = new DesktopControl((bytes) => sent.push(bytes));
  const size = { width: 100, height: 100 };
  try {
    control.cut(Buffer.of(31, 0, 0, 1), true);
    control.act({ type: "text", text: "a\nb" }, size);
    control.act({ type: "keysym", keysym: 0xffe3, down: true }, size);
    control.act({ type: "text", text: "z" }, size);
    control.act({ type: "keysym", keysym: 0xffe3, down: false }, size);
    control.cut(Buffer.of(2, 0, 0, 1), true);
    expect(sent.slice(-4).map((bytes) => [bytes[1], bytes.readUInt32BE(4)])).toEqual([
      [1, 0xffe3],
      [1, 122],
      [0, 122],
      [0, 0xffe3],
    ]);
  } finally {
    control.release();
  }
});
