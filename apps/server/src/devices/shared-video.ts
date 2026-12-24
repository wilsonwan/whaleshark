import type { DevicePicture } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import type { PictureLine } from "./picture-line.ts";
import type { Video, VideoSink } from "./platform.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

const renewEveryMs = 250;
const againMs = 500;
const withinMs = 60_000;
const maxEnds = 4;

export interface SharedVideoOptions {
  start(sink: VideoSink): Video;
  clock: SessionClock;
  /** The video ended too often in a short time, and is not started again. */
  failed(problem: string): void;
}

/** One video of a device for all who watch it. It runs while there is anybody. */
export class SharedVideo {
  readonly #options: SharedVideoOptions;
  readonly #lines = new Set<PictureLine>();
  #video: Video | undefined;
  #size: ScreenSize | undefined;
  #ends: number[] = [];
  #startTimer: unknown;
  #renewTimer: unknown;
  #renewedAt = -Infinity;

  constructor(options: SharedVideoOptions) {
    this.#options = options;
  }

  get isWatched(): boolean {
    return this.#lines.size > 0;
  }

  add(line: PictureLine): void {
    this.#lines.add(line);
    if (this.#size) line.size(this.#size);
    if (this.#lines.size === 1) this.#start();
    else line.restart();
  }

  delete(line: PictureLine): void {
    if (this.#lines.delete(line) && this.#lines.size === 0) this.stop();
  }

  /** Everybody gets the new full picture, so requests that come together become one. */
  renew(): void {
    if (this.#renewTimer !== undefined) return;
    const { clock } = this.#options;
    const wait = Math.max(0, this.#renewedAt + renewEveryMs - clock.now());
    this.#renewTimer = clock.setTimeout(() => {
      this.#renewTimer = undefined;
      this.#renewedAt = clock.now();
      this.#video?.renew();
    }, wait);
  }

  stop(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#startTimer);
    clock.clearTimeout(this.#renewTimer);
    this.#renewTimer = undefined;
    this.#video?.stop();
    this.#video = undefined;
    this.#size = undefined;
  }

  #start(): void {
    const { clock } = this.#options;
    this.#video = this.#options.start({
      size: (size) => {
        this.#size = size;
        for (const line of this.#lines) line.size(size);
      },
      picture: (picture: DevicePicture) => {
        for (const line of this.#lines) line.picture(picture);
      },
      ended: (problem) => {
        this.#video = undefined;
        const now = clock.now();
        this.#ends = [...this.#ends.filter((at) => now - at < withinMs), now];
        if (this.#ends.length >= maxEnds) this.#options.failed(problem);
        else this.#startTimer = clock.setTimeout(() => this.#start(), againMs);
      },
    });
  }
}
