import type { DevicePicture } from "@whaleshark/protocol";
import type { ScreenSize } from "../devices/scrcpy-stream.ts";

const unitTypes = { settings: 7, pictureSettings: 8 } as const;
const startCode = Buffer.from([0, 0, 1]);
/** What the index needs beside its tables. */
const indexBytes = 1024;
const bytesPerPicture = 12;
const bytesPerFull = 20;
const highProfile = 100;
/** The letters `und`, five bits each. */
const noLanguage = 0x55c4;

const ascii = (text: string) => Buffer.from(text, "latin1");

function numbers(size: 2 | 4, values: readonly number[]): Buffer {
  const bytes = Buffer.alloc(values.length * size);
  for (const [index, value] of values.entries()) bytes.writeUIntBE(value, index * size, size);
  return bytes;
}
const shorts = (...values: number[]) => numbers(2, values);
const words = (...values: number[]) => numbers(4, values);

function box(type: string, ...parts: Uint8Array[]): Buffer {
  const size = parts.reduce((sum, { length }) => sum + length, 8);
  return Buffer.concat([words(size), ascii(type), ...parts]);
}

const table = (type: string, count: number, rows: readonly number[], ...before: number[]) =>
  box(type, words(0, ...before, count), numbers(4, rows));

/** No turn and no scaling, as fixed-point numbers. */
const upright = words(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** The units of an H.264 stream that marks the start of each one. */
export function unitsOf(stream: Uint8Array): Buffer[] {
  const bytes = Buffer.from(stream.buffer, stream.byteOffset, stream.length);
  const units: Buffer[] = [];
  for (let at = bytes.indexOf(startCode); at >= 0;) {
    const start = at + startCode.length;
    at = bytes.indexOf(startCode, start);
    let end = at < 0 ? bytes.length : at;
    while (end > start && bytes[end - 1] === 0) end--;
    if (end > start) units.push(bytes.subarray(start, end));
  }
  return units;
}

const typeOf = (unit: Uint8Array) => unit[0]! & 0x1f;

function decoderSettings(units: readonly Buffer[]): Buffer | undefined {
  const settings = units.find((unit) => typeOf(unit) === unitTypes.settings);
  const picture = units.find((unit) => typeOf(unit) === unitTypes.pictureSettings);
  if (!settings || settings.length < 4 || !picture) return undefined;
  const profile = settings.subarray(1, 4);
  return box(
    "avcC",
    Buffer.from([1, ...profile, 0xff, 0xe1]),
    shorts(settings.length),
    settings,
    Buffer.from([1]),
    shorts(picture.length),
    picture,
    ...(profile[0] === highProfile ? [Buffer.from([0xfd, 0xf8, 0xf8, 0])] : []),
  );
}

/** Where the bytes of the file go. */
export interface Mp4File {
  append(bytes: Uint8Array): void;
  writeAt(offset: number, bytes: Uint8Array): void;
}

interface Picture {
  /** In milliseconds from the start. */
  at: number;
  size: number;
  offset: number;
  isFull: boolean;
}

/**
 * Writes the H.264 of a screen as an MP4 file whose index comes at its end. Each full picture keeps
 * the decoder's settings that come with it: when the screen turns they change, and players take
 * them from there but not from a second description in the index.
 */
export class Mp4Writer {
  readonly #file: Mp4File;
  readonly #pictures: Picture[] = [];
  #settings: Buffer | undefined;
  #first: ScreenSize | undefined;
  #length = 0;
  #dataStart = 0;
  #fullCount = 0;

  constructor(file: Mp4File) {
    this.#file = file;
  }

  /** The size of the first picture. */
  get size(): ScreenSize | undefined {
    return this.#first;
  }

  /** The most bytes that the file has when it ends after `more` bytes of another picture. */
  lengthWith(more: number): number {
    const tables = (this.#pictures.length + 1) * bytesPerPicture;
    const fulls = (this.#fullCount + 1) * bytesPerFull;
    return this.#length + Math.ceil(more * 1.25) + tables + fulls + indexBytes;
  }

  /**
   * Adds a picture that is shown from `at` on, in milliseconds after the first one. Tells whether
   * it took it: before a full one it takes none. `size` counts for the first one only.
   */
  add(
    { bytes, isFull }: Pick<DevicePicture, "bytes" | "isFull">,
    at: number,
    size: ScreenSize,
  ): boolean {
    const units = unitsOf(bytes);
    if (!this.#settings) {
      this.#settings = isFull ? decoderSettings(units) : undefined;
      if (!this.#settings) return false;
      this.#begin(size);
    }
    if (!units.length) return false;
    const sample = Buffer.concat(units.flatMap((unit) => [words(unit.length), unit]));
    const before = this.#pictures.at(-1);
    this.#pictures.push({
      at: before ? Math.max(before.at + 1, Math.round(at)) : 0,
      size: sample.length,
      offset: this.#length,
      isFull,
    });
    if (isFull) this.#fullCount++;
    this.#append(sample);
    return true;
  }

  /** Ends the file, whose last picture stands until `duration`. Returns its size in bytes. */
  end(duration: number): number {
    const last = this.#pictures.at(-1);
    if (!last || !this.#first || !this.#settings) throw new Error("The video has no picture");
    this.#file.writeAt(this.#dataStart, words(this.#length - this.#dataStart));
    this.#append(this.#index(Math.max(duration, last.at + 1), this.#first, this.#settings));
    return this.#length;
  }

  #begin(size: ScreenSize): void {
    this.#first = size;
    this.#append(box("ftyp", ascii("isom"), words(0x200), ascii("isomiso2avc1mp41")));
    this.#dataStart = this.#length;
    this.#append(box("mdat"));
  }

  #append(bytes: Uint8Array): void {
    this.#file.append(bytes);
    this.#length += bytes.length;
  }

  #index(duration: number, { width, height }: ScreenSize, settings: Buffer): Buffer {
    const description = box(
      "avc1",
      shorts(0, 0, 0, 1),
      Buffer.alloc(16),
      shorts(width, height),
      words(0x480000, 0x480000, 0),
      shorts(1),
      Buffer.alloc(32),
      shorts(24, 0xffff),
      settings,
    );
    const media = box(
      "minf",
      box("vmhd", words(1, 0, 0)),
      box("dinf", box("dref", words(0, 1), box("url ", words(1)))),
      box("stbl", box("stsd", words(0, 1), description), ...this.#tables(duration)),
    );
    return box(
      "moov",
      box(
        "mvhd",
        words(0, 0, 0, 1_000, duration, 0x10000),
        shorts(0x100, 0),
        words(0, 0),
        upright,
        Buffer.alloc(24),
        words(2),
      ),
      box(
        "trak",
        box(
          "tkhd",
          words(3, 0, 0, 1, 0, duration, 0, 0),
          shorts(0, 0, 0, 0),
          upright,
          words(width * 0x10000, height * 0x10000),
        ),
        box(
          "mdia",
          box("mdhd", words(0, 0, 0, 1_000, duration), shorts(noLanguage, 0)),
          box("hdlr", words(0, 0), ascii("vide"), Buffer.alloc(12), ascii("Screen\0")),
          media,
        ),
      ),
    );
  }

  /** Each full picture begins a piece of the file. */
  #tables(duration: number): Buffer[] {
    const pictures = this.#pictures;
    const times: number[] = [];
    const fulls: number[] = [];
    const starts: number[] = [];
    for (const [index, { at, isFull }] of pictures.entries()) {
      const shown = (pictures[index + 1]?.at ?? duration) - at;
      if (times.at(-1) === shown) times[times.length - 2]!++;
      else times.push(1, shown);
      if (isFull) fulls.push(index + 1);
    }
    const pieces: number[] = [];
    for (const [index, first] of fulls.entries()) {
      starts.push(pictures[first - 1]!.offset);
      pieces.push(index + 1, (fulls[index + 1] ?? pictures.length + 1) - first, 1);
    }
    return [
      table("stts", times.length / 2, times),
      table("stss", fulls.length, fulls),
      table("stsc", fulls.length, pieces),
      table(
        "stsz",
        pictures.length,
        pictures.map(({ size }) => size),
        0,
      ),
      table("stco", starts.length, starts),
    ];
  }
}
