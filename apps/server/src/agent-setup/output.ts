import {
  maxSetupLinkLength,
  maxSetupOutputBytes,
  maxSetupTextBytes,
  setupLinkSchema,
} from "@whaleshark/protocol";

class Tail {
  #bytes = Buffer.alloc(maxSetupTextBytes);
  #end = 0;
  #size = 0;
  #line = 0;

  add(text: string) {
    const bytes = Buffer.from(text);
    const first = Math.min(bytes.length, this.#bytes.length - this.#end);
    bytes.copy(this.#bytes, this.#end, 0, first);
    bytes.copy(this.#bytes, 0, first);
    this.#end = (this.#end + bytes.length) % this.#bytes.length;
    this.#size = Math.min(this.#bytes.length, this.#size + bytes.length);
    const lf = bytes.lastIndexOf(10);
    this.#line = lf < 0 ? Math.min(this.#size, this.#line + bytes.length) : bytes.length - lf - 1;
  }

  replaceLine() {
    if (!this.#line) return false;
    this.#end = (this.#end + this.#bytes.length - this.#line) % this.#bytes.length;
    this.#size -= this.#line;
    this.#line = 0;
    return true;
  }

  read(limit: number) {
    const size = Math.min(limit, this.#size);
    const start = (this.#end + this.#bytes.length - size) % this.#bytes.length;
    const bytes =
      start + size <= this.#bytes.length
        ? this.#bytes.subarray(start, start + size)
        : Buffer.concat([this.#bytes.subarray(start), this.#bytes.subarray(0, this.#end)]);
    let offset = 0;
    while ((bytes[offset] & 0xc0) === 0x80) offset++;
    return bytes.toString("utf8", offset);
  }
}

class Addresses {
  latest?: string;
  #prefix = "";
  #candidate = "";
  #length = 0;

  read(char: string) {
    if (/[\s"'<>]/u.test(char)) {
      if (this.#candidate && setupLinkSchema.safeParse(this.#candidate).success)
        this.latest = this.#candidate;
      this.reset();
    } else if (this.#length === 0) {
      this.#prefix = (this.#prefix + char).slice(-8);
      if (this.#prefix.toLowerCase() === "https://") {
        this.#candidate = this.#prefix;
        this.#length = 8;
      }
    } else if (this.#length <= maxSetupLinkLength) {
      if (++this.#length > maxSetupLinkLength) this.#candidate = "";
      else this.#candidate += char;
    }
  }

  reset() {
    this.#prefix = this.#candidate = "";
    this.#length = 0;
  }
}

type Escape = "escape" | "intermediate" | "csi" | "string" | "terminator";

export class SetupOutput {
  #tail = new Tail();
  #addresses?: Addresses;
  #escape?: Escape;
  #cr = false;
  #emit: (text: string, link?: string, replace?: true) => void;

  constructor(signIn: boolean, emit: (text: string, link?: string, replace?: true) => void) {
    if (signIn) this.#addresses = new Addresses();
    this.#emit = emit;
  }

  get text() {
    return this.#tail.read(maxSetupTextBytes);
  }

  last(bytes: number) {
    return this.#tail.read(bytes);
  }

  push(chunk: string) {
    let text = "";
    let bytes = 0;
    let line = 0;
    let lineBytes = 0;
    let replace: true | undefined;
    let sentLink = this.#addresses?.latest;
    const flush = () => {
      if (!replace && !text && sentLink === this.#addresses?.latest) return;
      this.#tail.add(text);
      sentLink = this.#addresses?.latest;
      this.#emit(text, sentLink, replace);
      replace = undefined;
      text = "";
      bytes = line = lineBytes = 0;
    };
    for (const char of chunk) {
      if (this.#control(char)) {
        if (!this.#escape && /\s/u.test(char)) this.#addresses?.read(char);
        continue;
      }
      if (this.#cr && char !== "\n") {
        if (line === 0 && this.#tail.replaceLine()) replace = true;
        text = text.slice(0, line);
        bytes = lineBytes;
      }
      this.#cr = char === "\r";
      if (this.#cr) {
        this.#addresses?.read(char);
        continue;
      }
      const length = Buffer.byteLength(char);
      if (bytes + length > maxSetupOutputBytes) flush();
      this.#addresses?.read(char);
      text += char;
      bytes += length;
      if (char === "\n") {
        line = text.length;
        lineBytes = bytes;
      }
    }
    flush();
  }

  end() {
    const previous = this.#addresses?.latest;
    this.#addresses?.read("\n");
    if (this.#addresses?.latest !== previous) this.#emit("", this.#addresses?.latest);
  }

  #control(char: string) {
    const state = this.#escape;
    if (state === "string" || state === "terminator") {
      if (char === "\x07" || char === "\x9c" || (state === "terminator" && char === "\\"))
        this.#escape = undefined;
      else this.#escape = char === "\x1b" ? "terminator" : "string";
    } else if (char === "\x1b") this.#escape = "escape";
    else if (char === "\x9b" || (state === "escape" && char === "[")) this.#escape = "csi";
    else if (/[\x90\x98\x9d-\x9f]/.test(char) || (state === "escape" && "]PX^_".includes(char)))
      this.#escape = "string";
    else if (state === "csi") {
      if (char >= "@" && char <= "~") this.#escape = undefined;
    } else if (state) this.#escape = char >= " " && char <= "/" ? "intermediate" : undefined;
    else return char !== "\n" && char !== "\r" && /\p{Cc}/u.test(char);
    return true;
  }
}
