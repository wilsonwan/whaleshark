import { expect, test } from "vite-plus/test";
import { stampOf } from "./seen";

const hunk = (start: number, text: string) => ({
  oldStart: start,
  newStart: start,
  lines: [{ kind: "added" as const, text }],
});

test("a stamp follows the changed lines and not where they are", () => {
  expect(stampOf([hunk(1, "a")])).toBe(stampOf([hunk(9, "a")]));
  expect(stampOf([hunk(1, "a")])).not.toBe(stampOf([hunk(1, "b")]));
  expect(stampOf([hunk(1, "a")])).not.toBe(stampOf([hunk(1, "a"), hunk(5, "a")]));
  expect(stampOf([hunk(1, "a")])).not.toBe(stampOf([hunk(1, "a")], 3));
});
