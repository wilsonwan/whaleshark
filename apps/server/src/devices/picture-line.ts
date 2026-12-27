import { isDeepStrictEqual } from "node:util";
import {
  encodeDevicePause,
  encodeDevicePicture,
  encodeDeviceSize,
  type DevicePicture,
  type DevicePictureSize,
} from "@whaleshark/protocol";

/** The most a picture may wait, on top of the line's own round trip, before it is late. */
export const maxWaitMs = 150;
/** Messages of the conversation go between two pieces, so a piece takes 65 ms on 1 Mbit/s. */
export const pieceBytes = 8 * 1024;
const startWindow = 16 * 1024;
const maxWindow = 1024 * 1024;
/** How long the shortest round trip counts, as a line changes with the network. */
const roundTripMs = 30_000;
const renewAgainMs = 2_000;
const slowWithinMs = 10_000;
const slowTimes = 3;
const slowFullMs = 1_000;

export interface PictureLineOptions {
  /** Writes one data frame of the transfer. */
  write(data: Uint8Array): void;
  /** Asks the device for a new full picture, in `waitMs` at the soonest. */
  renew(waitMs: number): void;
  /** The line fell behind again and again, or takes long for one picture, so that smaller pictures would serve it better. */
  slow?(): void;
  /** Milliseconds that never go back. */
  now?: () => number;
}

interface Waiting {
  type: "pause" | "size" | "full" | "change";
  pieces: Uint8Array[];
  since: number;
  startedAt?: number;
}

/**
 * Sends pictures to one client no faster than it confirms them, so that they never pile up in front
 * of the messages on the same connection: the buffers of SSH hold more than the unsent count of a
 * socket tells. The window of unconfirmed bytes grows while a full one arrives without waiting, and
 * shrinks when it waits longer than `maxWaitMs`.
 *
 * Each picture needs the one before it. A client that is behind therefore gets none of the waiting
 * pictures, and goes on with a new full one. A picture that has begun is always finished. On a line
 * that takes long for a full picture, as much time passes before the next one is asked for, which
 * leaves room for the messages.
 */
export class PictureLine {
  readonly #options: PictureLineOptions;
  readonly #now: () => number;
  #queue: Waiting[] = [];
  #sent: { end: number; at: number; filledWindow: boolean }[] = [];
  #arrived = 0;
  #total = 0;
  #confirmed = 0;
  #pauseEnd = 0;
  #window = startWindow;
  #shortest = Infinity;
  #shortestBefore = Infinity;
  #shortestSince = 0;
  #shrunkAt = -Infinity;
  #needsFull = true;
  #renewedAt = -Infinity;
  #size: DevicePictureSize | undefined;
  #late: number[] = [];
  #full: { end: number; startedAt: number } | undefined;
  #fullMs = 0;
  #restUntil = -Infinity;

  constructor(options: PictureLineOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => performance.now());
  }

  get unconfirmed(): number {
    return this.#total - this.#confirmed;
  }

  get isIdle(): boolean {
    return this.#queue.length === 0 && this.unconfirmed === 0;
  }

  /** Whether the next picture goes out at once. */
  get hasRoom(): boolean {
    return this.#queue.length === 0 && this.unconfirmed < this.#window;
  }

  get isPaused(): boolean {
    return this.#confirmed < this.#pauseEnd || this.#queue.some(({ type }) => type === "pause");
  }

  pause(): void {
    if (!this.#size) return;
    this.#size = undefined;
    this.#dropPictures();
    this.#needsFull = true;
    this.#queue.push(this.#waiting("pause", [encodeDevicePause()]));
    this.#pump();
  }

  size(size: DevicePictureSize): void {
    if (isDeepStrictEqual(size, this.#size)) return;
    this.#size = size;
    this.#queue = this.#queue.filter(
      ({ type, startedAt }) => type === "pause" || startedAt !== undefined,
    );
    this.#needsFull = true;
    this.#queue.push(
      this.#waiting("size", [encodeDeviceSize(size.width, size.height, size.screen)]),
    );
    this.#pump();
  }

  picture(picture: DevicePicture): void {
    this.#dropLate();
    if (picture.isFull) {
      this.#dropPictures();
      this.#needsFull = false;
      this.#renewedAt = -Infinity;
    } else if (this.#needsFull) return this.#renew();
    const type = picture.isFull ? "full" : "change";
    this.#queue.push(this.#waiting(type, encodeDevicePicture(picture, pieceBytes)));
    this.#pump();
  }

  /** The client lost its place, as when its decoder failed. */
  restart(): void {
    this.#dropPictures();
    this.#needsFull = true;
    this.#renew();
  }

  /** `received` is the count of all bytes the client got, modulo 2^32. */
  confirm(received: number): void {
    const bytes = (received - this.#confirmed) >>> 0;
    if (bytes === 0 || bytes > this.unconfirmed) return;
    this.#confirmed += bytes;
    this.#arrived += bytes;
    let sent: { at: number; filledWindow: boolean } | undefined;
    while (this.#sent.length && this.#sent[0]!.end <= this.#confirmed) sent = this.#sent.shift();
    if (sent) this.#adapt(this.#now() - sent.at, sent.filledWindow);
    if (this.#full && this.#full.end <= this.#confirmed) {
      this.#fullMs = this.#now() - this.#full.startedAt;
      this.#full = undefined;
      if (this.#fullMs > slowFullMs) this.#options.slow?.();
    }
    this.#dropLate();
    this.#pump();
    if (this.#needsFull) this.#renew();
  }

  #adapt(roundTrip: number, filledWindow: boolean): void {
    const now = this.#now();
    if (now - this.#shortestSince > roundTripMs) {
      this.#shortestBefore = this.#shortest;
      this.#shortest = Infinity;
      this.#shortestSince = now;
    }
    this.#shortest = Math.min(this.#shortest, roundTrip);
    const waited = roundTrip - Math.min(this.#shortest, this.#shortestBefore);
    if (waited < maxWaitMs / 2) {
      if (!filledWindow) return;
      const more = Math.min(this.#window, this.#arrived) * (1 - waited / maxWaitMs);
      this.#window = Math.min(maxWindow, this.#window + more);
      this.#arrived = 0;
    } else if (waited > maxWaitMs && now - this.#shrunkAt > roundTrip) {
      this.#window = Math.max(pieceBytes, this.#window * Math.max(0.3, maxWaitMs / waited));
      this.#shrunkAt = now;
    }
  }

  #waiting(type: Waiting["type"], pieces: Uint8Array[]): Waiting {
    return { type, pieces, since: this.#now() };
  }

  #dropPictures(): void {
    this.#queue = this.#queue.filter(
      ({ type, startedAt }) => type === "pause" || type === "size" || startedAt !== undefined,
    );
  }

  #dropLate(): void {
    const now = this.#now();
    const oldest = this.#queue.find(
      ({ type, startedAt }) => type === "change" && startedAt === undefined,
    );
    if (!oldest || now - oldest.since <= maxWaitMs) return;
    this.#queue = this.#queue.filter(
      ({ type, startedAt }) => type !== "change" || startedAt !== undefined,
    );
    this.#needsFull = true;
    this.#restUntil = now + this.#fullMs;
    this.#late = [...this.#late.filter((at) => now - at < slowWithinMs), now];
    if (this.#late.length < slowTimes) return;
    this.#late = [];
    this.#options.slow?.();
  }

  #renew(): void {
    const now = this.#now();
    if (this.#queue.length || now - this.#renewedAt < renewAgainMs) return;
    const wait = Math.max(0, this.#restUntil - now);
    this.#renewedAt = now + wait;
    this.#options.renew(wait);
  }

  /** What waited behind a full picture was not late, so its time begins now. */
  #finishFull(startedAt: number): void {
    this.#full = { end: this.#total, startedAt };
    for (const waiting of this.#queue) waiting.since = this.#now();
  }

  #pump(): void {
    for (let next = this.#queue[0]; next; next = this.#queue[0]) {
      const startedAt = next.startedAt ?? this.#now();
      while (next.pieces.length) {
        if (this.unconfirmed >= this.#window) return;
        next.startedAt = startedAt;
        const piece = next.pieces.shift()!;
        this.#total += piece.length;
        if (next.type === "pause") this.#pauseEnd = this.#total;
        const filledWindow = this.unconfirmed >= this.#window;
        this.#sent.push({ end: this.#total, at: this.#now(), filledWindow });
        this.#options.write(piece);
      }
      this.#queue.shift();
      if (next.type === "full") this.#finishFull(startedAt);
    }
  }
}
