import type { DeviceInput, DeviceKey, DeviceTouchPhase } from "@whaleshark/protocol";
import type { ScreenSize } from "./scrcpy-stream.ts";

/** Messages on scrcpy's control socket, by the first byte. All numbers are big-endian. */
const type = {
  key: 0,
  text: 1,
  touch: 2,
  scroll: 3,
  askClipboard: 8,
  clipboard: 9,
  renew: 17,
} as const;
/** The first byte of what the device answers. */
const answer = { clipboard: 0, done: 1 } as const;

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
/** Android's `KEYCODE_WAKEUP`. Without any effect while the screen is on. */
export const wakeKey = 224;
/** Android's `MotionEvent.ACTION_*`. */
const touchActions: Record<DeviceTouchPhase, number> = { down: 0, up: 1, move: 2, cancel: 3 };
const fullPressure = 0xffff;
/** scrcpy's limit for a text that it types. */
const maxTypedText = 300;
/** What Android's own keyboard has, and the letters that scrcpy puts together from two of its keys. */
const typed = /^[\x20-\x7eÀ-ÃÈ-ÏÑ-ÖÙ-Ýà-ãè-ïñ-öù-ýÿÄäÇçß]+$/;
/** scrcpy takes a scroll as a signed fraction of 16 steps in 16 bits. */
const scrollUnit = 0x8000 / 16;

function keyMessage(action: 0 | 1, code: number): Buffer {
  const bytes = Buffer.alloc(14);
  bytes[0] = type.key;
  bytes[1] = action;
  bytes.writeUInt32BE(code, 2);
  return bytes;
}

const keyPress = (code: number) => Buffer.concat([keyMessage(0, code), keyMessage(1, code)]);
export const wakeMessage = keyPress(wakeKey);

/** Undefined for a text that cannot be typed. */
export function typeMessage(text: string): Buffer | undefined {
  const written = Buffer.from(text);
  if (written.length > maxTypedText || !typed.test(text)) return;
  const head = Buffer.alloc(5);
  head[0] = type.text;
  head.writeUInt32BE(written.length, 1);
  return Buffer.concat([head, written]);
}

/** The device answers with the text in its clipboard, and not at all when there is none. */
export const askClipboard = Uint8Array.of(type.askClipboard, 0);

/** The device answers with the `sequence` once it is done, which is over 0. */
export function setClipboard(text: string, sequence: number, pastes: boolean): Buffer {
  const written = Buffer.from(text);
  const head = Buffer.alloc(14);
  head[0] = type.clipboard;
  head.writeBigUInt64BE(BigInt(sequence), 1);
  head[9] = pastes ? 1 : 0;
  head.writeUInt32BE(written.length, 10);
  return Buffer.concat([head, written]);
}

/** What the device said: the text of its clipboard, or the sequence of what is done. */
export function readAnswers(bytes: Buffer): { answers: (string | number)[]; rest: Buffer } {
  const answers: (string | number)[] = [];
  let at = 0;
  for (;;) {
    const kind = bytes[at];
    const left = bytes.length - at;
    if (kind === answer.done && left >= 9) {
      answers.push(Number(bytes.readBigUInt64BE(at + 1)));
      at += 9;
    } else if (kind === answer.clipboard && left >= 5 && left >= 5 + bytes.readUInt32BE(at + 1)) {
      const end = at + 5 + bytes.readUInt32BE(at + 1);
      answers.push(bytes.toString("utf8", at + 5, end));
      at = end;
    } else return { answers, rest: bytes.subarray(at) };
  }
}

function writePlace(bytes: Buffer, at: number, place: { x: number; y: number }, size: ScreenSize) {
  bytes.writeInt32BE(Math.min(size.width - 1, Math.floor(place.x * size.width)), at);
  bytes.writeInt32BE(Math.min(size.height - 1, Math.floor(place.y * size.height)), at + 4);
  bytes.writeUInt16BE(size.width, at + 8);
  bytes.writeUInt16BE(size.height, at + 10);
}

/** `size` is that of the video, by which scrcpy finds the place on the screen. */
export function controlMessage(
  input: Exclude<DeviceInput, { type: "rotate" | "text" }>,
  size: ScreenSize,
): Buffer {
  switch (input.type) {
    case "key":
      return keyPress(keyCodes[input.key]);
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
