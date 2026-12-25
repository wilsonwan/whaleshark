import { expect, test } from "vite-plus/test";
import { filmSize } from "./film";

test.each([
  [
    { width: 800, height: 600 },
    { width: 800, height: 600 },
  ],
  [
    { width: 890, height: 761 },
    { width: 890, height: 762 },
  ],
  [
    { width: 1920, height: 1080 },
    { width: 1920, height: 1080 },
  ],
  [
    { width: 3840, height: 2160 },
    { width: 1920, height: 1080 },
  ],
  [
    { width: 1000, height: 4000 },
    { width: 480, height: 1920 },
  ],
])("a page of %o is filmed at %o", (shown, expected) => {
  expect(filmSize(shown)).toEqual(expected);
});

test("any page fits what phones play, in its own shape", () => {
  for (let width = 200; width < 4000; width += 137)
    for (let height = 200; height < 4000; height += 151) {
      const size = filmSize({ width, height });
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(1920);
      expect(Math.ceil(size.width / 16) * Math.ceil(size.height / 16)).toBeLessThanOrEqual(8192);
      expect([size.width % 2, size.height % 2]).toEqual([0, 0]);
      expect(size.width).toBeLessThanOrEqual(width + 1);
      expect(size.width / size.height / (width / height)).toBeCloseTo(1, 1);
    }
});
