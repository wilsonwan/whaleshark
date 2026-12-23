import { readAloudSampleRate } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { atReadingRate, atSpeed, readWave } from "./sound.ts";
import { testWave } from "./test-cloud-voice.ts";

function tone(hertz: number, seconds: number, rate = readAloudSampleRate) {
  return Int16Array.from({ length: Math.round(seconds * rate) }, (_, index) =>
    Math.round(10_000 * Math.sin((2 * Math.PI * hertz * index) / rate)),
  );
}

function pitch(pcm: Int16Array, rate = readAloudSampleRate) {
  let rises = 0;
  for (let index = 1; index < pcm.length; index++)
    if (pcm[index - 1]! < 0 && pcm[index]! >= 0) rises++;
  return rises / (pcm.length / rate);
}

test("a WAV file gives its samples and rate, also with a length that was not known", () => {
  const pcm = new Int16Array([1, -2, 32_767]);
  expect(readWave(testWave(pcm, 24_000))).toEqual({ pcm, rate: 24_000 });
  const streamed = testWave(pcm, 24_000);
  streamed.writeUInt32LE(0xffffffff, 40);
  expect(readWave(streamed)).toEqual({ pcm, rate: 24_000 });
  const extra = Buffer.from([...Buffer.from("LIST"), 3, 0, 0, 0, 1, 2, 3, 0]);
  const whole = testWave(pcm, 24_000);
  const withList = Buffer.concat([whole.subarray(0, 36), extra, whole.subarray(36)]);
  expect(readWave(withList)).toEqual({ pcm, rate: 24_000 });
});

test("of two channels the first is heard, and other formats are refused", () => {
  const both = testWave(new Int16Array([1, 9, 2, 9]), 48_000, 2);
  expect(readWave(both)).toEqual({ pcm: new Int16Array([1, 2]), rate: 48_000 });
  const floats = testWave(new Int16Array([1, 2]), 24_000);
  floats.writeUInt16LE(3, 20);
  expect(readWave(floats)).toBeUndefined();
  expect(readWave(Buffer.from("ID3 not a wave at all"))).toBeUndefined();
  expect(readWave(Buffer.alloc(0))).toBeUndefined();
});

test.each([16_000, 24_000, 44_100, 48_000])("sound at %i Hz keeps its length and pitch", (rate) => {
  const out = atReadingRate({ pcm: tone(300, 1, rate), rate });
  expect(Math.abs(out.length - readAloudSampleRate)).toBeLessThanOrEqual(1);
  expect(Math.abs(pitch(out) - 300)).toBeLessThan(3);
});

test.each([0.5, 0.75, 1.25, 1.5, 2])(
  "speech at %i× changes its length and not its pitch",
  (speed) => {
    const out = atSpeed(tone(200, 2), speed);
    expect(Math.abs(out.length - (2 * readAloudSampleRate) / speed)).toBeLessThanOrEqual(1);
    expect(Math.abs(pitch(out) - 200)).toBeLessThan(6);
    const quietest = Math.min(
      ...Array.from({ length: Math.floor(out.length / 240) }, (_, part) =>
        Math.max(...out.subarray(part * 240, part * 240 + 240).map(Math.abs)),
      ),
    );
    expect(quietest).toBeGreaterThan(6_000);
  },
);

test("a very short sound is left as it is", () => {
  const pcm = tone(200, 0.02);
  expect(atSpeed(pcm, 2)).toBe(pcm);
  expect(atSpeed(new Int16Array(0), 2)).toHaveLength(0);
});
