import type { DevicePicture } from "@whaleshark/protocol";

/** The control message that asks for a new full picture. */
export const renewMessage = Uint8Array.of(17);

const headBytes = 12;
const h264 = 0x68323634;
const maxPacketBytes = 16 * 1024 * 1024;

export interface ScreenSize {
  width: number;
  height: number;
}

export interface StreamSink {
  size(size: ScreenSize): void;
  picture(picture: DevicePicture): void;
}

/**
 * Reads what scrcpy sends on its video socket. The decoder's settings, which scrcpy sends alone, go
 * in front of each full picture, so that a full picture is enough to begin with. Throws when the
 * bytes are not such a stream.
 */
export class ScrcpyStream {
  readonly #sink: StreamSink;
  #waiting: Buffer[] = [];
  #size = 0;
  #hasCodec = false;
  #settings = Buffer.alloc(0);

  constructor(sink: StreamSink) {
    this.#sink = sink;
  }

  push(bytes: Buffer): void {
    this.#waiting.push(bytes);
    this.#size += bytes.length;
    while (this.#next());
  }

  #next(): boolean {
    if (!this.#hasCodec) {
      const codec = this.#take(4);
      if (!codec) return false;
      if (codec.readUInt32BE(0) !== h264) throw new Error("The device sends no H.264");
      this.#hasCodec = true;
    }
    const head = this.#peek(headBytes);
    if (!head) return false;
    const flags = head[0]!;
    if (flags & 0x80) {
      this.#take(headBytes);
      this.#sink.size({ width: head.readUInt32BE(4), height: head.readUInt32BE(8) });
      return true;
    }
    const size = head.readUInt32BE(8);
    if (size > maxPacketBytes) throw new Error("The device sent a picture that is too large");
    const packet = this.#take(headBytes + size)?.subarray(headBytes);
    if (!packet) return false;
    if (flags & 0x40) {
      this.#settings = Buffer.from(packet);
      return true;
    }
    const isFull = (flags & 0x20) !== 0;
    const micros = head.readBigUInt64BE(0) & 0x1fff_ffff_ffff_ffffn;
    if (size > 0)
      this.#sink.picture({
        isFull,
        isImage: false,
        time: Number((micros / 1000n) & 0xffff_ffffn),
        bytes: isFull ? Buffer.concat([this.#settings, packet]) : packet,
      });
    return true;
  }

  #peek(size: number): Buffer | undefined {
    if (this.#size < size) return;
    if (this.#waiting[0]!.length < size) this.#waiting = [Buffer.concat(this.#waiting)];
    return this.#waiting[0]!.subarray(0, size);
  }

  #take(size: number): Buffer | undefined {
    const bytes = this.#peek(size);
    if (!bytes) return;
    const rest = this.#waiting[0]!.subarray(size);
    if (rest.length) this.#waiting[0] = rest;
    else this.#waiting.shift();
    this.#size -= size;
    return bytes;
  }
}
