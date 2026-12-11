/** The ASCII text `WHALESHARK` and a line feed. Each side sends it first, before any frame. */
export const preamble: Uint8Array = new TextEncoder().encode("WHALESHARK\n");

/** The frame kinds. A receiver skips a frame of any other kind. */
export const frameKind = {
  /** One JSON object as UTF-8 text. */
  message: 0x01,
} as const;

/** The most bytes a frame may declare after the peer's hello was accepted: 16 MiB. */
export const maxFrameLength = 16 * 1024 * 1024;

/** The most bytes a frame may declare until the peer's hello was accepted: 64 KiB. */
export const maxFrameLengthBeforeHello = 64 * 1024;

/** The size of the length that starts every frame. */
export const frameHeaderLength = 4;

/** One frame: its kind and its body, the bytes after the kind. */
export interface Frame {
  kind: number;
  body: Uint8Array;
}

/**
 * Encodes one frame: its length, its kind and its body. Throws a RangeError when the frame would
 * be longer than `limit`, which is the protocol's frame limit unless a smaller one is given.
 */
export function encodeFrame(kind: number, body: Uint8Array, limit = maxFrameLength): Uint8Array {
  if (!Number.isInteger(kind) || kind < 0 || kind > 0xff) {
    throw new RangeError(`A frame kind is one byte, not ${kind}`);
  }
  const length = 1 + body.length;
  if (length > limit) {
    throw new RangeError(`A frame of ${length} bytes is over the limit of ${limit} bytes`);
  }
  const bytes = new Uint8Array(frameHeaderLength + length);
  new DataView(bytes.buffer).setUint32(0, length);
  bytes[frameHeaderLength] = kind;
  bytes.set(body, frameHeaderLength + 1);
  return bytes;
}

/** Why a stream cannot be read any further. */
export type StreamError =
  | { kind: "no_preamble" }
  | { kind: "frame_length"; length: number; limit: number };

/** What the decoder has next: a frame, a stream error, or nothing until more bytes arrive. */
export type DecodeResult = { frame: Frame } | { error: StreamError } | undefined;

/**
 * Decodes one side of a stream: the preamble, then frames. It is incremental: `push` takes bytes
 * in pieces of any size, split anywhere, and `next` returns the frames in order. Call `next` until
 * it returns undefined after every `push`, so that at most one incomplete frame is held.
 *
 * A frame length out of bounds is reported as soon as its 4 bytes are read, before any body. The
 * body of the frame being read is copied into blocks of at most 64 KiB as it arrives, each byte
 * once, and the blocks are joined once when the frame is complete. The memory used therefore grows
 * with what has arrived, never with what a length declares, and no piece is kept after it has
 * been read. After an error the decoder returns that error and reads nothing more.
 */
export class FrameDecoder {
  /** The longest frame accepted, checked as each length is read. */
  limit: number;

  /** Pieces pushed and not yet read, from `#pieceIndex` on. */
  #pieces: Uint8Array[] = [];
  #pieceIndex = 0;
  #pieceOffset = 0;
  #preambleRead = 0;
  #header = new Uint8Array(frameHeaderLength);
  #headerRead = 0;
  /** The length of the frame being read, once its header is complete. */
  #frameLength: number | undefined;
  /** Full blocks of the body being read, then the block being filled. */
  #body: Uint8Array[] = [];
  #block: Uint8Array | undefined;
  #blockFilled = 0;
  #bodyRead = 0;
  #error: StreamError | undefined;

  constructor(limit = maxFrameLengthBeforeHello) {
    this.limit = limit;
  }

  /** Bytes received and not yet decoded: those of the frame being read and those after it. */
  get bufferedBytes(): number {
    let unread = -this.#pieceOffset;
    for (let i = this.#pieceIndex; i < this.#pieces.length; i++) unread += this.#pieces[i]!.length;
    return unread + this.#bodyRead + this.#headerRead;
  }

  /** The bytes allocated for the body of the frame being read. */
  get allocatedBytes(): number {
    let allocated = this.#block?.length ?? 0;
    for (const block of this.#body) allocated += block.length;
    return allocated;
  }

  push(bytes: Uint8Array): void {
    if (this.#error || bytes.length === 0) return;
    this.#pieces.push(bytes);
  }

  next(): DecodeResult {
    if (this.#error) return { error: this.#error };
    while (this.#pieceIndex < this.#pieces.length) {
      const piece = this.#pieces[this.#pieceIndex]!;
      const available = piece.length - this.#pieceOffset;
      if (available === 0) {
        // Moving an index keeps reading linear however many pieces wait.
        this.#pieceIndex++;
        this.#pieceOffset = 0;
        if (this.#pieceIndex === this.#pieces.length) {
          this.#pieces = [];
          this.#pieceIndex = 0;
        }
        continue;
      }
      if (this.#preambleRead < preamble.length) {
        if (piece[this.#pieceOffset] !== preamble[this.#preambleRead]) {
          return this.#fail({ kind: "no_preamble" });
        }
        this.#pieceOffset++;
        this.#preambleRead++;
        continue;
      }
      if (this.#frameLength === undefined) {
        const take = Math.min(available, frameHeaderLength - this.#headerRead);
        this.#header.set(
          piece.subarray(this.#pieceOffset, this.#pieceOffset + take),
          this.#headerRead,
        );
        this.#pieceOffset += take;
        this.#headerRead += take;
        if (this.#headerRead < frameHeaderLength) continue;
        const length = new DataView(this.#header.buffer).getUint32(0);
        if (length < 1 || length > this.limit) {
          return this.#fail({ kind: "frame_length", length, limit: this.limit });
        }
        this.#frameLength = length;
        continue;
      }
      if (this.#block === undefined) {
        this.#block = new Uint8Array(Math.min(blockLength, this.#frameLength - this.#bodyRead));
        this.#blockFilled = 0;
      }
      const take = Math.min(available, this.#block.length - this.#blockFilled);
      this.#block.set(
        piece.subarray(this.#pieceOffset, this.#pieceOffset + take),
        this.#blockFilled,
      );
      this.#pieceOffset += take;
      this.#blockFilled += take;
      this.#bodyRead += take;
      if (this.#blockFilled === this.#block.length) {
        this.#body.push(this.#block);
        this.#block = undefined;
      }
      if (this.#bodyRead === this.#frameLength) return { frame: this.#takeFrame() };
    }
    return undefined;
  }

  #takeFrame(): Frame {
    const bytes = join(this.#body, this.#bodyRead);
    this.#body = [];
    this.#bodyRead = 0;
    this.#headerRead = 0;
    this.#frameLength = undefined;
    return { kind: bytes[0]!, body: bytes.subarray(1) };
  }

  #fail(error: StreamError): DecodeResult {
    this.#error = error;
    this.#pieces = [];
    this.#pieceIndex = 0;
    this.#pieceOffset = 0;
    this.#headerRead = 0;
    this.#body = [];
    this.#block = undefined;
    this.#bodyRead = 0;
    return { error };
  }
}

/** The size of the blocks a body is collected in. */
const blockLength = 64 * 1024;

function join(pieces: Uint8Array[], length: number): Uint8Array {
  if (pieces.length === 1) return pieces[0]!;
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.length;
  }
  return bytes;
}
