export interface VideoPicture {
  isFull: boolean;
  /** In milliseconds. */
  time: number;
  bytes: Uint8Array;
}

/** Pictures that wait in the decoder. It normally holds one or two. */
const maxWaiting = 8;
const parameterSet = 7;

/**
 * The codec's name for the decoder, from the first parameter set in an access unit of H.264 in
 * Annex B form: `avc1.` and its profile, constraints and level.
 */
export function codecOf(bytes: Uint8Array): string | undefined {
  for (let i = 0; i + 6 < bytes.length; i++) {
    if (bytes[i] !== 0 || bytes[i + 1] !== 0 || bytes[i + 2] !== 1) continue;
    if ((bytes[i + 3]! & 0x1f) !== parameterSet) continue;
    const parts = [...bytes.subarray(i + 4, i + 7)];
    return `avc1.${parts.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  }
  return undefined;
}

export const canDecode = () => typeof VideoDecoder === "function";

/**
 * Decodes the video of a screen. `lost` asks for a new full picture, and until it is there every
 * other picture is left out.
 */
export class ScreenDecoder {
  readonly #draw: (frame: VideoFrame) => void;
  readonly #lost: (isBroken: boolean) => void;
  #decoder: VideoDecoder | undefined;
  #codec: string | undefined;
  #needsFull = true;

  constructor(draw: (frame: VideoFrame) => void, lost: (isBroken: boolean) => void) {
    this.#draw = draw;
    this.#lost = lost;
  }

  decode({ isFull, time, bytes }: VideoPicture): void {
    if (this.#needsFull && !isFull) return;
    try {
      if (isFull) this.#configure(codecOf(bytes));
      if (this.#decoder!.decodeQueueSize > maxWaiting && !isFull) return this.#lose(false);
      this.#decoder!.decode(
        new EncodedVideoChunk({
          type: isFull ? "key" : "delta",
          timestamp: time * 1000,
          data: bytes,
        }),
      );
      this.#needsFull = false;
    } catch {
      this.#lose(true);
    }
  }

  /** The next picture is a full one, and maybe of another size. */
  restart(): void {
    this.#needsFull = true;
    this.#codec = undefined;
  }

  close(): void {
    if (this.#decoder && this.#decoder.state !== "closed") this.#decoder.close();
    this.#decoder = undefined;
  }

  #configure(codec: string | undefined): void {
    if (this.#decoder && codec === this.#codec) return;
    if (!codec) throw new Error("A full picture without its parameter set");
    this.close();
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.#decoder === decoder) this.#draw(frame);
        frame.close();
      },
      error: () => {
        if (this.#decoder === decoder) this.#lose(true);
      },
    });
    decoder.configure({ codec, optimizeForLatency: true });
    this.#decoder = decoder;
    this.#codec = codec;
  }

  #lose(isBroken: boolean): void {
    this.#needsFull = true;
    if (isBroken) {
      this.close();
      this.#codec = undefined;
    }
    this.#lost(isBroken);
  }
}
