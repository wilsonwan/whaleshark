import { spawn } from "node:child_process";
import type { DevicePicture } from "@whaleshark/protocol";
import type { ScreenSize } from "./scrcpy-stream.ts";

const pictureMs = 5_000;
const startCode = Buffer.from([0, 0, 0, 1]);

/** Fedora's own ffmpeg has only the second. */
export const videoEncoders = ["libx264", "libopenh264"] as const;
export type VideoEncoder = (typeof videoEncoders)[number];

const settings = {
  high: { pictures: 30, sharpness: 20, bitsPerSecond: 8_000_000 },
  low: { pictures: 10, sharpness: 28, bitsPerSecond: 1_000_000 },
};
export type DesktopVideoQuality = keyof typeof settings;

export const videoPictureMs = (quality: DesktopVideoQuality) => 1000 / settings[quality].pictures;

/** The lines that a video can have, counted on the shorter side of the desktop. */
export const maxLines = 1080;
const steps = [540, 720, maxLines];
const maxLength = 1920;
const even = (pixels: number) => pixels + (pixels % 2);

/** The fewest lines that need no enlarging where the desktop is shown at this size. */
export function linesFor(shown: ScreenSize): number {
  const lines = Math.min(shown.width, shown.height);
  return steps.find((step) => step >= lines) ?? maxLines;
}

/**
 * The size of the video of a desktop, which is never larger than the desktop and never above 1080p,
 * upright or not. H.264 has colours for two pixels at a time, so both sides are even.
 */
export function videoSize({ width, height }: ScreenSize, lines = maxLines): ScreenSize {
  const scale = Math.min(1, maxLength / Math.max(width, height), lines / Math.min(width, height));
  return {
    width: even(Math.max(1, Math.round(width * scale))),
    height: even(Math.max(1, Math.round(height * scale))),
  };
}

export function encoderArguments(
  encoder: VideoEncoder,
  quality: DesktopVideoQuality,
  { width, height }: ScreenSize,
  video: ScreenSize,
): string[] {
  const { pictures, sharpness, bitsPerSecond } = settings[quality];
  const own =
    encoder === "libx264"
      ? `-preset veryfast -tune zerolatency -crf ${sharpness}`
      : `-b:v ${bitsPerSecond * 0.75}`;
  const isSmaller = video.width < width || video.height < height;
  const size = `${video.width}:${video.height}`;
  const fit = isSmaller ? `scale=${size}:` : `pad=${size},scale=`;
  return [
    "-hide_banner -loglevel quiet -probesize 32",
    `-f rawvideo -pixel_format rgb0 -video_size ${width}x${height} -framerate ${pictures}`,
    `-i pipe:0 -vf ${fit}out_color_matrix=bt709:out_range=tv,format=yuv420p`,
    "-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv",
    `-threads 4 -c:v ${encoder} ${own} -maxrate ${bitsPerSecond} -bufsize ${bitsPerSecond / 2}`,
    // A new full picture comes only from a new encoder, when somebody needs one.
    "-g 1000000 -bf 0 -flush_packets 1 -f flv -flvflags no_duration_filesize pipe:1",
  ].flatMap((words) => words.split(" "));
}

/**
 * Reads the H.264 in an FLV stream, which tells the size of each picture in front of it. The
 * decoder's settings go in front of each full picture. Throws when the bytes are no such stream.
 */
export class FlvPictures {
  readonly #picture: (picture: Pick<DevicePicture, "isFull" | "bytes">) => void;
  #waiting: Buffer[] = [];
  #size = 0;
  #begun = false;
  #settings: Buffer = Buffer.alloc(0);

  constructor(picture: (picture: Pick<DevicePicture, "isFull" | "bytes">) => void) {
    this.#picture = picture;
  }

  push(bytes: Buffer): void {
    this.#waiting.push(bytes);
    this.#size += bytes.length;
    while (this.#next());
  }

  #next(): boolean {
    if (!this.#begun) {
      const head = this.#take(13);
      if (!head) return false;
      if (head.toString("latin1", 0, 3) !== "FLV") throw new Error("The encoder sent no FLV");
      this.#begun = true;
    }
    const head = this.#peek(11);
    if (!head) return false;
    const size = head.readUIntBE(1, 3);
    const tag = this.#take(11 + size + 4)?.subarray(11, 11 + size);
    if (!tag) return false;
    if (head[0] !== 9 || size < 5) return true;
    if ((tag[0]! & 15) !== 7) throw new Error("The encoder sent no H.264");
    const isFull = tag[0]! >> 4 === 1;
    if (tag[1] === 0) this.#settings = readSettings(tag.subarray(5));
    if (tag[1] === 1) {
      const units = readUnits(tag.subarray(5));
      this.#picture({ isFull, bytes: Buffer.concat(isFull ? [this.#settings, ...units] : units) });
    }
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

/** The parameter sets of an `avcC` box, each behind a start code. */
function readSettings(box: Buffer): Buffer {
  const parts: Buffer[] = [];
  let at = 5;
  for (const mask of [31, 255]) {
    const count = box.readUInt8(at++) & mask;
    for (let i = 0; i < count; i++) {
      const size = box.readUInt16BE(at);
      parts.push(startCode, box.subarray(at + 2, at + 2 + size));
      at += 2 + size;
    }
  }
  return Buffer.concat(parts);
}

/** ffmpeg writes the size of each unit in four bytes. */
function readUnits(bytes: Buffer): Buffer[] {
  const units: Buffer[] = [];
  for (let at = 0; at < bytes.length;) {
    const size = bytes.readUInt32BE(at);
    if (at + 4 + size > bytes.length) throw new Error("The encoder sent half a picture");
    units.push(startCode, bytes.subarray(at + 4, at + 4 + size));
    at += 4 + size;
  }
  return units;
}

export interface DesktopVideoOptions {
  /** The file of ffmpeg. */
  program: string;
  encoder: VideoEncoder;
  quality: DesktopVideoQuality;
  /** The size of the photos. */
  size: ScreenSize;
  /** The size of the pictures. */
  videoSize: ScreenSize;
  picture: (picture: Pick<DevicePicture, "isFull" | "bytes">) => void;
  /** `hadPictures`: this encoder works on this computer. */
  failed: (hadPictures: boolean) => void;
}

/** One run of ffmpeg, which gives one picture of H.264 for each photo and starts with a full one. */
export class DesktopVideo {
  readonly #child;
  readonly #failed: DesktopVideoOptions["failed"];
  #timer: NodeJS.Timeout | undefined;
  #hadPictures = false;
  #stopped = false;
  /** The pixels of the last photo are still in use. */
  isBusy = false;

  constructor(options: DesktopVideoOptions) {
    const { program, encoder, quality, size, picture, failed } = options;
    this.#failed = failed;
    this.#child = spawn(program, encoderArguments(encoder, quality, size, options.videoSize), {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const pictures = new FlvPictures((next) => {
      clearTimeout(this.#timer);
      this.isBusy = false;
      this.#hadPictures = true;
      picture(next);
    });
    this.#child.once("error", () => this.#fail());
    this.#child.once("exit", () => this.#fail());
    this.#child.stdin.on("error", () => this.#fail());
    this.#child.stdout.on("data", (bytes: Buffer) => {
      if (this.#stopped) return;
      try {
        pictures.push(bytes);
      } catch {
        this.#fail();
      }
    });
  }

  encode(pixels: Uint8Array): void {
    if (this.#stopped) return;
    this.isBusy = true;
    this.#timer = setTimeout(() => this.#fail(), pictureMs);
    this.#child.stdin.write(pixels);
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#child.kill("SIGKILL");
  }

  #fail(): void {
    if (this.#stopped) return;
    this.stop();
    this.#failed(this.#hadPictures);
  }
}
