import { maxAudioChunkSamples } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { PcmQueue } from "./pcm-queue.ts";

const counting = (from: number, count: number) =>
  Int16Array.from({ length: count }, (_, i) => from + i);

describe("PcmQueue", () => {
  test("gives samples back in the order they were appended, across blocks", () => {
    const queue = new PcmQueue();
    const sizes = [1, 3000, maxAudioChunkSamples, 7, maxAudioChunkSamples - 1, 40_000];
    const all: number[] = [];
    for (const size of sizes) {
      const chunk = counting(all.length % 30_000, size);
      queue.append(chunk);
      all.push(...chunk);
    }
    expect(queue.length).toBe(all.length);
    const read: number[] = [];
    for (const count of [5, maxAudioChunkSamples + 3, 1, 20_000]) read.push(...queue.take(count));
    read.push(...queue.take(1_000_000));
    expect(read).toEqual(all);
    expect(queue.length).toBe(0);
    expect(queue.take(10)).toHaveLength(0);
  });

  test("keeps order across many small appends, and works again once it is empty", () => {
    const queue = new PcmQueue();
    for (let i = 0; i < 1000; i++) queue.append(counting(i, 3));
    expect(queue.length).toBe(3000);
    expect(queue.take(3000)).toEqual(
      Int16Array.from({ length: 3000 }, (_, i) => (i % 3) + Math.floor(i / 3)),
    );
    queue.append(counting(1, 2));
    expect(Array.from(queue.take(5))).toEqual([1, 2]);
  });

  test("clear holds nothing", () => {
    const queue = new PcmQueue();
    queue.append(counting(0, 50_000));
    queue.clear();
    expect(queue.length).toBe(0);
    expect(queue.take(10)).toHaveLength(0);
    queue.append(counting(4, 2));
    expect(Array.from(queue.take(2))).toEqual([4, 5]);
  });
});
