import { constants, deflateSync, inflateSync } from "node:zlib";
import type { DesktopInput, DeviceInput, DeviceKey } from "@whaleshark/protocol";
import type { ScreenSize } from "./scrcpy-stream.ts";

const keys: Partial<Record<DeviceKey, number>> = {
  enter: 0xff0d,
  backspace: 0xff08,
  delete: 0xffff,
  tab: 0xff09,
  escape: 0xff1b,
  up: 0xff52,
  down: 0xff54,
  left: 0xff51,
  right: 0xff53,
  start: 0xff50,
  end: 0xff57,
  pageUp: 0xff55,
  pageDown: 0xff56,
};
const caps = 1 << 24,
  request = 1 << 25,
  peek = 1 << 26,
  notify = 1 << 27,
  provide = 1 << 28;
const utf8 = 1;
const shortcutModifiers = [0xffe3, 0xffe4, 0xffe7, 0xffe8, 0xffe9, 0xffea, 0xffeb, 0xffec];

type Paste = { type: "paste"; text: string; done: (sent: boolean) => void };
type Input = DesktopInput | DeviceInput | Paste;

export class DesktopControl {
  readonly #write: (bytes: Buffer) => void;
  readonly #held = new Set<number>();
  extendedButtons = false;
  #buttons = 0;
  #x = 0;
  #y = 0;
  #right = 0;
  #down = 0;
  #clipboard = "";
  #paste: string | undefined;
  #pasting = false;
  #done: Paste["done"] | undefined;
  readonly #pending: { input: Input; size: ScreenSize }[] = [];
  #restore: NodeJS.Timeout | undefined;
  #extended = false;
  #ownsClipboard = false;

  constructor(write: (bytes: Buffer) => void) {
    this.#write = write;
  }

  #key(symbol: number, down: boolean) {
    const bytes = Buffer.alloc(8);
    bytes.set([4, Number(down)]);
    bytes.writeUInt32BE(symbol, 4);
    this.#write(bytes);
    if (down) this.#held.add(symbol);
    else this.#held.delete(symbol);
  }

  #press(symbol: number) {
    this.#key(symbol, true);
    this.#key(symbol, false);
  }

  #pointer(buttons: number) {
    // ExtendedPointerEvent reserves bit seven for an extra byte after the coordinates.
    const extra = buttons >> 7;
    const bytes = Buffer.alloc(extra ? 7 : 6);
    bytes.set([5, (buttons & 127) | (extra ? 128 : 0)]);
    if (extra) bytes[6] = extra;
    bytes.writeUInt16BE(this.#x, 2);
    bytes.writeUInt16BE(this.#y, 4);
    this.#write(bytes);
  }

  #wheel(steps: number, negative: number, positive: number) {
    for (let i = 0; i < Math.abs(Math.trunc(steps)); i++) {
      this.#pointer(this.#buttons | (steps < 0 ? negative : positive));
      this.#pointer(this.#buttons);
    }
    return steps % 1;
  }

  act(input: Input, size: ScreenSize) {
    if (this.#pasting) {
      this.#pending.push({ input, size });
      return;
    }
    if ("x" in input) {
      this.#x = Math.min(size.width - 1, Math.floor(size.width * input.x));
      this.#y = Math.min(size.height - 1, Math.floor(size.height * input.y));
    }
    switch (input.type) {
      case "rotate":
        return;
      case "key": {
        const symbol = keys[input.key];
        if (symbol) this.#press(symbol);
        return;
      }
      case "keysym":
        return this.#key(input.keysym, input.down);
      case "scroll":
        this.#down = this.#wheel(this.#down + input.down, 8, 16);
        this.#right = this.#wheel(this.#right + input.right, 32, 64);
        return;
      case "pointer":
        // RFB buttons 4–7 are wheels. The side buttons are 8 and 9.
        this.#buttons =
          (input.buttons & 7) | (this.extendedButtons ? (input.buttons & 24) << 4 : 0);
        break;
      case "touch":
        if (input.finger !== 0 || (input.phase !== "down" && !this.#buttons)) return;
        this.#buttons = input.phase === "up" || input.phase === "cancel" ? 0 : 1;
        break;
      case "paste":
        if (!this.#extended) return input.done(false);
        this.#done = input.done;
        return this.#triggerPaste(input.text);
      case "text":
        if (
          this.#extended &&
          (/[^ -~]/.test(input.text) ||
            (this.#paste !== undefined &&
              !shortcutModifiers.some((symbol) => this.#held.has(symbol))))
        )
          return this.#triggerPaste(input.text);
        if (/[\r\n\t]/.test(input.text)) return;
        for (const char of input.text) {
          const code = char.codePointAt(0)!;
          this.#press(code > 255 ? 0x1000000 + code : code);
        }
        return;
    }
    this.#pointer(this.#buttons);
  }

  #send(flags: number, data = Buffer.alloc(0)) {
    const bytes = Buffer.alloc(12);
    bytes[0] = 6;
    bytes.writeInt32BE(-4 - data.length, 4);
    bytes.writeUInt32BE(flags, 8);
    this.#write(Buffer.concat([bytes, data]));
  }

  #offer(text: string) {
    const value = Buffer.from(text.replace(/\r?\n/g, "\r\n") + "\0");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(value.length);
    this.#send(provide | utf8, deflateSync(Buffer.concat([length, value])));
  }

  get clipboard() {
    return this.#clipboard;
  }

  cut(bytes: Buffer, extended: boolean) {
    if (!extended) {
      this.#clipboard = bytes.toString("latin1");
      return;
    }
    const flags = bytes.readUInt32BE();
    if (flags & caps) {
      this.#extended = true;
      this.#send(caps | request | peek | notify | provide | utf8, Buffer.alloc(4));
      this.#send(peek);
    } else if (flags & notify) {
      if (flags & utf8) {
        this.#ownsClipboard = false;
        if (!this.#pasting) {
          this.#paste = undefined;
          clearTimeout(this.#restore);
        }
        this.#send(request | utf8);
      } else if (this.#paste === undefined) this.#clipboard = "";
    } else if (flags & peek) this.#send(notify | utf8);
    else if (flags & provide && flags & utf8) {
      const data = inflateSync(bytes.subarray(4), {
        finishFlush: constants.Z_SYNC_FLUSH,
        maxOutputLength: 4 * 1024 * 1024,
      });
      this.#clipboard = data
        .toString("utf8", 4, 4 + data.readUInt32BE())
        .replace(/\0$/, "")
        .replaceAll("\r\n", "\n");
    } else if (flags & request && flags & utf8) {
      this.#offer(this.#paste ?? this.#clipboard);
      if (this.#pasting) this.#nextPaste(true);
    }
  }

  #triggerPaste(text: string) {
    this.#pasting = true;
    this.#ownsClipboard = true;
    this.#paste = text;
    this.#send(notify | utf8);
    const shift = 0xffe1;
    const held = this.#held.has(shift);
    if (!held) this.#key(shift, true);
    this.#press(0xff63);
    if (!held) this.#key(shift, false);
    clearTimeout(this.#restore);
    this.#restore = setTimeout(() => this.#nextPaste(false), 2000);
  }

  #nextPaste(sent: boolean) {
    this.#done?.(sent);
    this.#done = undefined;
    clearTimeout(this.#restore);
    this.#pasting = false;
    while (!this.#pasting && this.#pending.length) {
      const { input, size } = this.#pending.shift()!;
      this.act(input, size);
    }
    if (!this.#pasting) this.#restore = setTimeout(() => this.#restoreClipboard(), 500);
  }

  #restoreClipboard() {
    if (this.#paste === undefined) return;
    this.#paste = undefined;
    this.#send(notify | utf8);
  }

  release() {
    this.#done?.(false);
    this.#done = undefined;
    for (const { input } of this.#pending) if (input.type === "paste") input.done(false);
    this.#pending.length = 0;
    this.#pasting = false;
    clearTimeout(this.#restore);
    this.#restoreClipboard();
    for (const symbol of this.#held) this.#key(symbol, false);
    if (this.#buttons) this.#pointer(0);
    this.#buttons = this.#down = this.#right = 0;
    return this.#ownsClipboard ? this.#clipboard : undefined;
  }
}
