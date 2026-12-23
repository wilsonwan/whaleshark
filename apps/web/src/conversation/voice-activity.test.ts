import { describe, expect, test } from "vite-plus/test";
import { chunks, hush, joined, voice } from "../test/sound";
import { meterLevel } from "../dictation";
import { createVoiceActivity, rms, type VoiceEvent } from "./voice-activity";

const options = { pauseMs: 800, startMs: 160, strictStartMs: 400 };

function run(samples: Int16Array, strict = false) {
  const activity = createVoiceActivity(options);
  const events: { event: VoiceEvent; afterMs: number }[] = [];
  let fed = 0;
  for (const chunk of chunks(samples)) {
    fed += chunk.length;
    for (const event of activity.feed(chunk, strict)) events.push({ event, afterMs: fed / 16 });
  }
  return events;
}

describe("voice activity", () => {
  test("a quiet room is not speech", () => {
    expect(run(hush(5000))).toEqual([]);
  });

  test("speech starts after the voice begins and ends after the pause", () => {
    const events = run(joined(hush(1000), voice(1500), hush(1500)));
    expect(events.map(({ event }) => event.kind)).toEqual(["start", "end"]);
    const start = events[0]!;
    if (start.event.kind !== "start") throw new Error("expected a start");
    const began = start.afterMs - start.event.backMs;
    expect(began).toBeLessThanOrEqual(1000);
    expect(began).toBeGreaterThan(600);
    expect(events[1]!.afterMs).toBeGreaterThanOrEqual(2500 + 800);
    expect(events[1]!.afterMs).toBeLessThanOrEqual(2500 + 800 + 200);
  });

  test("a pause shorter than the setting keeps one stretch of speech", () => {
    const events = run(joined(hush(500), voice(800), hush(500), voice(800), hush(1200)));
    expect(events.map(({ event }) => event.kind)).toEqual(["start", "end"]);
  });

  test("a click shorter than the start is not speech", () => {
    expect(run(joined(hush(500), voice(60), hush(2000)))).toEqual([]);
  });

  test("strict mode needs a louder and longer voice", () => {
    const faint = joined(hush(500), voice(1500, 1000), hush(1500));
    expect(run(faint).map(({ event }) => event.kind)).toEqual(["start", "end"]);
    expect(run(faint, true)).toEqual([]);
    const short = joined(hush(500), voice(300), hush(1500));
    expect(run(short).map(({ event }) => event.kind)).toEqual(["start", "end"]);
    expect(run(short, true)).toEqual([]);
    expect(run(joined(hush(500), voice(1200), hush(1500)), true)).toHaveLength(2);
  });

  test("the noise floor follows a steady hum, so the hum is not speech", () => {
    const hum = hush(4000, 7, 700);
    expect(
      run(joined(hum, voice(1000, 9000), hush(1200, 7, 700))).map((e) => e.event.kind),
    ).toEqual(["start", "end"]);
  });

  test("levels", () => {
    expect(rms(new Int16Array(0))).toBe(0);
    expect(meterLevel(0)).toBe(0);
    expect(meterLevel(0.001)).toBe(0);
    expect(meterLevel(1)).toBe(1);
    expect(meterLevel(0.1)).toBeCloseTo(2 / 3);
  });
});
