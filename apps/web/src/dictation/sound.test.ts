import { expect, test, vi } from "vite-plus/test";
import type { Sound } from "../ui/SoundBars";
import { hush, voice } from "../test/sound";
import { createSoundFeed, soundLevel } from "./sound";

const decibels = (db: number) => 10 ** (db / 20);

test("a quiet room is low and a normal voice fills most of the height", () => {
  expect(soundLevel(0)).toBe(0);
  expect(soundLevel(decibels(-60))).toBe(0);
  expect(soundLevel(decibels(-48))).toBeLessThan(0.2);
  expect(soundLevel(decibels(-28))).toBeGreaterThan(0.7);
  expect(soundLevel(1)).toBe(1);
});

test("a feed tells each tenth of a second in order, and pure silence from a quiet room", () => {
  const feed = createSoundFeed();
  const heard: Sound[] = [];
  const stop = feed.subscribe((sound) => heard.push(sound));
  const mixed = new Int16Array(3200);
  mixed.set(voice(100), 1600);
  feed.hear(mixed);
  feed.hear(hush(200));
  feed.hear(new Int16Array(3200));
  expect(heard[0]!.levels[0]).toBe(0);
  expect(heard[0]!.levels[1]).toBeGreaterThan(0.7);
  expect(heard.map(({ silent }) => silent)).toEqual([false, false, true]);
  stop();
  feed.hear(mixed);
  expect(heard).toHaveLength(3);
});

test("sound nobody listens to is not measured", () => {
  const pcm = voice(100);
  const read = vi.spyOn(pcm, "subarray");
  createSoundFeed().hear(pcm);
  expect(read).not.toHaveBeenCalled();
});
