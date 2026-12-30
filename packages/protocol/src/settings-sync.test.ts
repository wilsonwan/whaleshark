import { describe, expect, test } from "vite-plus/test";
import {
  forEveryDeviceExamples,
  newestSettingExamples,
  nextStampExamples,
  settingOfPartsExamples,
} from "./settings-sync-examples.ts";
import { settingOfParts } from "./server-settings.ts";
import {
  compareStamps,
  correctedStamp,
  isForEveryDevice,
  newestSetting,
  nextStamp,
  settingStampSchema,
  type KeptSetting,
} from "./settings-sync.ts";

test.each(newestSettingExamples)("$says", ({ now, mine, theirs, newest }) => {
  expect(newestSetting(mine, theirs, now)).toBe(newest);
});

test.each(nextStampExamples)("$says has its stamp", ({ now, before, next }) => {
  expect(nextStamp(before, now, "b")).toEqual(next);
  expect(settingStampSchema.parse(next)).toEqual(next);
});

test.each(forEveryDeviceExamples)("$name as $value", ({ name, value, everywhere }) => {
  expect(isForEveryDevice(name, value)).toBe(everywhere);
});

test.each(settingOfPartsExamples)(
  "$setting is made of its parts",
  ({ setting, parts, now, value }) => {
    expect(settingOfParts(setting, new Map(Object.entries(parts)), now as never)).toEqual(value);
  },
);

test("a correction wins over what it corrects and loses to every change after that", () => {
  const before = { at: 1000, count: 2, by: "aaaaaaaaaaaa-bbbbbbbb" };
  const corrected = correctedStamp(before, ["project:a"])!;
  expect(corrected).toEqual({ ...before, by: "aaaaaaaaaaaa-bbbbbbbb-961a2b34" });
  expect(settingStampSchema.parse(corrected)).toEqual(corrected);
  expect(compareStamps(corrected, before)).toBeGreaterThan(0);
  for (const now of [0, 1000, 1001])
    expect(compareStamps(nextStamp(before, now, "0"), corrected)).toBeGreaterThan(0);
  let last: ReturnType<typeof correctedStamp> = before;
  for (let step = 0; step < 4; step++) last = correctedStamp(last!, step);
  expect(last).toBeDefined();
  expect(correctedStamp(last!, 4)).toBeUndefined();
});

describe("devices whose clocks disagree by hours", () => {
  const clocks = [0, 13 * 3_600_000, -13 * 3_600_000];
  const start = 1_790_000_000_000;

  function changes() {
    const made: Required<KeptSetting>[] = [];
    let seen: KeptSetting | undefined;
    for (let step = 0; step < 6; step++) {
      const by = step % clocks.length;
      const now = start + step * 1000 + clocks[by]!;
      const change = { value: step, stamp: nextStamp(seen?.stamp, now, `d${by}`) };
      made.push(change);
      if (step % 2) seen = change;
    }
    return made;
  }

  const merged = (list: readonly KeptSetting[]) =>
    list.reduce<KeptSetting | undefined>(
      (mine, theirs) => (newestSetting(mine, theirs, start) === "theirs" ? theirs : mine),
      undefined,
    );

  function* orders<T>(list: readonly T[]): Generator<T[]> {
    if (!list.length) yield [];
    for (const [index, first] of list.entries())
      for (const rest of orders(list.filter((_, at) => at !== index))) yield [first, ...rest];
  }

  test("end with the same value in whatever order they see the changes", () => {
    const made = changes();
    const newest = made.toSorted((a, b) => compareStamps(b.stamp, a.stamp))[0];
    for (const order of orders(made)) expect(merged(order)).toEqual(newest);
  });

  test("still make a newer change after seeing one from a clock that is ahead", () => {
    const ahead = nextStamp(undefined, start + 13 * 3_600_000, "ahead");
    for (const now of [start, start - 13 * 3_600_000 + 7_200_000 * 2])
      expect(compareStamps(nextStamp(ahead, now, "a"), ahead)).toBeGreaterThan(0);
  });
});
