import { encodeDevicePicture, encodeDeviceSize, type DevicePicture } from "@whaleshark/protocol";
import type { ScreenSize } from "./scrcpy-stream.ts";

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

export interface PictureLineOptions {
  /** Writes one data frame of the transfer. */
  write(data: Uint8Array): void;
  /** Asks the device for a new full picture. */
  renew(): void;
  /** The line fell behind again and again, so that smaller pictures would serve it better. */
  slow?(): void;
  /** Milliseconds that never go back. */
  now?: () => number;
}

interface Waiting {
  type: "size" | "full" | "change";
  pieces: Uint8Array[];
  since: number;
  hasStarted: boolean;
}

/**
 * Sends pictures to one client no faster than it confirms them, so that they never pile up in front
 * of the messages on the same connection: the buffers of SSH hold more than the unsent count of a
 * socket tells. The window of unconfirmed bytes grows while they arrive without waiting and shrinks
 * when they wait longer than `maxWaitMs`.
 *
 * Each picture needs the one before it. A client that is behind therefore gets none of the waiting
 * pictures, and goes on with a new full one. A picture that has begun is always finished.
 */
export class PictureLine {
  readonly #options: PictureLineOptions;
  readonly #now: () => number;
  #queue: Waiting[] = [];
  #sent: { end: number; at: number }[] = [];
  #total = 0;
  #confirmed = 0;
  #window = startWindow;
  #shortest = Infinity;
  #shortestBefore = Infinity;
  #shortestSince = 0;
  #shrunkAt = -Infinity;
  #needsFull = true;
  #renewedAt = -Infinity;
  #size: ScreenSize | undefined;
  #late: number[] = [];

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

  size(size: ScreenSize): void {
    if (size.width === this.#size?.width && size.height === this.#size.height) return;
    this.#size = size;
    this.#queue = this.#queue.filter(({ hasStarted }) => hasStarted);
    this.#needsFull = true;
    this.#queue.push(this.#waiting("size", [encodeDeviceSize(size.width, size.height)]));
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
    let sentAt: number | undefined;
    while (this.#sent.length && this.#sent[0]!.end <= this.#confirmed)
      sentAt = this.#sent.shift()!.at;
    if (sentAt !== undefined) this.#adapt(this.#now() - sentAt, bytes);
    this.#dropLate();
    this.#pump();
    if (this.#needsFull) this.#renew();
  }

  #adapt(roundTrip: number, bytes: number): void {
    const now = this.#now();
    if (now - this.#shortestSince > roundTripMs) {
      this.#shortestBefore = this.#shortest;
      this.#shortest = Infinity;
      this.#shortestSince = now;
    }
    this.#shortest = Math.min(this.#shortest, roundTrip);
    const waited = roundTrip - Math.min(this.#shortest, this.#shortestBefore);
    if (waited < maxWaitMs / 2) {
      this.#window = Math.min(maxWindow, this.#window + bytes * (1 - waited / maxWaitMs));
    } else if (waited > maxWaitMs && now - this.#shrunkAt > roundTrip) {
      this.#window = Math.max(pieceBytes, this.#window * Math.max(0.3, maxWaitMs / waited));
      this.#shrunkAt = now;
    }
  }

  #waiting(type: Waiting["type"], pieces: Uint8Array[]): Waiting {
    return { type, pieces, since: this.#now(), hasStarted: false };
  }

  #dropPictures(): void {
    this.#queue = this.#queue.filter(({ type, hasStarted }) => type === "size" || hasStarted);
  }

  #dropLate(): void {
    const now = this.#now();
    const oldest = this.#queue.find(({ type, hasStarted }) => type === "change" && !hasStarted);
    if (!oldest || now - oldest.since <= maxWaitMs) return;
    this.#queue = this.#queue.filter(({ type, hasStarted }) => type !== "change" || hasStarted);
    this.#needsFull = true;
    this.#late = [...this.#late.filter((at) => now - at < slowWithinMs), now];
    if (this.#late.length < slowTimes) return;
    this.#late = [];
    this.#options.slow?.();
  }

  #renew(): void {
    const now = this.#now();
    if (this.#queue.length || now - this.#renewedAt < renewAgainMs) return;
    this.#renewedAt = now;
    this.#options.renew();
  }

  #pump(): void {
    for (let next = this.#queue[0]; next; next = this.#queue[0]) {
      while (next.pieces.length) {
        if (this.unconfirmed >= this.#window) return;
        next.hasStarted = true;
        const piece = next.pieces.shift()!;
        this.#total += piece.length;
        this.#sent.push({ end: this.#total, at: this.#now() });
        this.#options.write(piece);
      }
      this.#queue.shift();
    }
  }
}
