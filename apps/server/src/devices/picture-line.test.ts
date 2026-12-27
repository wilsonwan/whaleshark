import { DevicePictures, type DevicePicture } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { maxWaitMs, PictureLine } from "./picture-line.ts";

const picture = (time: number, size: number, isFull = false): DevicePicture => ({
  isFull,
  isImage: false,
  time,
  bytes: new Uint8Array(size).fill(1),
});

/** A line that carries so many bytes in a millisecond, and a client that confirms each frame. */
function onLine(bytesPerMs: number, travelMs = 0) {
  let now = 0;
  let free = 0;
  let total = 0;
  let received = 0;
  let renewed = 0;
  let renewAt = Infinity;
  let slowed = 0;
  const waits: number[] = [];
  const seen: (DevicePicture | { width: number; height: number })[] = [];
  const pictures = new DevicePictures();
  const underway: { at: number; data: Uint8Array }[] = [];
  const confirms: { at: number; received: number }[] = [];
  const line = new PictureLine({
    now: () => now,
    renew: (waitMs) => {
      renewed++;
      renewAt = now + waitMs;
    },
    slow: () => slowed++,
    write: (data) => {
      total += data.length;
      free = Math.max(free, now) + data.length / bytesPerMs;
      waits.push(free - now);
      underway.push({ at: free + travelMs, data });
    },
  });
  const step = () => {
    now++;
    while (underway[0] && underway[0].at <= now) {
      const { data } = underway.shift()!;
      received += data.length;
      const whole = pictures.receive(data);
      if (whole) seen.push(whole);
      confirms.push({ at: now + travelMs, received });
    }
    while (confirms[0] && confirms[0].at <= now) line.confirm(confirms.shift()!.received);
  };
  return {
    line,
    seen,
    waits,
    run: (ms: number) => {
      for (let passed = 0; passed < ms; passed++) step();
    },
    times: () => seen.flatMap((each) => ("time" in each ? [each.time] : [])),
    /** Whether the device sends the full picture that was asked for. */
    takeRenewed() {
      const isDue = renewAt <= now;
      if (isDue) renewAt = Infinity;
      return isDue;
    },
    get total() {
      return total;
    },
    get renewed() {
      return renewed;
    },
    get slowed() {
      return slowed;
    },
  };
}

describe("the pictures to one client", () => {
  test("keep input paused while the pause waits behind a picture and until it is confirmed", () => {
    const at = onLine(1000);
    const size = { width: 576, height: 1280 };
    at.line.size(size);
    at.line.picture(picture(1, 40_000, true));
    at.line.pause();
    at.line.size(size);
    expect(at.line.isPaused).toBe(true);
    at.run(100);
    expect(at.line.isPaused).toBe(false);
    expect(at.seen).toEqual([size, picture(1, 40_000, true), size]);
  });

  test("arrive whole and in order on a line that is fast enough", () => {
    const at = onLine(1000);
    at.line.size({ width: 576, height: 1280 });
    at.line.picture(picture(0, 40_000, true));
    for (let i = 1; i <= 60; i++) {
      at.run(16);
      at.line.picture(picture(i, 8_000));
    }
    at.run(100);
    expect(at.seen[0]).toEqual({ width: 576, height: 1280 });
    expect(at.times()).toEqual(Array.from({ length: 61 }, (_, i) => i));
    expect(at.line.isIdle).toBe(true);
    expect([at.renewed, at.slowed]).toEqual([0, 0]);
  });

  test("never pile up on a slow line, and go on with a new full one", () => {
    const at = onLine(125);
    let isFull = true;
    for (let i = 0; i < 1000; i++) {
      at.line.picture(picture(i, isFull ? 36_000 : 8_000, isFull));
      at.run(16);
      isFull = at.takeRenewed();
    }
    expect(at.renewed).toBeGreaterThan(3);
    expect(at.slowed).toBeGreaterThan(0);
    expect(at.times().length).toBeGreaterThan(50);
    expect(Math.max(...at.waits.slice(100))).toBeLessThan(maxWaitMs * 2);
    const seen = at.seen.filter((each) => "time" in each);
    for (const [i, each] of seen.entries())
      if (i > 0 && !each.isFull) expect(each.time).toBe(seen[i - 1]!.time + 1);
  });

  test("leave room for messages on a line that takes long for each full one", () => {
    const at = onLine(125);
    let isFull = true;
    for (let i = 0; i < 600; i++) {
      at.line.picture(picture(i, isFull ? 60_000 : 8_000, isFull));
      at.run(33);
      isFull = at.takeRenewed();
    }
    const fullPictures = at.seen.filter((each) => "time" in each && each.isFull).length;
    expect(fullPictures).toBeGreaterThan(10);
    expect(at.total).toBeLessThan(600 * 33 * 125 * 0.75);
  });

  test("follow a full one that took long, when the line is fast enough for the changes", () => {
    const at = onLine(250);
    at.line.picture(picture(0, 60_000, true));
    for (let i = 1; i <= 90; i++) {
      at.run(33);
      at.line.picture(picture(i, 2_000));
    }
    at.run(500);
    expect(at.renewed).toBe(0);
    expect(at.times()).toHaveLength(91);
  });

  test("tell of a line that takes too long for one full picture", () => {
    const at = onLine(62);
    at.line.picture(picture(0, 50_000, true));
    at.run(700);
    expect(at.slowed).toBe(0);
    at.run(300);
    at.line.picture(picture(1, 80_000, true));
    at.run(1_500);
    expect(at.slowed).toBe(1);
  });

  test("use a long line in full", () => {
    const at = onLine(2500, 100);
    at.line.picture(picture(0, 40_000, true));
    for (let i = 1; i <= 600; i++) {
      at.run(16);
      at.line.picture(picture(i, 8_000));
      if (at.renewed) at.line.picture(picture(i, 40_000, true));
    }
    at.run(1000);
    expect(at.times().length).toBeGreaterThan(500);
  });

  test("stop for a client that confirms nothing, or something that was never sent", () => {
    let sent = 0;
    const line = new PictureLine({ write: (data) => (sent += data.length), renew: () => {} });
    for (let i = 0; i < 100; i++) line.picture(picture(i, 8_000, true));
    expect(sent).toBeLessThan(40_000);
    const before = sent;
    line.confirm(before + 1);
    line.confirm(0);
    expect(sent).toBe(before);
  });

  test("wait for a full one after the client lost its place, and after a new size", () => {
    const at = onLine(1000);
    at.line.picture(picture(1, 100, true));
    at.line.restart();
    expect(at.renewed).toBe(1);
    at.line.picture(picture(2, 100));
    at.line.picture(picture(3, 100, true));
    at.line.size({ width: 1280, height: 576 });
    at.line.picture(picture(4, 100));
    at.line.picture(picture(5, 100, true));
    at.run(100);
    expect(at.times()).toEqual([1, 3, 5]);
  });
});
