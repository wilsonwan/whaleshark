import type { DeviceInput, DeviceKey, DeviceTouchPhase } from "@whaleshark/protocol";
import type { ScreenSize } from "./scrcpy-stream.ts";

/** Messages on scrcpy's control socket, by the first byte. All numbers are big-endian. */
const type = { key: 0, text: 1, touch: 2, scroll: 3, clipboard: 9, renew: 17 } as const;

/** Asks for a new full picture. */
export const renewMessage = Uint8Array.of(type.renew);

/** Android's `KeyEvent.KEYCODE_*`. */
export const keyCodes: Record<DeviceKey, number> = {
  back: 4,
  home: 3,
  recents: 187,
  enter: 66,
  backspace: 67,
  delete: 112,
  tab: 61,
  escape: 111,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  start: 122,
  end: 123,
  pageUp: 92,
  pageDown: 93,
};
/** Android's `MotionEvent.ACTION_*`. */
const touchActions: Record<DeviceTouchPhase, number> = { down: 0, up: 1, move: 2, cancel: 3 };
const fullPressure = 0xffff;
/** scrcpy's limit for a text that it types. It types only what a keyboard of the device has. */
const maxTypedText = 300;
const typed = /^[\x20-\x7e]+$/;
/** scrcpy takes a scroll as a signed fraction of 16 steps in 16 bits. */
const scrollUnit = 0x8000 / 16;

function keyMessage(action: 0 | 1, code: number): Buffer {
  const bytes = Buffer.alloc(14);
  bytes[0] = type.key;
  bytes[1] = action;
  bytes.writeUInt32BE(code, 2);
  return bytes;
}

function textMessage(text: string): Buffer {
  const written = Buffer.from(text);
  if (written.length <= maxTypedText && typed.test(text)) {
    const head = Buffer.alloc(5);
    head[0] = type.text;
    head.writeUInt32BE(written.length, 1);
    return Buffer.concat([head, written]);
  }
  return pasteMessage(text);
}

/** The device answers a `sequence` over 0 with `pastedBytes` bytes once it has pasted the text. */
export function pasteMessage(text: string, sequence = 0): Buffer {
  const written = Buffer.from(text);
  const head = Buffer.alloc(14);
  head[0] = type.clipboard;
  head.writeBigUInt64BE(BigInt(sequence), 1);
  head[9] = 1;
  head.writeUInt32BE(written.length, 10);
  return Buffer.concat([head, written]);
}
export const pastedBytes = 9;

function writePlace(bytes: Buffer, at: number, place: { x: number; y: number }, size: ScreenSize) {
  bytes.writeInt32BE(Math.min(size.width - 1, Math.floor(place.x * size.width)), at);
  bytes.writeInt32BE(Math.min(size.height - 1, Math.floor(place.y * size.height)), at + 4);
  bytes.writeUInt16BE(size.width, at + 8);
  bytes.writeUInt16BE(size.height, at + 10);
}

/** `size` is that of the video, by which scrcpy finds the place on the screen. */
export function controlMessage(
  input: Exclude<DeviceInput, { type: "rotate" }>,
  size: ScreenSize,
): Buffer {
  switch (input.type) {
    case "key": {
      const code = keyCodes[input.key];
      return Buffer.concat([keyMessage(0, code), keyMessage(1, code)]);
    }
    case "text":
      return textMessage(input.text);
    case "touch": {
      const bytes = Buffer.alloc(32);
      bytes[0] = type.touch;
      bytes[1] = touchActions[input.phase];
      bytes.writeBigInt64BE(BigInt(input.finger), 2);
      writePlace(bytes, 10, input, size);
      const isDown = input.phase === "down" || input.phase === "move";
      bytes.writeUInt16BE(isDown ? fullPressure : 0, 22);
      return bytes;
    }
    case "scroll": {
      const bytes = Buffer.alloc(21);
      bytes[0] = type.scroll;
      writePlace(bytes, 1, input, size);
      const steps = (value: number) =>
        Math.max(-0x8000, Math.min(0x7fff, Math.round(value * scrollUnit)));
      bytes.writeInt16BE(steps(input.right), 13);
      bytes.writeInt16BE(steps(-input.down), 15);
      return bytes;
    }
  }
}
