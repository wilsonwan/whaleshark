import { expect, test } from "vite-plus/test";
import type { TimelineItem } from "../timeline/model";
import { agentItem, toolItem, userItem } from "../test/timeline";
import { T0 } from "../test/sessions";
import { activity } from "./activity";

test("says what the newest item does, in one line", () => {
  expect(activity([])).toBeNull();
  expect(activity([userItem(1)])).toBeNull();
  expect(activity([agentItem(1, "Looking at\n\nthe   tests")])).toBe("Looking at the tests");
  expect(activity([agentItem(1, "  ")])).toBeNull();
  const thinking = { id: "t", kind: "thinking", seq: 2, rev: 2, time: T0, text: "" };
  expect(activity([thinking as TimelineItem])).toBe("Thinking");
  expect(
    activity([toolItem(3, { kind: "read", path: "src/a.ts", lines: null }, "running")]),
  ).toMatch(/src\/a\.ts$/);
});

test("cuts a long line", () => {
  const text = activity([agentItem(1, "word ".repeat(100))])!;
  expect(text.length).toBeLessThanOrEqual(201);
});
