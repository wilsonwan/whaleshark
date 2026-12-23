import type { LimitWindow } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { isLow, tightestWindow } from "./tightest";

const now = 1_000_000;
const window = (id: string, fields: Partial<LimitWindow>): LimitWindow => ({
  id,
  label: id,
  scope: null,
  percentUsed: 0,
  resetsAt: null,
  lengthMs: null,
  ...fields,
});

test("the window with the least left counts, without those for another model, reset or not known", () => {
  const windows = [
    window("five", { percentUsed: 20 }),
    window("week", { percentUsed: 62.5, scope: "All models" }),
    window("fable", { percentUsed: 99, scope: "Fable" }),
    window("old", { percentUsed: 100, resetsAt: now - 1 }),
    window("unknown", { percentUsed: null }),
  ];
  expect(tightestWindow(windows, "claude-opus-5", now)).toMatchObject({
    window: { id: "week" },
    left: 37.5,
  });
  expect(tightestWindow(windows, null, now)?.window.id).toBe("week");
  expect(tightestWindow(windows, "claude-fable-5", now)).toMatchObject({
    window: { id: "fable" },
    left: 1,
  });
  expect(tightestWindow([], null, now)).toBeNull();
});

test("less than 15 percent left is low", () => {
  expect([15, 14.9].map(isLow)).toEqual([false, true]);
});
